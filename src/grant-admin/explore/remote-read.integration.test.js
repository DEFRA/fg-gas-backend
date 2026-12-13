import { randomUUID } from "node:crypto";
import { BSON, ObjectId } from "mongodb";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { exploreQueryOwner } from "../../../test/helpers/explore-query-owner.js";
import { CW_SOURCES } from "./owners/cw.sources.js";

// Caseworking's sources, as GAS defines them, run through GAS's engine twice
// over the same database: read in process, and read through an owner's query
// endpoint (test/helpers/explore-query-owner.js) as GAS reads an owner's.
// Each answer must be the same, and every read GAS sends must pass the
// owner's checks against an allow list as Caseworking's holds it.

vi.mock("../../common/logger.js");

const ACTOR_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const TOKEN = "cw-token";
const CASES = 1200;
const EVENTS = 900;
const START = Date.UTC(2026, 8, 1);
const WORKFLOWS = ["frps-private-beta", "pigs-might-fly"];
const STATUSES = ["RECEIVED", "IN_REVIEW", "APPROVED"];
const EVENT_STATUSES = ["COMPLETED", "COMPLETED", "FAILED", "DEAD_LETTER"];
const CW = { id: "cw", service: "CW", label: "Caseworking" };

const eventIndexes = (time) => [
  { [time]: -1, _id: -1 },
  { status: 1, [time]: -1, _id: -1 },
  { eventType: 1, [time]: -1, _id: -1 },
  { eventType: 1, status: 1, [time]: -1, _id: -1 },
  { status: 1, "lastError.name": 1, [time]: -1, _id: -1 },
  { status: 1, errorKey: 1, eventType: 1, [time]: -1, _id: -1 },
  { refs: 1, [time]: -1, _id: -1 },
];

// Caseworking's allow list, by agreement with GAS's definitions.
const ALLOW_LIST = {
  cases: {
    indexes: [
      { createdAt: -1, _id: -1 },
      { workflowCode: 1, createdAt: -1, _id: -1 },
      { workflowCode: 1, currentConfigVersion: 1, createdAt: -1, _id: -1 },
      { refs: 1, createdAt: -1, _id: -1 },
    ],
  },
  outbox: { indexes: eventIndexes("publicationDate") },
  inbox: { indexes: eventIndexes("publicationDate") },
  config_versions: { scan: true },
  workflows: { scan: true },
};

let replSet;
let mongoClient;
let db;
let ownerServer;
let run;
let merge;
let encodeCursor;
let fetches;
let meterFor;
let engineSourceOf;
let remoteStore;
let queryCwExplore;
let cwExploreFailure;
let knownValuesOf;
let readOwnerValues;
let sources;

const caseOf = (n) => {
  const caseRef = `CASE-${String(n).padStart(5, "0")}`;
  const sbi = String(900_000_000 + (n % 40));

  return {
    _id: new ObjectId(),
    caseRef,
    workflowCode: WORKFLOWS[n % 2],
    currentConfigVersion: `1.${n % 3}.0`,
    currentStatus: STATUSES[n % 3],
    createdAt: new Date(START + Math.floor(n / 2) * 60_000),
    refs: [`ref:${caseRef.toLowerCase()}`, `sbi:${sbi}`],
    closed: n % 5 === 0,
    payload: {
      identifiers: { sbi },
      answers: {
        applicant: { business: { name: `Farm ${n}` } },
        parcels: Array.from({ length: n % 4 }, (_, p) => ({
          parcelId: `P${p}`,
          area: p + n / 100,
        })),
      },
    },
    notes: "a case note of a good few words ".repeat(n % 7 === 0 ? 400 : 3),
  };
};

const eventOf = (n, iso) => {
  const at = new Date(START + 500 + Math.floor(n / 2) * 1000);

  return {
    _id: new ObjectId(),
    publicationDate: iso ? at.toISOString() : at,
    status: EVENT_STATUSES[n % 4],
    eventType: iso ? "CreateCase" : "CaseStatusUpdated",
    refs: [`ref:case-${String(n % 300).padStart(5, "0")}`, `id:e${n}`],
    event: { id: `e${n}`, data: { caseRef: `CASE-${n % 300}` } },
    lastError: n % 4 === 2 ? { name: "Boom", message: "x".repeat(50) } : null,
    completionAttempts: n % 3,
  };
};

