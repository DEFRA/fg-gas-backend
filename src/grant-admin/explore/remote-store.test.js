import Boom from "@hapi/boom";
import Wreck from "@hapi/wreck";
import { once } from "node:events";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { BSON, Decimal128, Long, ObjectId } from "mongodb";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { refusalOf } from "../../common/explore/refusal.js";
import {
  isSizeFailure,
  isUnanswered,
  sizeTypeOf,
} from "../../common/explore/store.js";
import {
  readStartEnvelope,
  startEnvelopeOf,
} from "../../common/explore/start-envelope.js";
import { logger } from "../../common/logger.js";
import {
  MARGIN_MS,
  MAX_JSON_BYTES,
  READS_PER_QUERY,
  bodyOf,
  framesOf,
  remoteStore,
  roomOf,
} from "./remote-store.js";

vi.mock("../../common/logger.js");

const QUERY_ID = "6f1c7c1e-3f0e-4a59-9d4e-0a1f3c2b4d5e";
const SECRET = "Sentinel Farm 4417";

const record = (doc) => Buffer.concat([Buffer.from([1]), BSON.serialize(doc)]);
const status = (doc) => Buffer.concat([Buffer.from([2]), BSON.serialize(doc)]);

// An answer as its bytes arrive, in pieces of `size` bytes.
const answerOf = (frames, { statusCode = 200, size = 7 } = {}) => {
  const bytes = Buffer.concat(frames);
  const pieces = [];

  for (let at = 0; at < bytes.length; at += size) {
    pieces.push(bytes.subarray(at, at + size));
  }

  return Object.assign(Readable.from(pieces), { statusCode });
};

const jsonOf = (body, statusCode = 200) =>
  Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    statusCode,
  });

const failure = (reason) =>
  Object.assign(Boom.badGateway(`CW-BE explore failed: ${reason}`), {
    reason,
  });

const ownerOf = (answer) => ({
  label: "Caseworking",
  query: vi.fn(async (body, options) =>
    typeof answer === "function" ? answer(body, options) : answer,
  ),
  failure,
});

const storeOf = (owner, signal) =>
  remoteStore({
    owner,
    headers: { "x-actor": "Jo" },
    queryId: QUERY_ID,
    signal,
  });

const caught = (promise) =>
  promise.then(
    () => null,
    (error) => error,
  );

const FIND = { limit: 5, maxTimeMS: 5000 };

describe("bodyOf", () => {
  it("sends MongoDB values as canonical Extended JSON, each type as it is", () => {
    const id = new ObjectId();
    const body = JSON.parse(
      bodyOf({
        collection: "cases",
        op: "find",
        filter: {
          _id: id,
          at: new Date(0),
          n: 1,
          x: 1.5,
          big: 5e9,
          long: Long.fromNumber(7),
          d: Decimal128.fromString("1.10"),
        },
        limit: 1,
        projection: undefined,
      }),
    );

    expect(body).toEqual({
      collection: "cases",
      op: "find",
      filter: {
        _id: { $oid: id.toHexString() },
        at: { $date: { $numberLong: "0" } },
        n: { $numberInt: "1" },
        x: { $numberDouble: "1.5" },
        big: { $numberDouble: "5000000000.0" },
        long: { $numberLong: "7" },
        d: { $numberDecimal: "1.10" },
      },
      limit: 1,
    });
  });

  it("sends what the driver would, byte for byte", () => {
    const filter = {
      a: 5e9,
      b: [-0, 2 ** 31, -(2 ** 31) - 1],
      c: { $in: [1] },
    };
    const sent = JSON.parse(bodyOf({ op: "find", filter, limit: 1 })).filter;

    expect(
      BSON.serialize(BSON.EJSON.deserialize(sent, { relaxed: false })),
    ).toEqual(BSON.serialize(filter));
  });
});

