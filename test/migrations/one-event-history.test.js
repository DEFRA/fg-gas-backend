import { BSON, Decimal128, Long, MongoClient, ObjectId } from "mongodb";
import { env } from "node:process";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  mainClaimExpiry,
  mainCompletion,
  mainDeath,
  mainEdit,
  mainFailure,
  mainPurge,
  mainRedrive,
  mainRow,
} from "../fixtures/main-event-writes.js";

vi.mock("../../src/common/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// Its own database, so the running service's poller cannot claim the fixtures.
const DATABASE = "fg-gas-backend-one-event-history-test";

// The setup files have loaded the service against its own database.
vi.resetModules();
vi.stubEnv("MONGO_DATABASE", DATABASE);
// Thousands of one-row writes, none of which has to outlive the test.
vi.stubEnv("MONGO_URI", `${env.MONGO_URI}&w=1&journal=false`);

const inbox = await import("../../src/events/repositories/inbox.repository.js");
const outbox =
  await import("../../src/events/repositories/outbox.repository.js");
const { Inbox } = await import("../../src/events/models/inbox.js");
const { Outbox } = await import("../../src/events/models/outbox.js");
const { mongoClient } = await import("../../src/common/mongo-client.js");
const { logger } = await import("../../src/common/logger.js");
const { NEEDS, convert } =
  await import("../../src/events/one-event-history.js");
const { up } =
  await import("../../migrations/20261201120000-one-event-history.js");

const BOXES = {
  inbox: {
    ...inbox,
    Model: Inbox,
    expire: inbox.processExpiredEvents,
    props: { messageId: "msg-1", type: "t", source: "GAS", traceparent: null },
  },
  outbox: {
    ...outbox,
    Model: Outbox,
    expire: outbox.updateExpiredEvents,
    props: { target: "arn:aws:sns:eu-west-2:000000000000:topic" },
  },
};
const MAX_RETRIES = Number(env.INBOX_MAX_RETRIES);
const CLAIM = "worker";
const DEAD = ["DEAD_LETTER", "PURGED"];
const ACTIONS = ["redriven", "purged", "payload-edited"];
const LEGACY = [
  "attemptHistory",
  "lastRedrive",
  "lastPurge",
  "lastEdit",
  "lastResubmissionDate",
  "originalPayload",
  "retryable",
  "claimedAt",
];
const EVENT = {
  id: "evt-1",
  type: "t",
  time: "2026-10-01T00:00:00.000Z",
  data: { version: 0 },
};

let client;
let db;

beforeAll(async () => {
  client = await MongoClient.connect(env.MONGO_URI);
  db = client.db(DATABASE);
  await mongoClient.connect();
});

beforeEach(async () => {
  await db.collection("inbox").deleteMany({});
  await db.collection("outbox").deleteMany({});
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await db?.dropDatabase();
  await client?.close();
  await mongoClient.close();
  vi.unstubAllEnvs();
});

const at = (seconds) =>
  new Date(Date.UTC(2026, 9, 1) + seconds * 1000).toISOString();

const failure = (seconds) => ({
  at: at(seconds),
  name: "Error",
  message: "failed",
  stack: null,
});

const aDeadRow = (fields) => ({
  _id: new ObjectId(),
  event: EVENT,
  status: "DEAD_LETTER",
  completionAttempts: 2,
  completionDate: at(3),
  attemptHistory: [failure(1), failure(2)],
  lastError: failure(2),
  retryable: true,
  ...fields,
});

const aDeliveredRow = (fields) => ({
  _id: new ObjectId(),
  event: EVENT,
  status: "COMPLETED",
  completionDate: at(3),
  attemptHistory: [],
  lastError: null,
  lastRedrive: null,
  lastResubmissionDate: null,
  retryable: true,
  claimedAt: null,
  ...fields,
});

const insert = async (box, rows) => {
  await db.collection(box).insertMany(rows);

  return rows;
};

const rowsOf = (box) => db.collection(box).find({}).sort({ _id: 1 }).toArray();

const convertedRow = (row) => {
  const history = convert(structuredClone(row));
  const kept = Object.entries(row).filter(([key]) => !LEGACY.includes(key));

  return {
    ...Object.fromEntries(kept),
    ...(row.lastError && {
      lastError: { name: row.lastError.name, message: row.lastError.message },
    }),
    ...(row.status !== "COMPLETED" && { completionDate: null }),
    ...(history.length && { history }),
  };
};

// ObjectIds are compared as they are, so a row is converted without its own.
const expected = (rows) =>
  rows.map(({ _id, ...row }) => ({ _id, ...convertedRow(row) }));

describe.each(["inbox", "outbox"])("the %s", (box) => {
  it("is rewritten, and running it again changes nothing", async () => {
    const rows = await insert(box, [
      ...Array.from({ length: 450 }, () => aDeadRow()),
      aDeliveredRow(),
      aDeliveredRow({ lastResubmissionDate: at(1) }),
    ]);

    await up(db);
    const once = await rowsOf(box);
    await up(db);

    expect(once).toEqual(expected(rows));
    expect(await rowsOf(box)).toEqual(once);
  });

  it.each([
    ["before", 1],
    ["received", 2],
  ])("keeps every type of a payload kept as %s", async (kept, revision) => {
    const payload = {
      int: 5,
      double: 5.5,
      long: Long.fromString("9007199254740993"),
      decimal: Decimal128.fromString("1234.5678"),
      date: new Date(5),
      id: new ObjectId(),
      text: "$status",
    };
    const [{ _id }] = await insert(box, [
      aDeadRow({
        lastEdit: { at: at(50), by: null, note: "note" },
        originalPayload: payload,
        payloadRevision: revision,
      }),
    ]);
    const raw = () =>
      db.collection(box).findOne({ _id }, { promoteValues: false });
    const typed = (value) => BSON.EJSON.stringify(value, { relaxed: false });
    const row = await raw();

    await up(db);

    const after = await raw();
    expect(typed(after.history.at(-1)[kept])).toBe(typed(row.originalPayload));
    expect(typed(after.event)).toBe(typed(row.event));
  });
});

describe("a malformed row", () => {
  it("stops the boot and is logged by id, with the others converted", async () => {
    const bad = aDeadRow({ lastPurge: { at: "soon", by: "operator" } });
    const rows = await insert("inbox", [bad, aDeadRow(), aDeadRow()]);
    const others = await insert("outbox", [aDeadRow()]);

    await expect(up(db)).rejects.toThrow("Events left to convert: 1");

    expect(logger.error.mock.calls).toEqual([
      [`Cannot convert inbox event ${bad._id}: a malformed legacy record`],
    ]);
    expect(await rowsOf("inbox")).toEqual([bad, ...expected(rows.slice(1))]);
    expect(await rowsOf("outbox")).toEqual(expected(others));
  });

  it.each([[{}], [{ kind: "attempt" }], ["history"], [5], [[]], [[null]]])(
    "is logged where its history is %j, and the rest convert",
    async (history) => {
      const [bad, row] = await insert("inbox", [
        aDeadRow({ history }),
        aDeadRow(),
      ]);

      await expect(up(db)).rejects.toThrow("Events left to convert: 1");

      expect(logger.error.mock.calls.flat().join()).toContain(String(bad._id));
      expect(await rowsOf("inbox")).toEqual([bad, ...expected([row])]);
    },
  );

  it("is converted by the next boot once it is repaired", async () => {
    const [{ _id }] = await insert("inbox", [aDeadRow({ history: null })]);
    await expect(up(db)).rejects.toThrow("Events left to convert: 1");

    await db
      .collection("inbox")
      .updateOne({ _id }, { $unset: { history: "" } });
    await up(db);

    expect(await db.collection("inbox").countDocuments(NEEDS)).toBe(0);
  });
});

// The database, with something happening before each batch is written.
const racing = (happens) => ({
  collection: (name, options) => {
    const collection = db.collection(name, options);
    const { bulkWrite } = collection;
    collection.bulkWrite = async (...args) => {
      await happens();

      return bulkWrite.apply(collection, args);
    };

    return collection;
  },
});

const once = (act) => {
  let done = null;

  return () => (done ??= act());
};

describe("while other pods run", () => {
  const history = convert(aDeadRow());

  it("converts a row redriven meanwhile with its redrive", async () => {
    const [{ _id }] = await insert("inbox", [aDeadRow()]);

    await up(
      racing(once(() => inbox.redriveById(_id.toHexString(), { by: null }))),
    );

    const [row] = await rowsOf("inbox");
    expect(row).toMatchObject({ status: "RESUBMITTED", payloadRevision: 1 });
    expect(row.history).toEqual([
      ...history,
      { kind: "redriven", at: expect.any(String), by: null },
    ]);
  });

  it("leaves a row deleted meanwhile", async () => {
    const [gone] = await insert("inbox", [aDeadRow()]);

    await up(racing(() => db.collection("inbox").deleteOne({ _id: gone._id })));

    expect(await rowsOf("inbox")).toEqual([]);
  });

  it("stops where a row never holds still", async () => {
    const [{ _id }] = await insert("inbox", [aDeadRow()]);
    let payloadRevision = 0;

    await expect(
      up(
        racing(() =>
          db
            .collection("inbox")
            .updateOne(
              { _id },
              { $set: { payloadRevision: ++payloadRevision } },
            ),
        ),
      ),
    ).rejects.toThrow("Events left to convert: 1");
    expect((await rowsOf("inbox"))[0].attemptHistory).toHaveLength(2);
  });

  it("converts once with two pods at once", async () => {
    const rows = await insert(
      "inbox",
      Array.from({ length: 450 }, () => aDeadRow()),
    );

    await Promise.all([up(db), up(mongoClient.db(DATABASE))]);

    expect(await rowsOf("inbox")).toEqual(expected(rows));
  });

  it("goes on from where a killed pod stopped, whose error says nothing of a row", async () => {
    const rows = await insert(
      "inbox",
      Array.from({ length: 450 }, () => aDeadRow()),
    );
    let batches = 0;

    await expect(
      up(
        racing(() => {
          batches += 1;

          if (batches === 2) {
            throw new Error("killed writing { message: failed }");
          }
        }),
      ),
    ).rejects.toThrow(/^Writing inbox history failed: Error undefined$/);
    expect(await db.collection("inbox").countDocuments(NEEDS)).toBe(250);
    await up(db);

    expect(await rowsOf("inbox")).toEqual(expected(rows));
  });
});

const seeded = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let z = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;

  return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
};