const versionOf = (n) => ({
  _id: new ObjectId(),
  grantCode: WORKFLOWS[n % 2],
  version: `1.${n}.0`,
  status: n % 3 === 0 ? "draft" : "active",
  fetchStatus: n % 4 === 0 ? "pending" : "fetched",
  receivedAt: new Date(START + n * 3_600_000).toISOString(),
});

const definitionOf = (n) => ({
  _id: new ObjectId(),
  code: WORKFLOWS[n % 2],
  version: `1.${n}.0`,
  definition: { phases: [{ code: `phase-${n}`, stages: [{ code: "s1" }] }] },
});

const query = (source, overrides = {}) => ({
  v: 4,
  source,
  mode: overrides.groupBy ? "groups" : "rows",
  columns: [{ path: "_id" }],
  where: null,
  unwind: [],
  groupBy: null,
  orderBy: null,
  limit: 50,
  positions: null,
  ...overrides,
});

const test = (path, op, ...values) => ({ path, op, values });

const caught = (promise) =>
  promise.then(
    () => null,
    (error) => error.refusal ?? error,
  );

const owner = () => ({
  ...CW,
  query: queryCwExplore,
  failure: cwExploreFailure,
});

const headers = { "x-actor": "Jo Operator", "x-actor-id": ACTOR_ID };

// One source both ways: as GAS's engine reads it in process, and through
// the owner's endpoint.
const bothWays = (name) => {
  const local = sources.get(name);

  return {
    local,
    remote: () => ({
      ...local,
      store: remoteStore({
        owner: owner(),
        headers,
        queryId: randomUUID(),
      }),
    }),
  };
};

const sameBothWays = async (name, asked, read = run.runPart) => {
  const { local, remote } = bothWays(name);
  const here = await read(local, asked);
  const there = await read(remote(), asked);

  expect(there).toEqual(here);

  return here;
};

const allRows = (part) => part.boxes.flatMap(({ rows }) => rows);

const keepLooking = async (source, asked) => {
  const seen = [];
  let positions = null;

  for (let pages = 0; pages < 40; pages += 1) {
    const part = await run.runPart(source, { ...asked, positions });
    const merged = merge.mergeWindowed(part.boxes, asked);

    seen.push(...merged.rows.map(({ box, key }) => `${box}/${key.i}`));

    if (merged.end) {
      return seen;
    }

    positions = Object.fromEntries(
      Object.entries(merged.positions).map(([id, at]) => [
        id,
        at && encodeCursor(at),
      ]),
    );
  }

  throw new Error("Never ended");
};

const meter = () => meterFor(Date.now() + 20_000);

const rowsToFetch = (part) =>
  part.boxes.flatMap((box) =>
    box.rows.map((row) => ({ box: box.id, id: row.id, at: row.at })),
  );

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  vi.stubEnv("MONGO_URI", replSet.getUri());
  vi.stubEnv("MONGO_DATABASE", "explore-remote-read-test");
  vi.resetModules();

  ({ mongoClient, db } = await import("../../common/mongo-client.js"));
  await mongoClient.connect();

  ownerServer = exploreQueryOwner({ db, allowList: ALLOW_LIST, token: TOKEN });
  vi.stubEnv("CW_BACKEND_URL", await ownerServer.start());
  vi.stubEnv("CW_BACKEND_TOKEN", TOKEN);
  vi.resetModules();

  ({ mongoClient, db } = await import("../../common/mongo-client.js"));
  await mongoClient.connect();
  run = await import("../../common/explore/run.js");
  merge = await import("../../common/explore/merge.js");
  fetches = await import("../../common/explore/document-fetch.js");
  ({ encodeCursor } = await import("../../common/buckets/cursor.js"));
  ({ meterFor } = await import("../../common/explore/meter.js"));
  ({ engineSourceOf } = await import("./descriptors.js"));
  ({ remoteStore } = await import("./remote-store.js"));
  ({ queryCwExplore, cwExploreFailure } =
    await import("../repositories/cw-explore.repository.js"));
  ({ knownValuesOf } = await import("../../common/explore/describe.js"));
  ({ readOwnerValues } = await import("./owner-values.js"));
  const { ensureIndexes } = await import("../../common/buckets/indexes.js");
  const { localStore } = await import("../../common/explore/store.js");

  // Each source as GAS's engine reads it, in process: the same database.
  sources = new Map(
    CW_SOURCES.map((declared) => [
      declared.name,
      { ...engineSourceOf(CW, declared), store: localStore },
    ]),
  );

  await db
    .collection("cases")
    .insertMany(Array.from({ length: CASES }, (_, n) => caseOf(n)));
  await db
    .collection("outbox")
    .insertMany(Array.from({ length: EVENTS }, (_, n) => eventOf(n, false)));
  await db
    .collection("inbox")
    .insertMany(Array.from({ length: EVENTS }, (_, n) => eventOf(n, true)));
  await db
    .collection("config_versions")
    .insertMany(Array.from({ length: 30 }, (_, n) => versionOf(n)));
  await db
    .collection("workflows")
    .insertMany(Array.from({ length: 30 }, (_, n) => definitionOf(n)));

  for (const source of sources.values()) {
    for (const box of fetches.boxesOf(source)) {
      await ensureIndexes(db, box.bucket);
    }
  }
}, 120_000);