describe("framesOf", () => {
  it("reads frames however their bytes are split", async () => {
    for (const size of [1, 3, 64, 1000]) {
      const frames = [];

      for await (const frame of framesOf(
        answerOf([record({ a: 1 }), record({ b: "x" }), status({ n: 2 })], {
          size,
        }),
      )) {
        frames.push([frame.tag, BSON.deserialize(frame.doc)]);
      }

      expect(frames).toEqual([
        [1, { a: 1 }],
        [1, { b: "x" }],
        [2, { n: 2 }],
      ]);
    }
  });

  it("fails an answer that ends inside a frame", async () => {
    const cut = record({ a: 1 }).subarray(0, 6);
    const error = await caught(
      (async () => {
        for await (const frame of framesOf(answerOf([cut]))) {
          expect(frame).toBeUndefined();
        }
      })(),
    );

    expect(error.message).toBe("Explore read answer ends inside a frame");
  });

  it("fails a frame whose length can't be a document's", async () => {
    const error = await caught(
      (async () => {
        for await (const frame of framesOf(
          answerOf([Buffer.from([1, 2, 0, 0, 0, 0])]),
        )) {
          expect(frame).toBeUndefined();
        }
      })(),
    );

    expect(error.message).toBe("Explore read answer holds a malformed frame");
  });
});