// One event's life, through this version's writers and the last one's, by pods
// whose clocks are up to 100 ms out.
const aLife = (name, next) => {
  const box = BOXES[name];
  const collection = db.collection(name);
  const _id = new ObjectId();
  const id = _id.toHexString();
  let now = Date.UTC(2026, 9, 1);
  let versions = 0;

  const row = () => collection.findOne({ _id });
  const write = ([filter, update]) => collection.updateOne(filter, update);

  const readClock = () => {
    now += 1 + next() * 2000;
    const time = new Date(Math.round(now + next() * 200 - 100));
    vi.setSystemTime(time);

    return time.toISOString();
  };

  const claim = () =>
    collection.findOneAndUpdate(
      { _id },
      {
        $set: {
          status: "PROCESSING",
          claimedBy: CLAIM,
          claimExpiresAt: new Date(0),
        },
      },
      { returnDocument: "after" },
    );

  const anError = (retryable) =>
    Object.assign(new Error("failed"), { retryable });

  const attempt = async (isOld, chance) => {
    const doc = await claim();
    const time = readClock();
    const error = chance < 0.25 ? undefined : anError(chance < 0.5);
    const dies = error?.retryable === false && name === "inbox";

    if (isOld) {
      return write(
        chance < 0.15
          ? mainCompletion(doc, CLAIM, time)
          : mainFailure(doc, CLAIM, { at: time, error, dies }),
      );
    }

    const event = box.Model.fromDocument(doc);

    if (chance < 0.15) {
      event.markAsComplete();
    } else {
      event.markAsFailed(error);
    }

    return box.update(event, CLAIM);
  };

  const expire = async (isOld) => {
    await claim();
    const time = readClock();

    return isOld ? write(mainClaimExpiry(_id, time)) : box.expire();
  };

  const redrive = (isOld) => {
    const time = readClock();

    return isOld
      ? write(mainRedrive(_id, time))
      : box.redriveById(id, { by: null });
  };

  const purge = (isOld) => {
    const time = readClock();
    const reason = { reasonCode: "OTHER", note: null };

    return isOld
      ? write(mainPurge(_id, time, reason))
      : box.purgeById(id, { by: null, ...reason });
  };

  const edit = async (isOld) => {
    const doc = await row();
    versions += 1;
    const event = { ...EVENT, data: { version: versions } };
    const time = readClock();

    return isOld
      ? write(mainEdit(doc, time, event))
      : box.editPayloadById(id, {
          event,
          by: null,
          note: "note",
          revision: doc.payloadRevision ?? 0,
        });
  };

  const act = async (isOld, chance) => {
    if (chance < 0.4) {
      await edit(isOld);
    } else if (chance < 0.6) {
      await purge(isOld);
    }

    return chance > 0.3 ? redrive(isOld) : null;
  };

  const step = async (isOld, { status, completionAttempts }) => {
    if (DEAD.includes(status)) {
      return act(isOld, next());
    }

    if (completionAttempts >= MAX_RETRIES) {
      readClock();

      return isOld ? write(mainDeath(_id)) : box.updateDeadEvents();
    }

    const chance = next();

    return chance > 0.9 ? expire(isOld) : attempt(isOld, chance);
  };

  return {
    row,
    born: (isOld) => {
      const doc = new box.Model({
        _id,
        event: EVENT,
        segregationRef: "LANE-1",
        ...box.props,
      }).toDocument();

      return collection.insertOne(isOld ? mainRow(doc) : doc);
    },
    live: async (steps, isOld) => {
      for (let n = 0; n < steps; n++) {
        const doc = await row();

        if (doc.status !== "COMPLETED") {
          await step(isOld(), doc);
        }
      }
    },
  };
};