afterEach(async () => {
  // Every read GAS sent was inside the contract, and none is left open.
  expect(ownerServer.refused).toEqual([]);
  await vi.waitFor(() => expect(ownerServer.running()).toBe(0));
  expect(ownerServer.busiest).toBeLessThanOrEqual(4);
});

afterAll(async () => {
  await ownerServer?.stop();
  await mongoClient?.close();
  await replSet?.stop();
});

describe("an owner's source, read through its query endpoint", () => {
  it("answers an index read as GAS reads it in process", async () => {
    const part = await sameBothWays(
      "cases",
      query("cases", {
        columns: [
          { path: "caseRef" },
          { path: "currentStatus" },
          { path: "payload.answers.applicant.business.name" },
        ],
        where: test("workflowCode", "eq", "pigs-might-fly"),
      }),
    );

    expect(allRows(part)).toHaveLength(50);
  });

  it("sends each read the operator and one id for the query", async () => {
    const before = ownerServer.reads.length;

    await sameBothWays(
      "cases",
      query("cases", { where: test("workflowCode", "eq", "pigs-might-fly") }),
    );

    const sent = ownerServer.reads.slice(before);

    expect(sent.length).toBeGreaterThan(0);
    expect(
      new Set(sent.map((read) => read.headers["x-explore-query-id"])).size,
    ).toBe(1);
    sent.forEach(({ headers: got }) =>
      expect(got).toMatchObject({
        authorization: `Bearer ${TOKEN}`,
        "x-actor": "Jo Operator",
        "x-actor-id": ACTOR_ID,
        "x-explore-protocol": "1",
        "accept-encoding": "identity",
      }),
    );
    sent.forEach(({ read }) => expect(read).not.toHaveProperty("source"));
  });

  it("reads a stored fact's known values as GAS reads its own, through the line it leads, or whole", async () => {
    const valuesBothWays = async (name) => {
      const { local, remote } = bothWays(name);
      const there = remote();
      const here = await knownValuesOf(local);

      expect(
        await knownValuesOf(there, readOwnerValues(there, there.store)),
      ).toEqual(here);

      return here;
    };
    const before = ownerServer.reads.length;

    expect((await valuesBothWays("cases")).get("workflowCode")).toEqual(
      WORKFLOWS.map((value) => ({ value, label: value })),
    );
    expect((await valuesBothWays("workflows")).get("grantCode")).toEqual(
      WORKFLOWS.map((value) => ({ value, label: value })),
    );
    expect(
      ownerServer.reads
        .slice(before)
        .map(({ read }) => [
          read.collection,
          read.hint &&
            Object.fromEntries(
              Object.entries(read.hint).map(([key, way]) => [key, Number(way)]),
            ),
        ]),
    ).toEqual([
      ["cases", { workflowCode: 1, createdAt: -1, _id: -1 }],
      ["config_versions", undefined],
    ]);
  });

  it("counts, and groups, as in process", async () => {
    await sameBothWays(
      "cases",
      query("cases", {
        mode: "count",
        columns: [{ fn: "count", path: "*" }],
        where: test("workflowCode", "eq", "frps-private-beta"),
      }),
    );
    await sameBothWays(
      "cases",
      query("cases", {
        columns: [{ path: "currentStatus" }, { fn: "count", path: "*" }],
        groupBy: { path: "currentStatus" },
      }),
    );
  });

  it("finds a record by a ref, and by an answer path it scans", async () => {
    const [byRef] = allRows(
      await sameBothWays(
        "cases",
        query("cases", {
          columns: [{ path: "caseRef" }],
          where: test("caseRef", "eq", "CASE-00042"),
        }),
      ),
    );

    expect(byRef.cells).toEqual({ c0: "CASE-00042" });

    await sameBothWays(
      "cases",
      query("cases", {
        columns: [{ path: "caseRef" }],
        where: test("payload.identifiers.sbi", "eq", "900000007"),
      }),
    );
  });

  it("pages through windows as in process, to the end", async () => {
    const asked = query("cases", {
      where: test("currentStatus", "eq", "APPROVED"),
      limit: 60,
    });
    const { local, remote } = bothWays("cases");
    const here = await keepLooking(local, asked);

    expect(here).toHaveLength(CASES / 3);
    expect(await keepLooking(remote(), asked)).toEqual(here);
  });

  it("reads events across both boxes, of either time type", async () => {
    const part = await sameBothWays(
      "events",
      query("events", {
        columns: [{ path: "service" }, { path: "box" }, { path: "status" }],
        where: test("status", "eq", "DEAD_LETTER"),
      }),
    );

    expect(part.boxes.map(({ id }) => id)).toEqual(["cw.outbox", "cw.inbox"]);
    expect(allRows(part)[0].open).toMatchObject({
      kind: "event",
      service: "CW",
    });

    await sameBothWays(
      "events",
      query("events", {
        columns: [{ path: "eventType" }, { fn: "count", path: "*" }],
        groupBy: { path: "eventType" },
      }),
    );
  });

  it("reads a small source whole, with its attached records", async () => {
    const part = await sameBothWays(
      "workflows",
      query("workflows", {
        columns: [
          { path: "grantCode" },
          { path: "version" },
          { path: "definition.definition.phases.code" },
        ],
        where: test("status", "eq", "active"),
      }),
    );

    expect(allRows(part)[0].open).toMatchObject({ kind: "workflow" });
    expect(allRows(part).length).toBe(20);
  });

  describe("documents", () => {
    const documentsQuery = (source, documents, extra = {}) =>
      query(source, {
        columns: [{ path: "caseRef" }],
        where: test("workflowCode", "eq", "pigs-might-fly"),
        limit: 30,
        documents: { whole: true, id: true, ...documents },
        ...extra,
      });

    const fetchBothWays = async (source, documents, extra) => {
      const asked = documentsQuery(source, documents, extra);
      const part = await run.runPart(sources.get(source), asked);
      const rows = rowsToFetch(part);
      const { local, remote } = bothWays(source);
      const here = await fetches.fetchDocuments(local, asked, {
        rows,
        meter: meter(),
        bytes: 16 * 1024 * 1024,
      });
      const there = await fetches.fetchDocuments(remote(), asked, {
        rows,
        meter: meter(),
        bytes: 16 * 1024 * 1024,
      });

      expect(there).toEqual(here);

      return here;
    };

    it("fetches the rows' documents as in process", async () => {
      const documents = await fetchBothWays("cases", {});

      expect(documents).toHaveLength(30);
      expect(
        BSON.deserialize(Buffer.from(documents[0].doc, "base64")),
      ).toHaveProperty("caseRef");
    });

    it("fetches their previews, cut by the owner as GAS cuts its own", async () => {
      const starts = await fetchBothWays("cases", { mode: "starts" });

      expect(starts.some((entry) => entry.start.cut)).toBe(true);
    });

    it("fetches a small source's documents, with what is attached", async () => {
      await fetchBothWays(
        "workflows",
        { mode: "starts" },
        { where: test("status", "eq", "active") },
      );
      await fetchBothWays("workflows", {}, { where: null });
    });

    it("refuses a count of what isn't a list, naming its type, as in process", async () => {
      const asked = documentsQuery(
        "cases",
        { whole: false },
        {
          columns: [{ fn: "count", path: "currentStatus", as: "n" }],
        },
      );
      const part = await run.runPart(sources.get("cases"), {
        ...asked,
        columns: [{ path: "caseRef" }],
      });
      const rows = rowsToFetch(part).slice(0, 3);
      const { local, remote } = bothWays("cases");
      const read = (source) =>
        fetches
          .fetchDocuments(source, asked, {
            rows,
            meter: meter(),
            bytes: 16 * 1024 * 1024,
          })
          .then(
            () => null,
            ({ refusal, detail }) => ({ refusal, detail }),
          );
      const here = await read(local);

      expect(here).toEqual({
        refusal: "MONGOD_ERROR",
        detail: { fn: "count", type: "string", column: 0 },
      });
      expect(await read(remote())).toEqual(here);
    });
  });
});