describe("remoteStore", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends one read to the owner, for the operator and the query", async () => {
    // The time left is the deadline less the clock, so the clock must not tick.
    vi.useFakeTimers({ toFake: ["Date"] });

    const owner = ownerOf(
      answerOf([record({ a: 1 }), status({ status: "done", sent: 1 })]),
    );

    const docs = await storeOf(owner)
      .collection("cases")
      .find(
        { a: 1 },
        {
          projection: { a: 1 },
          sort: { createdAt: -1, _id: -1 },
          hint: { createdAt: -1, _id: -1 },
          skip: 2,
          limit: 5,
          maxTimeMS: 4000,
          readPreference: "secondary",
          allowDiskUse: false,
        },
      )
      .toArray();

    expect(docs).toEqual([{ a: 1 }]);
    expect(owner.query).toHaveBeenCalledTimes(1);

    const [body, { headers, signal }] = owner.query.mock.calls[0];

    expect(JSON.parse(body)).toEqual({
      collection: "cases",
      op: "find",
      filter: { a: { $numberInt: "1" } },
      projection: { a: { $numberInt: "1" } },
      sort: { createdAt: { $numberInt: "-1" }, _id: { $numberInt: "-1" } },
      hint: { createdAt: { $numberInt: "-1" }, _id: { $numberInt: "-1" } },
      skip: 2,
      limit: 5,
    });
    expect(headers).toEqual({
      "x-actor": "Jo",
      "x-explore-protocol": "1",
      "x-explore-query-id": QUERY_ID,
      "x-explore-time-left-ms": String(4000 - MARGIN_MS),
      "accept-encoding": "identity",
      "content-type": "application/json",
    });
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("reads records as the read asked: raw bytes, or decoded as the driver would", async () => {
    const id = new ObjectId();
    const frames = () => [
      record({ _id: id, n: Long.fromNumber(3) }),
      status({ status: "done", sent: 1 }),
    ];
    const collection = (owner) => storeOf(owner).collection("cases");

    const [raw] = await collection(ownerOf(answerOf(frames())))
      .find({}, { ...FIND, raw: true })
      .toArray();
    const [unpromoted] = await collection(ownerOf(answerOf(frames())))
      .find({}, { ...FIND, promoteValues: false })
      .toArray();

    expect(Buffer.isBuffer(raw)).toBe(true);
    expect(BSON.deserialize(raw)._id).toEqual(id);
    expect(unpromoted.n).toBeInstanceOf(Long);
  });

  it("sends an aggregate its limit and its preview, and takes them pre-cut", async () => {
    const envelope = startEnvelopeOf(BSON.serialize({ a: "x".repeat(500) }));
    const owner = ownerOf(
      answerOf([
        record({ k: 1, d: BSON.deserialize(envelope) }),
        status({ status: "done", sent: 1 }),
      ]),
    );

    const [result] = await storeOf(owner)
      .collection("cases")
      .aggregate([{ $match: {} }], {
        limit: 3,
        preview: { field: "d" },
        hint: { _id: 1 },
        raw: true,
        maxTimeMS: 4000,
      })
      .toArray();

    expect(JSON.parse(owner.query.mock.calls[0][0])).toMatchObject({
      op: "aggregate",
      pipeline: [{ $match: {} }],
      hint: { _id: { $numberInt: "1" } },
      limit: 3,
      preview: { field: "d" },
    });
    expect(BSON.deserialize(result).d.truncated).toBe(true);
    expect(
      readStartEnvelope(BSON.serialize(BSON.deserialize(result).d)),
    ).toMatchObject({
      start: { cut: true },
      printed: { bytes: BSON.serialize({ a: "x".repeat(500) }).length },
    });
  });

  it("refuses to send a read with no limit", () => {
    const collection = storeOf(ownerOf(null)).collection("cases");

    expect(() => collection.find({}, { maxTimeMS: 4000 })).toThrow(
      "Explore sends no find without a limit",
    );
  });

  it("reads a count as the owner answers it", async () => {
    const owner = ownerOf(jsonOf({ status: "done", count: 42 }));

    expect(
      await storeOf(owner)
        .collection("cases")
        .countDocuments({}, { limit: 5001, hint: { _id: 1 }, maxTimeMS: 4000 }),
    ).toBe(42);
    expect(JSON.parse(owner.query.mock.calls[0][0])).toMatchObject({
      op: "countDocuments",
      limit: 5001,
    });

    expect(
      await storeOf(ownerOf(jsonOf({ status: "done", count: 7 })))
        .collection("cases")
        .estimatedDocumentCount({ maxTimeMS: 4000 }),
    ).toBe(7);
  });

  it.each([
    ["a negative count", { status: "done", count: -1 }],
    ["a fraction", { status: "done", count: 1.5 }],
    ["a count past a safe integer", { status: "done", count: 2 ** 60 }],
    ["a count as text", { status: "done", count: "5" }],
    ["more than the count's limit", { status: "done", count: 5002 }],
  ])("reads %s as the owner's failure", async (_, answer) => {
    const error = await caught(
      storeOf(ownerOf(jsonOf(answer)))
        .collection("cases")
        .countDocuments({}, { limit: 5001, maxTimeMS: 4000 }),
    );

    expect(error.reason).toBe("ERRORED");
    expect(isUnanswered(error)).toBe(true);
  });

  it("reads a count up to its limit, and an estimate of any size", async () => {
    expect(
      await storeOf(ownerOf(jsonOf({ status: "done", count: 5001 })))
        .collection("cases")
        .countDocuments({}, { limit: 5001, maxTimeMS: 4000 }),
    ).toBe(5001);
    expect(
      await storeOf(ownerOf(jsonOf({ status: "done", count: 9_000_000 })))
        .collection("cases")
        .estimatedDocumentCount({ maxTimeMS: 4000 }),
    ).toBe(9_000_000);
  });

  describe("how a read ends", () => {
    const read = (frames) =>
      storeOf(ownerOf(answerOf(frames)))
        .collection("cases")
        .find({}, FIND)
        .toArray();

    it.each(["done", "limit"])("reads %s as the read as asked", async (end) => {
      expect(
        await read([record({ a: 1 }), status({ status: end, sent: 1 })]),
      ).toEqual([{ a: 1 }]);
    });

    it("reads tooBig as a read cut after its last record", async () => {
      const docs = [];
      const error = await caught(
        (async () => {
          for await (const doc of storeOf(
            ownerOf(
              answerOf([
                record({ a: 1 }),
                status({ status: "tooBig", sent: 1 }),
              ]),
            ),
          )
            .collection("cases")
            .find({}, FIND)) {
            docs.push(doc);
          }
        })(),
      );

      expect(docs).toEqual([{ a: 1 }]);
      expect(refusalOf(error)).toBe("TOO_BIG");
      expect(error.cut).toBe(true);
    });

    it("reads timeout as mongod's time out", async () => {
      const error = await caught(
        read([status({ status: "timeout", sent: 0 })]),
      );

      expect(error).toMatchObject({ code: 50, codeName: "MaxTimeMSExpired" });
    });

    it("reads mongoError as mongod's failure, by its code alone", async () => {
      const error = await caught(
        read([
          status({
            status: "mongoError",
            sent: 0,
            code: 2,
            codeName: "BadValue",
          }),
        ]),
      );

      expect(error).toMatchObject({
        name: "MongoServerError",
        code: 2,
        codeName: "BadValue",
      });
    });

    const MALFORMED_FAILURES = [
      ["no code", { codeName: "BadValue" }],
      ["a code as text", { code: "2", codeName: "BadValue" }],
      ["a fractional code", { code: 2.5, codeName: "BadValue" }],
      ["no code name", { code: 2 }],
      ["an empty code name", { code: 2, codeName: "" }],
      ["a code name past its bound", { code: 2, codeName: "x".repeat(65) }],
      ["a size type not text", { code: 17124, codeName: "x", sizeType: 3 }],
      [
        "a size type outside the contract's letters",
        { code: 17124, codeName: "x", sizeType: "<b>array</b>" },
      ],
      [
        "a size type over 24 letters",
        { code: 17124, codeName: "x", sizeType: "a".repeat(25) },
      ],
    ];

    it.each(MALFORMED_FAILURES)(
      "reads a mongoError status with %s as the owner's failure",
      async (_, fields) => {
        const error = await caught(
          read([status({ status: "mongoError", sent: 0, ...fields })]),
        );

        expect(error.reason).toBe("ERRORED");
        expect(isUnanswered(error)).toBe(true);
      },
    );

    it.each(MALFORMED_FAILURES)(
      "reads a mongoError count with %s as the owner's failure",
      async (_, fields) => {
        const error = await caught(
          storeOf(ownerOf(jsonOf({ status: "mongoError", ...fields })))
            .collection("cases")
            .countDocuments({}, { limit: 2, maxTimeMS: 4000 }),
        );

        expect(error.reason).toBe("ERRORED");
        expect(isUnanswered(error)).toBe(true);
      },
    );

    it("fails $size as the store says it, with the type the owner named, or none", async () => {
      const named = await caught(
        read([
          status({
            status: "mongoError",
            sent: 0,
            code: 17124,
            codeName: "Location17124",
            sizeType: "string",
          }),
        ]),
      );
      const unnamed = await caught(
        read([
          status({ status: "mongoError", sent: 0, code: 17124, codeName: "x" }),
        ]),
      );

      expect(isSizeFailure(named)).toBe(true);
      expect(sizeTypeOf(named)).toBe("string");
      expect(sizeTypeOf(unnamed)).toBeNull();
      expect(named.errmsg).toBeUndefined();
    });

    it.each([
      ["ownerError", [status({ status: "ownerError", sent: 0 })]],
      ["no status", [record({ a: 1 })]],
      ["an unknown status", [status({ status: "maybe", sent: 0 })]],
      [
        "a frame after the status",
        [status({ status: "done", sent: 0 }), record({ a: 1 })],
      ],
      ["a status miscounting", [status({ status: "done", sent: 3 })]],
      [
        "a frame of no known tag",
        [Buffer.concat([Buffer.from([9]), BSON.serialize({})])],
      ],
      [
        "more records than the read's limit",
        [
          ...Array.from({ length: FIND.limit + 1 }, (_, n) => record({ n })),
          status({ status: "limit", sent: FIND.limit + 1 }),
        ],
      ],
      [
        "a record that isn't well-formed BSON",
        [
          Buffer.concat([
            Buffer.from([1]),
            Buffer.from([12, 0, 0, 0, 2, 97, 0, 9, 0, 0, 0, 0]),
          ]),
          status({ status: "done", sent: 1 }),
        ],
      ],
    ])("reads %s as the owner's failure", async (_, frames) => {
      const error = await caught(read(frames));

      expect(error.reason).toBe("ERRORED");
      expect(isUnanswered(error)).toBe(true);
    });

    it("reads more record bytes than the byte cap as the owner's failure", async () => {
      const big = record({ x: "x".repeat(12 * 1024 * 1024) });
      const error = await caught(
        storeOf(
          ownerOf(
            answerOf([big, big, big, status({ status: "done", sent: 3 })], {
              size: 1024 * 1024,
            }),
          ),
        )
          .collection("cases")
          .find({}, { limit: 10, maxTimeMS: 5000, raw: true })
          .toArray(),
      );

      expect(error.reason).toBe("ERRORED");
    });

    it.each([
      ["a find's record that isn't an envelope", true, record({ a: 1 })],
      [
        "an aggregate's result without its start",
        { field: "d" },
        record({ k: 1, d: { a: 1 } }),
      ],
      [
        "an aggregate's result with no start at all",
        { field: "d" },
        record({ k: 1 }),
      ],
    ])(
      "reads %s, in a preview read, as the owner's failure",
      async (_, preview, frame) => {
        const collection = storeOf(
          ownerOf(answerOf([frame, status({ status: "done", sent: 1 })])),
        ).collection("cases");
        const options = { limit: 5, maxTimeMS: 5000, raw: true, preview };
        const cursor =
          preview === true
            ? collection.find({}, options)
            : collection.aggregate([], options);

        expect((await caught(cursor.toArray())).reason).toBe("ERRORED");
      },
    );

    it("reads a count's ownerError as the owner's failure", async () => {
      const error = await caught(
        storeOf(ownerOf(jsonOf({ status: "ownerError" })))
          .collection("cases")
          .countDocuments({}, { limit: 2, maxTimeMS: 4000 }),
      );

      expect(error.reason).toBe("ERRORED");
      expect(isUnanswered(error)).toBe(true);
    });

    it("reads a count's answer longer than any should be as the owner's failure", async () => {
      const error = await caught(
        storeOf(
          ownerOf(
            jsonOf({
              status: "done",
              count: 1,
              pad: "x".repeat(MAX_JSON_BYTES),
            }),
          ),
        )
          .collection("cases")
          .countDocuments({}, { limit: 2, maxTimeMS: 4000 }),
      );

      expect(error.reason).toBe("ERRORED");
    });
  });

  describe("an answer other than 200", () => {
    it("refuses as full when the owner's room is", async () => {
      const error = await caught(
        storeOf(
          ownerOf(
            jsonOf({ statusCode: 429, reason: "EXPLORE_QUERY_BUSY" }, 429),
          ),
        )
          .collection("cases")
          .find({}, FIND)
          .toArray(),
      );

      expect(refusalOf(error)).toBe("FULL");
    });

    it.each([400, 401, 413, 500])(
      "fails on %i, logging its status and refusal code, nothing else",
      async (statusCode) => {
        const error = await caught(
          storeOf(
            ownerOf(
              jsonOf(
                {
                  statusCode,
                  reason: "EXPLORE_QUERY_REFUSED",
                  refusal: "HINT",
                  message: SECRET,
                },
                statusCode,
              ),
            ),
          )
            .collection("cases")
            .find({ a: SECRET }, FIND)
            .toArray(),
        );

        expect(error.reason).toBe("ERRORED");
        expect(logger.warn).toHaveBeenCalledWith(
          `Explore read of cases answered HTTP ${statusCode} by Caseworking${statusCode === 400 ? ": HINT" : ""}`,
        );
        expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(SECRET);
      },
    );

    it("logs no refusal code but the contract's", async () => {
      await caught(
        storeOf(
          ownerOf(
            jsonOf(
              {
                statusCode: 400,
                reason: "EXPLORE_QUERY_REFUSED",
                refusal: SECRET,
              },
              400,
            ),
          ),
        )
          .collection("cases")
          .find({}, FIND)
          .toArray(),
      );

      expect(logger.warn).toHaveBeenCalledWith(
        "Explore read of cases answered HTTP 400 by Caseworking",
      );
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(SECRET);
    });

    describe("over real HTTP", () => {
      // wreck answers a 408 or a 504 rather than rejecting with it.
      let server;
      let port;

      beforeAll(async () => {
        server = createServer((req, res) => {
          res.writeHead(Number(req.url.slice(1)), {
            "content-type": "application/json",
          });
          res.end(JSON.stringify({ statusCode: Number(req.url.slice(1)) }));
        });
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        ({ port } = server.address());
      });

      afterAll(() => {
        server.closeAllConnections();
        server.close();
      });

      const httpOwner = (statusCode) =>
        ownerOf((body, { signal, headers }) =>
          Wreck.request("POST", `http://127.0.0.1:${port}/${statusCode}`, {
            payload: body,
            headers,
            signal,
          }),
        );

      it.each([408, 504])(
        "reads %i as the owner timing out",
        async (statusCode) => {
          const error = await caught(
            storeOf(httpOwner(statusCode))
              .collection("cases")
              .find({}, FIND)
              .toArray(),
          );

          expect(error.reason).toBe("TIMED_OUT");
          expect(isUnanswered(error)).toBe(true);
        },
      );

      it("reads a count's 504 as the owner timing out", async () => {
        const error = await caught(
          storeOf(httpOwner(504))
            .collection("cases")
            .countDocuments({}, { limit: 2, maxTimeMS: 4000 }),
        );

        expect(error.reason).toBe("TIMED_OUT");
      });
    });

    it("passes on why its transport got no answer, as the store's failure", async () => {
      const unreachable = await caught(
        storeOf(ownerOf(() => Promise.reject(failure("UNREACHABLE"))))
          .collection("cases")
          .find({}, FIND)
          .toArray(),
      );

      expect(unreachable.reason).toBe("UNREACHABLE");
      expect(isUnanswered(unreachable)).toBe(true);
    });

    it("reads any other rejection of its transport as the owner's failure", async () => {
      const error = await caught(
        storeOf(ownerOf(() => Promise.reject(new TypeError("oops"))))
          .collection("cases")
          .find({}, FIND)
          .toArray(),
      );

      expect(error.reason).toBe("ERRORED");
      expect(isUnanswered(error)).toBe(true);
    });
  });

  describe("time", () => {
    it("refuses as too slow, sending nothing, with no more than its margin left", async () => {
      const owner = ownerOf(null);
      const error = await caught(
        storeOf(owner)
          .collection("cases")
          .find({}, { limit: 1, maxTimeMS: MARGIN_MS })
          .toArray(),
      );

      expect(error.code).toBe(50);
      expect(owner.query).not.toHaveBeenCalled();
    });

    it("stops a read the owner holds past its deadline, as out of time", async () => {
      vi.useFakeTimers();

      const owner = ownerOf(
        (_, { signal }) =>
          new Promise((resolve, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason)),
          ),
      );
      const pending = caught(
        storeOf(owner)
          .collection("cases")
          .find({}, { limit: 1, maxTimeMS: 1000 })
          .toArray(),
      );

      await vi.advanceTimersByTimeAsync(1000);
      vi.useRealTimers();

      expect((await pending).code).toBe(50);
    });

    describe("a read that waits its turn", () => {
      const heldOwner = (held) =>
        ownerOf(
          (_, options) =>
            new Promise((resolve, reject) => {
              options.signal.addEventListener("abort", () =>
                reject(new Error("aborted")),
              );
              held.push({
                options,
                answer: () => resolve(jsonOf({ status: "done", count: 1 })),
              });
            }),
        );

      const queued = async (held, store, maxTimeMS) => {
        const slow = Array.from({ length: READS_PER_QUERY }, () =>
          store
            .collection("cases")
            .countDocuments({}, { limit: 2, maxTimeMS: 60_000 }),
        );

        await vi.advanceTimersByTimeAsync(0);
        expect(held).toHaveLength(READS_PER_QUERY);

        const waiting = caught(
          store.collection("cases").countDocuments({}, { limit: 2, maxTimeMS }),
        );

        return { slow, waiting };
      };

      it("has only the time left since it was asked for", async () => {
        vi.useFakeTimers();

        const held = [];
        const store = storeOf(heldOwner(held));
        const { slow, waiting } = await queued(held, store, 3000);

        await vi.advanceTimersByTimeAsync(1000);
        held[0].answer();
        await vi.advanceTimersByTimeAsync(0);

        expect(held).toHaveLength(READS_PER_QUERY + 1);
        expect(
          held[READS_PER_QUERY].options.headers["x-explore-time-left-ms"],
        ).toBe(String(2000 - MARGIN_MS));

        await vi.advanceTimersByTimeAsync(2000);
        vi.useRealTimers();
        expect((await waiting).code).toBe(50);
        held.slice(1).forEach(({ answer }) => answer());
        await Promise.all(slow);
      });

      it("refuses as too slow, sending nothing, once its time is gone", async () => {
        vi.useFakeTimers();

        const held = [];
        const owner = heldOwner(held);
        const store = storeOf(owner);
        const { slow, waiting } = await queued(held, store, 3000);

        await vi.advanceTimersByTimeAsync(3000 - MARGIN_MS);
        held[0].answer();
        await vi.advanceTimersByTimeAsync(0);
        vi.useRealTimers();

        expect((await waiting).code).toBe(50);
        expect(owner.query).toHaveBeenCalledTimes(READS_PER_QUERY);

        held.slice(1).forEach(({ answer }) => answer());
        await Promise.all(slow);

        const after = store
          .collection("cases")
          .countDocuments({}, { limit: 2, maxTimeMS: 4000 });

        await vi.waitFor(() => expect(held).toHaveLength(READS_PER_QUERY + 1));
        held[READS_PER_QUERY].answer();
        expect(await after).toBe(1);
      });
    });

    it("stops every read when the query stops", async () => {
      const stop = new AbortController();
      let seen;
      const owner = ownerOf((_, { signal }) => {
        seen = signal;

        return new Promise((resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("aborted"))),
        );
      });
      const pending = caught(
        storeOf(owner, stop.signal)
          .collection("cases")
          .find({}, FIND)
          .toArray(),
      );

      await vi.waitFor(() => expect(seen).toBeDefined());
      stop.abort();

      expect((await pending).code).toBe(50);
      expect(seen.aborted).toBe(true);
    });
  });

  describe("a cursor closed early", () => {
    it("ends the answer and gives up its room", async () => {
      let stream;
      const owner = ownerOf(() => {
        stream = answerOf([
          record({ a: 1 }),
          record({ a: 2 }),
          status({ status: "done", sent: 2 }),
        ]);

        return stream;
      });
      const store = storeOf(owner);

      for (let n = 0; n < READS_PER_QUERY + 1; n += 1) {
        const cursor = store.collection("cases").find({}, FIND);

        const first = await cursor[Symbol.asyncIterator]().next();

        expect(first.value).toEqual({ a: 1 });
        await cursor.close();
        expect(stream.destroyed).toBe(true);
      }

      expect(owner.query).toHaveBeenCalledTimes(READS_PER_QUERY + 1);
    });

    it("sends nothing for a cursor never read", async () => {
      const owner = ownerOf(null);
      const cursor = storeOf(owner).collection("cases").find({}, FIND);

      await cursor.close();

      expect(owner.query).not.toHaveBeenCalled();
    });
  });

  it("has at most four reads of one query running at once", async () => {
    const held = [];
    const owner = ownerOf(
      () =>
        new Promise((resolve) =>
          held.push(() => resolve(jsonOf({ status: "done", count: 1 }))),
        ),
    );
    const store = storeOf(owner);
    const counts = Array.from({ length: 6 }, () =>
      store
        .collection("cases")
        .countDocuments({}, { limit: 2, maxTimeMS: 4000 }),
    );

    await vi.waitFor(() => expect(held).toHaveLength(READS_PER_QUERY));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(owner.query).toHaveBeenCalledTimes(READS_PER_QUERY);

    held.shift()();
    await vi.waitFor(() => expect(owner.query).toHaveBeenCalledTimes(5));

    while (held.length) {
      held.shift()();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    expect(await Promise.all(counts)).toEqual([1, 1, 1, 1, 1, 1]);
  });
});

describe("roomOf", () => {
  it("lets a read in as one leaves", async () => {
    const room = roomOf(1);
    const leave = await room.enter();
    let entered = false;
    const next = room.enter().then(() => (entered = true));

    await Promise.resolve();
    expect(entered).toBe(false);
    leave();
    await next;
    expect(entered).toBe(true);
  });

  it("hands a slot to the read waiting for it, never to one entering after", async () => {
    const room = roomOf(1);
    const leave = await room.enter();
    let inside = 1;
    let most = 1;
    const enter = () =>
      room.enter().then((release) => {
        inside += 1;
        most = Math.max(most, inside);

        return () => {
          inside -= 1;
          release();
        };
      });
    const waiter = enter();

    inside -= 1;
    leave();
    const late = enter();

    (await waiter)();
    (await late)();

    expect(most).toBe(1);
  });
});