const OLD = () => true;
const NEW = () => false;

// Frozen or not, forward, back and forward again.
const SEQUENCES = {
  "before this version": [OLD],
  "then in this version": [OLD, NEW],
  "through a rollout": [OLD, "both"],
  "rolled back and forward": [OLD, NEW, OLD, NEW],
  "converted, rolled back and forward": [OLD, "convert", NEW, OLD, NEW],
  "in this version alone": [NEW],
};

// An old version that writes a row after this one has its entries first.
const isMixed = (phases) =>
  phases.includes("both") ||
  phases.some((phase, i) => phase === OLD && phases.slice(0, i).includes(NEW));

const recordsOf = (row) => [
  ...(row.attemptHistory ?? []).map((record) => ["attempt", record]),
  ...[
    ["redriven", row.lastRedrive],
    ["purged", row.lastPurge],
    ["payload-edited", row.lastEdit],
  ].filter(([, record]) => record),
];

const asText = ({ kind, at: time, name, reasonCode, stack }) =>
  JSON.stringify([kind, time, name, reasonCode, stack]);

const withoutDeaths = (entries) =>
  entries.filter(({ kind }) => kind !== "dead-lettered").map(asText);

describe.each(Object.entries(SEQUENCES))(
  "events' lives %s",
  (_name, phases) => {
    const LIVES = 40;
    const conversions = [];

    beforeAll(async () => {
      vi.useFakeTimers({ toFake: ["Date"] });

      for (let n = 0; n < 2 * LIVES; n++) {
        const next = seeded(n + 1);
        const name = n % 2 ? "inbox" : "outbox";
        const life = aLife(name, next);
        await db.collection("inbox").deleteMany({});
        await db.collection("outbox").deleteMany({});
        await life.born(phases[0] === OLD);

        for (const phase of [...phases, "convert"]) {
          if (phase === "convert") {
            const row = await life.row();
            await up(db);
            conversions.push({ row, after: await life.row() });
          } else {
            await life.live(8, phase === "both" ? () => next() < 0.5 : phase);
          }
        }
      }

      vi.useRealTimers();
    }, 120_000);

    it("are converted to what `convert` says, and nothing else changes", () => {
      conversions.forEach(({ row: { _id, ...row }, after }) =>
        expect(after).toEqual({ _id, ...convertedRow(row) }),
      );
    });

    it("keep each record once, then the stored entries as they are, and add only deaths", () => {
      conversions.forEach(({ row, after }) => {
        const stored = row.history ?? [];
        const history = after.history ?? [];
        const given = [
          ...stored,
          ...recordsOf(row).map(([kind, record]) => ({ kind, ...record })),
        ].map(asText);
        const extra = history.map(asText);
        given.forEach((text) => {
          expect(extra).toContain(text);
          extra.splice(extra.indexOf(text), 1);
        });

        const isWiped = (text) =>
          Boolean(row.lastError?.at) && text.includes(row.lastError.at);
        expect(
          extra.filter(
            (text) => !text.includes("dead-lettered") && !isWiped(text),
          ),
        ).toEqual([]);

        const inOrder = history
          .map(asText)
          .reduce(
            (next, text) => next + Number(text === stored.map(asText)[next]),
            0,
          );
        const acts = withoutDeaths(history);
        const storedActs = withoutDeaths(stored);

        expect(inOrder).toBe(stored.length);
        expect(acts.slice(acts.length - storedActs.length)).toEqual(storedActs);
      });
    });

    it("keep the payload first edited, once", () => {
      conversions
        .filter(({ row }) => row.originalPayload)
        .forEach(({ row, after }) => {
          const edit = after.history.find(
            ({ kind, at: time }) =>
              kind === "payload-edited" && time === row.lastEdit.at,
          );

          expect([edit.before, edit.received].filter(Boolean)).toEqual([
            row.originalPayload,
          ]);
        });
    });

    it("have a death before every action, and end dead where the row is", () => {
      conversions.forEach(({ after: { status, history = [] } }) => {
        const kinds = history.map(({ kind }) => kind);
        const isUndead = (kind) =>
          [undefined, "attempt", "redriven"].includes(kind);

        kinds.forEach(
          (kind, i) =>
            ACTIONS.includes(kind) &&
            expect(isUndead(kinds[i - 1])).toBe(false),
        );
        expect(DEAD.includes(status) && isUndead(kinds.at(-1))).toBe(false);
      });
    });

    it.runIf(!isMixed(phases))("end as the status says", () => {
      conversions.forEach(({ after: { status, history = [] } }) => {
        const kinds = history.map(({ kind }) => kind);
        const died = kinds.lastIndexOf("dead-lettered");
        const isDead = died > kinds.lastIndexOf("redriven");

        expect(isDead).toBe(DEAD.includes(status));
        expect(status === "PURGED").toBe(
          isDead && kinds.lastIndexOf("purged") > died,
        );
      });
    });
  },
);