describe("an owner whose answer is cut at its byte cap", () => {
  let small;
  let url;

  beforeAll(async () => {
    small = exploreQueryOwner({
      db,
      allowList: ALLOW_LIST,
      token: TOKEN,
      maxBytes: 64 * 1024,
    });
    url = await small.start();
  });

  afterAll(() => small.stop());

  const throughSmall = (name) => ({
    ...sources.get(name),
    store: remoteStore({
      owner: {
        ...owner(),
        query: async (body, options) => {
          const { wreck } = await import("../../common/wreck.js");
          const pending = wreck.request(
            "POST",
            `${url}/actuators/explore/query`,
            {
              payload: body,
              headers: { ...options.headers, authorization: `Bearer ${TOKEN}` },
            },
          );

          options.signal.addEventListener("abort", () => pending.req.destroy());

          return pending;
        },
      },
      headers,
      queryId: randomUUID(),
    }),
  });

  it("ends a window at the last record it sent, going on from there", async () => {
    const asked = query("cases", {
      columns: [{ path: "notes" }],
      where: test("currentStatus", "eq", "APPROVED"),
      limit: 300,
    });
    const here = await run.runPart(sources.get("cases"), asked);
    const there = await run.runPart(throughSmall("cases"), asked);

    expect(small.ended.some(({ status }) => status.status === "tooBig")).toBe(
      true,
    );
    expect(there.boxes[0]).toMatchObject({ partial: true, end: false });
    expect(allRows(there).length).toBeLessThan(allRows(here).length);
    expect(allRows(there)).toEqual(
      allRows(here).slice(0, allRows(there).length),
    );
    expect(small.refused).toEqual([]);
  });

  it("refuses a read that must see every record as too big", async () => {
    expect(
      await caught(
        run.runPart(
          throughSmall("cases"),
          query("cases", {
            columns: [{ path: "notes" }],
            where: test("workflowCode", "eq", "frps-private-beta"),
            limit: 500,
          }),
        ),
      ),
    ).toBe("TOO_BIG");
    expect(
      await caught(
        run.runPart(
          throughSmall("cases"),
          query("cases", {
            columns: [{ path: "notes" }, { fn: "count", path: "*" }],
            groupBy: { path: "notes" },
          }),
        ),
      ),
    ).toBe("TOO_BIG");
  });

  it.each([
    ["documents", { whole: true, id: true }],
    ["starts", { whole: true, id: true, mode: "starts" }],
  ])(
    "fetches every row's %s, asking again for those an answer left out",
    async (_, documents) => {
      const asked = query("cases", {
        columns: [{ path: "caseRef" }],
        where: test("workflowCode", "eq", "pigs-might-fly"),
        limit: 50,
        documents,
      });
      const rows = rowsToFetch(await run.runPart(sources.get("cases"), asked));
      const fetch = (source) =>
        fetches.fetchDocuments(source, asked, {
          rows,
          meter: meter(),
          bytes: 16 * 1024 * 1024,
        });
      const cutBefore = small.ended.filter(
        ({ status }) => status.status === "tooBig",
      ).length;
      const there = await fetch(throughSmall("cases"));

      expect(there).toEqual(await fetch(sources.get("cases")));
      expect(there).toHaveLength(50);

      if (!documents.mode) {
        expect(
          small.ended.filter(({ status }) => status.status === "tooBig"),
        ).toHaveLength(cutBefore + 1);
      }
    },
  );
});
