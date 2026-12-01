import { ObjectId } from "mongodb";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

let replSet;
let mongoClient;
let db;
let markPermanentFailure;
let commands;

const boxes = {};

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const AT = expect.stringMatching(ISO);
const CLAIM = "claim-token";
const MAX_RETRIES = 5;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  vi.stubEnv("MONGO_URI", `${replSet.getUri()}&monitorCommands=true`);
  vi.stubEnv("MONGO_DATABASE", "event-history-test");
  vi.resetModules();

  ({ mongoClient, db } = await import("../../common/mongo-client.js"));
  const inbox = await import("./inbox.repository.js");
  const outbox = await import("./outbox.repository.js");
  const { Inbox } = await import("../models/inbox.js");
  const { Outbox } = await import("../models/outbox.js");
  ({ markPermanentFailure } = await import("../retryable.js"));

  boxes.inbox = { ...inbox, Model: Inbox, expire: inbox.processExpiredEvents };
  boxes.outbox = {
    ...outbox,
    Model: Outbox,
    expire: outbox.updateExpiredEvents,
  };

  await mongoClient.connect();
}, 120_000);

afterAll(async () => {
  await mongoClient?.close();
  await replSet?.stop();
  vi.unstubAllEnvs();
});

beforeEach(async () => {
  await db.collection("inbox").deleteMany({});
  await db.collection("outbox").deleteMany({});
});

const anAttempt = (n) => ({
  kind: "attempt",
  at: new Date(Date.UTC(2026, 5, 16, 10, 0, n)).toISOString(),
  name: "Error",
  message: `attempt ${n}`,
  stack: null,
});

const DEATH = { kind: "dead-lettered", at: "2026-06-16T10:00:02.000Z" };
const DIED = [anAttempt(1), anAttempt(2), DEATH];

const SPECIFIC = {
  inbox: {
    source: "CW",
    type: "case.status.updated",
    messageId: "msg-1",
    eventTime: "2026-06-16T10:00:00.000Z",
  },
  outbox: { target: "arn:aws:sns:eu-west-2:000000000000:topic" },
};

describe.each(["inbox", "outbox"])("%s history on Mongo", (name) => {
  const box = () => boxes[name];
  const collection = () => db.collection(name);

  const aRow = (overrides = {}) => ({
    _id: new ObjectId(),
    ...SPECIFIC[name],
    event: { id: "evt-1", time: "2026-06-16T10:00:00.000Z", data: { a: 0 } },
    segregationRef: "SEG-1",
    publicationDate: "2026-06-16T10:00:00.000Z",
    eventType: "CaseStatusUpdated",
    refs: ["ref:abc"],
    status: "PUBLISHED",
    completionAttempts: 0,
    completionDate: null,
    expireAt: null,
    lastError: null,
    errorKey: null,
    claimedBy: null,
    claimExpiresAt: null,
    ...overrides,
  });

  const insert = async (overrides) => {
    const row = aRow(overrides);
    await collection().insertOne(row);
    return row;
  };

  const aDeadLetter = (overrides) => ({
    status: "DEAD_LETTER",
    completionAttempts: 2,
    lastError: { name: "Error", message: "attempt 2" },
    errorKey: "Error: attempt <n>",
    history: DIED,
    ...overrides,
  });

  const aClaim = (overrides) => ({
    status: "PROCESSING",
    claimedBy: CLAIM,
    claimExpiresAt: new Date(Date.now() + 60_000),
    ...overrides,
  });

  const stored = ({ _id }) => collection().findOne({ _id });

  const idOf = ({ _id }) => _id.toHexString();

  // Every write is one statement, so what it changes lands together.
  const writesOf = async (run) => {
    commands = [];
    const record = ({ commandName, command }) =>
      ["update", "findAndModify", "insert"].includes(commandName) &&
      commands.push(command);
    mongoClient.on("commandStarted", record);

    try {
      await run();
    } finally {
      mongoClient.off("commandStarted", record);
    }

    return commands.flatMap(({ updates = [{}] }) => updates);
  };

  describe("a save", () => {
    it("keeps the rest of the row as another writer left it", async () => {
      const row = await insert({ history: DIED });
      const [event] = await box().claimEvents(CLAIM, "SEG-1");
      const changed = { data: { a: "changed" } };
      await collection().updateOne(
        { _id: row._id },
        { $set: { event: changed, refs: ["ref:new"] } },
      );
      event.markAsComplete();

      await box().update(event, CLAIM);

      const { status, completionDate, expireAt, ...after } = await stored(row);
      const { status: _, completionDate: __, expireAt: ___, ...before } = row;

      expect(after).toEqual({ ...before, event: changed, refs: ["ref:new"] });
      expect(status).toBe("COMPLETED");
      expect(completionDate).toMatch(ISO);
      expect(expireAt).toBeInstanceOf(Date);
    });

    it("keeps the last error, its key and the history of a row that then completes", async () => {
      const row = await insert(
        aClaim({
          lastError: { name: "Error", message: "attempt 1" },
          errorKey: "Error: attempt <n>",
          completionAttempts: 1,
          history: [anAttempt(1)],
        }),
      );
      const event = box().Model.fromDocument(row);
      event.markAsComplete();

      await box().update(event, CLAIM);

      expect(await stored(row)).toMatchObject({
        status: "COMPLETED",
        lastError: row.lastError,
        errorKey: row.errorKey,
        completionAttempts: 1,
        history: [anAttempt(1)],
      });
    });

    it("counts a failure and appends its attempt in one write", async () => {
      const row = await insert(
        aClaim({ completionAttempts: 1, history: [anAttempt(1)] }),
      );
      const event = box().Model.fromDocument(row);
      event.markAsFailed(new TypeError("$kaput"));

      const writes = await writesOf(() => box().update(event, CLAIM));

      expect(writes).toHaveLength(1);
      expect(await stored(row)).toMatchObject({
        status: "FAILED",
        completionAttempts: 2,
        lastError: { name: "TypeError", message: "$kaput" },
        errorKey: "TypeError: $kaput",
        claimedBy: null,
        history: [
          anAttempt(1),
          {
            kind: "attempt",
            at: AT,
            name: "TypeError",
            message: "$kaput",
            stack: expect.stringContaining("TypeError: $kaput"),
          },
        ],
      });
    });

    it("starts the history of a row nothing has happened to", async () => {
      const row = await insert(aClaim());
      const event = box().Model.fromDocument(row);
      event.markAsFailed();

      await box().update(event, CLAIM);

      expect((await stored(row)).history).toEqual([
        { kind: "attempt", at: AT, name: "Error", message: "", stack: null },
      ]);
    });

    it("clears a completion date and deadline left on the row", async () => {
      const row = await insert(
        aClaim({
          completionDate: "2026-06-16T10:00:00.000Z",
          expireAt: new Date("2026-09-16T10:00:00.000Z"),
        }),
      );
      const event = box().Model.fromDocument(row);
      event.markAsFailed(new Error("boom"));

      await box().update(event, CLAIM);

      expect(await stored(row)).toMatchObject({
        completionDate: null,
        expireAt: null,
      });
    });

    it.each([
      ["a completion", (event) => event.markAsComplete()],
      ["a failure", (event) => event.markAsFailed(new Error("late"))],
    ])("writes nothing of %s whose claim was lost", async (_name, mark) => {
      const row = await insert(
        aClaim({ claimedBy: "another", history: [anAttempt(1)] }),
      );
      const event = box().Model.fromDocument(row);
      mark(event);

      expect(await box().update(event, CLAIM)).toMatchObject({
        matchedCount: 0,
      });
      expect(await stored(row)).toEqual(row);
    });
  });

  it("looks for the next message without its payload or its history", async () => {
    const row = await insert({ history: [anAttempt(1)] });
    const replies = [];
    const record = ({ reply }) =>
      replies.push(...(reply.cursor?.firstBatch ?? []));
    mongoClient.on("commandSucceeded", record);

    const next = await box().findNextMessage([]);
    mongoClient.off("commandSucceeded", record);

    expect(next).toMatchObject({ _id: row._id, segregationRef: "SEG-1" });
    expect(replies).not.toEqual([]);
    for (const reply of replies) {
      expect(reply).not.toHaveProperty("event");
      expect(reply).not.toHaveProperty("history");
    }
  });

  it("claims without the history or the last error", async () => {
    await insert({
      history: [anAttempt(1)],
      lastError: { name: "Error", message: "attempt 1" },
    });
    let claimed;
    const record = ({ reply }) => {
      claimed = reply.value ?? claimed;
    };
    mongoClient.on("commandSucceeded", record);

    await box().claimEvents(CLAIM, "SEG-1");
    mongoClient.off("commandSucceeded", record);

    expect(claimed).toMatchObject({ status: "PROCESSING", claimedBy: CLAIM });
    expect(claimed).not.toHaveProperty("history");
    expect(claimed).not.toHaveProperty("lastError");
  });

  describe("an expired claim", () => {
    const expired = { claimExpiresAt: new Date(0) };

    it("is a counted attempt of each row, in one write", async () => {
      const first = await insert(
        aClaim({
          ...expired,
          completionAttempts: 1,
          completionDate: "2026-06-16T10:00:00.000Z",
          history: [anAttempt(1)],
        }),
      );
      const second = await insert(aClaim(expired));
      const attempt = {
        kind: "attempt",
        at: AT,
        name: "ClaimExpired",
        message: "claim expired before completion",
        stack: null,
      };

      const writes = await writesOf(() => box().expire());

      expect(writes).toHaveLength(1);
      expect(await stored(first)).toMatchObject({
        status: "FAILED",
        completionAttempts: 2,
        completionDate: null,
        lastError: {
          name: "ClaimExpired",
          message: "claim expired before completion",
        },
        errorKey: "ClaimExpired: claim expired before completion",
        claimedBy: null,
        claimExpiresAt: null,
        history: [anAttempt(1), attempt],
      });
      expect((await stored(second)).history).toEqual([attempt]);
    });

    it.each(["DEAD_LETTER", "COMPLETED", "PURGED"])(
      "leaves a %s row alone",
      async (status) => {
        const row = await insert(aClaim({ ...expired, status }));

        await box().expire();

        expect(await stored(row)).toEqual(row);
      },
    );
  });

  describe("a death", () => {
    it("is appended by the sweep, in one write, once", async () => {
      const row = await insert({
        status: "FAILED",
        completionAttempts: MAX_RETRIES,
        errorKey: "Error: boom",
        history: [anAttempt(1)],
      });

      const writes = await writesOf(() => box().updateDeadEvents());
      await box().updateDeadEvents();

      expect(writes).toHaveLength(1);
      expect(await stored(row)).toMatchObject({
        status: "DEAD_LETTER",
        errorKey: "Error: boom",
        history: [anAttempt(1), { kind: "dead-lettered", at: AT }],
      });
    });

    it("gets the key of a death with no error, where it has none", async () => {
      const row = await insert({
        status: "FAILED",
        completionAttempts: MAX_RETRIES,
      });

      await box().updateDeadEvents();

      expect((await stored(row)).errorKey).toBe("No error recorded");
    });

    it.each(["COMPLETED", "PURGED"])(
      "never comes to a %s row",
      async (status) => {
        const row = await insert({ status, completionAttempts: MAX_RETRIES });

        await box().updateDeadEvents();

        expect(await stored(row)).toEqual(row);
      },
    );

    it("is appended once where the segregation ref is missing", async () => {
      const row = await insert({ segregationRef: null });

      await box().deadLetterEvent(row);
      const { modifiedCount } = await box().deadLetterEvent(row);

      expect(modifiedCount).toBe(0);
      expect(await stored(row)).toMatchObject({
        status: "DEAD_LETTER",
        errorKey: "No error recorded",
        history: [{ kind: "dead-lettered", at: AT }],
      });
    });

    it.each([
      ["claimed", { status: "PROCESSING", claimedBy: "another" }],
      ["completed", { status: "COMPLETED" }],
      ["redriven", { status: "RESUBMITTED" }],
    ])(
      "never comes to a row %s since it was read",
      async (_name, overrides) => {
        const row = await insert({ segregationRef: null, ...overrides });

        await box().deadLetterEvent(row);

        expect(await stored(row)).toEqual(row);
      },
    );
  });

  describe("a redrive", () => {
    it("is appended to all that came before, in one write", async () => {
      const row = await insert(
        aDeadLetter({ payloadRevision: 1, expireAt: new Date() }),
      );

      const writes = await writesOf(() =>
        box().redriveById(idOf(row), { by: "$event" }),
      );

      expect(writes).toHaveLength(1);
      expect(await stored(row)).toMatchObject({
        status: "RESUBMITTED",
        completionAttempts: 0,
        payloadRevision: 2,
        expireAt: null,
        lastError: row.lastError,
        errorKey: row.errorKey,
        history: [...DIED, { kind: "redriven", at: AT, by: "$event" }],
      });
    });

    it("stores no name where none was given", async () => {
      const row = await insert(aDeadLetter());

      await box().redriveById(idOf(row), { by: null });

      expect((await stored(row)).history.at(-1).by).toBeNull();
    });

    it("leaves a live row alone", async () => {
      const row = await insert({ status: "FAILED" });

      expect(await box().redriveById(idOf(row), { by: null })).toBe(false);
      expect(await stored(row)).toEqual(row);
    });
  });

  describe("a purge", () => {
    const aPurge = { by: "Ada", reasonCode: "OTHER", note: "$event.id" };

    it("is appended to all that came before, in one write", async () => {
      const row = await insert(aDeadLetter());

      const writes = await writesOf(() => box().purgeById(idOf(row), aPurge));
      const after = await stored(row);

      expect(writes).toHaveLength(1);
      expect(after).toMatchObject({
        status: "PURGED",
        payloadRevision: 1,
        event: row.event,
        completionAttempts: 2,
        lastError: row.lastError,
        history: [...DIED, { kind: "purged", at: AT, ...aPurge }],
      });
      expect(after.expireAt).toBeInstanceOf(Date);
    });

    it.each(["FAILED", "PURGED"])("leaves a %s row alone", async (status) => {
      const row = await insert(aDeadLetter({ status }));

      expect(await box().purgeById(idOf(row), aPurge)).toBe(false);
      expect(await stored(row)).toEqual(row);
    });
  });

  describe("an edit", () => {
    const anEdit = (n, overrides = {}) => ({
      revision: n - 1,
      event: {
        id: "evt-1",
        time: "2026-06-16T10:00:00.000Z",
        data: { a: n },
      },
      by: "Ada",
      note: `edit ${n}`,
      ...overrides,
    });

    const editTimes = async (row, times) => {
      for (let n = 1; n <= times; n++) {
        expect(await box().editPayloadById(idOf(row), anEdit(n))).toBe(true);
      }

      return stored(row);
    };

    const editsOf = ({ history }) =>
      history.filter(({ kind }) => kind === "payload-edited");

    it("keeps the payload it replaced, in one write", async () => {
      const row = await insert(aDeadLetter());

      const writes = await writesOf(() =>
        box().editPayloadById(idOf(row), anEdit(1)),
      );
      const after = await stored(row);

      expect(writes).toHaveLength(1);
      expect(after).toMatchObject({
        status: "DEAD_LETTER",
        payloadRevision: 1,
        event: anEdit(1).event,
      });
      expect(after.history).toEqual([
        ...DIED,
        {
          kind: "payload-edited",
          at: AT,
          by: "Ada",
          note: "edit 1",
          before: row.event,
        },
      ]);
    });

    it("stores what the request said as it was written", async () => {
      const row = await insert(aDeadLetter());
      const event = {
        id: "$event.id",
        type: "$status",
        time: "2026-06-16T10:00:00.000Z",
        data: { price: "$10", list: ["$$ROOT", { x: "$event" }], "a.b": 1 },
      };

      await box().editPayloadById(
        idOf(row),
        anEdit(1, { event, by: "$claimedBy", note: "$event" }),
      );
      await box().editPayloadById(idOf(row), anEdit(2));
      const after = await stored(row);

      expect(after.history.at(-2)).toMatchObject({
        by: "$claimedBy",
        note: "$event",
      });
      expect(after.history.at(-1).before).toEqual(event);
    });

    it("replaces the whole event rather than merging into it", async () => {
      const row = await insert(
        aDeadLetter({ event: { id: "evt-1", data: { gone: true } } }),
      );
      const event = { id: "evt-1", data: {} };

      await box().editPayloadById(idOf(row), anEdit(1, { event }));

      expect((await stored(row)).event).toEqual(event);
    });

    it("keeps what the first and the newest five replaced", async () => {
      const row = await insert(aDeadLetter());

      const edits = editsOf(await editTimes(row, 8));

      expect(edits.map(({ before }) => before?.data.a)).toEqual([
        0,
        undefined,
        undefined,
        3,
        4,
        5,
        6,
        7,
      ]);
      expect(edits[1]).toEqual({
        kind: "payload-edited",
        at: AT,
        by: "Ada",
        note: "edit 2",
      });
    });

    it("keeps all six of six edits, and everything that is no edit", async () => {
      const row = await insert(aDeadLetter());

      const after = await editTimes(row, 6);

      expect(editsOf(after).map(({ before }) => before.data.a)).toEqual([
        0, 1, 2, 3, 4, 5,
      ]);
      expect(after.history.slice(0, DIED.length)).toEqual(DIED);
    });

    it("ages nothing but a before", async () => {
      const row = await insert(
        aDeadLetter({
          history: [
            { kind: "payload-edited", at: DEATH.at, by: "Ada", note: "n" },
            {
              kind: "payload-edited",
              at: DEATH.at,
              by: "Ada",
              note: "n",
              before: { id: "evt-0" },
              extra: { id: "evt-0" },
            },
          ],
        }),
      );

      const edits = editsOf(await editTimes(row, 5));

      expect(edits[1]).toEqual({
        kind: "payload-edited",
        at: DEATH.at,
        by: "Ada",
        note: "n",
        extra: { id: "evt-0" },
      });
    });

    it.each([
      ["at another revision", aDeadLetter({ payloadRevision: 4 })],
      ["that is not dead", { status: "FAILED" }],
    ])("leaves a row %s alone", async (_name, overrides) => {
      const row = await insert(overrides);

      expect(await box().editPayloadById(idOf(row), anEdit(1))).toBe(false);
      expect(await stored(row)).toEqual(row);
    });

    it("lets only one of two edits from one revision land", async () => {
      const row = await insert(aDeadLetter());

      const landed = await Promise.all([
        box().editPayloadById(idOf(row), anEdit(1)),
        box().editPayloadById(idOf(row), anEdit(1)),
      ]);

      expect(landed.filter(Boolean)).toHaveLength(1);
      expect(editsOf(await stored(row))).toHaveLength(1);
    });
  });

  describe.each([
    ["history", [null, {}, "attempt"]],
    ["payloadRevision", [null, "1"]],
  ])("a malformed %s", (field, values) => {
    const WRITES = {
      redrive: (row) => box().redriveById(idOf(row), { by: null }),
      purge: (row) =>
        box().purgeById(idOf(row), {
          by: "Ada",
          reasonCode: "OTHER",
          note: "n",
        }),
      ...(field === "history" && {
        edit: (row) =>
          box().editPayloadById(idOf(row), {
            revision: 0,
            event: { id: "evt-1" },
            by: "Ada",
            note: "n",
          }),
      }),
    };

    it.each(
      values.flatMap((value) =>
        Object.keys(WRITES).map((write) => [value, write]),
      ),
    )("as %j fails a %s, and stays as it was", async (value, write) => {
      const row = await insert(aDeadLetter({ [field]: value }));

      await expect(WRITES[write](row)).rejects.toThrow();
      expect(await stored(row)).toEqual(row);
    });
  });

  it.each([null, {}, "attempt"])(
    "fails a death, a failure and an expiry of a row whose history is %j",
    async (history) => {
      const dead = await insert({
        status: "FAILED",
        completionAttempts: MAX_RETRIES,
        history,
      });
      const claimed = await insert(
        aClaim({ claimExpiresAt: new Date(0), history }),
      );
      const event = box().Model.fromDocument(claimed);
      event.markAsFailed(new Error("boom"));

      await expect(box().updateDeadEvents()).rejects.toThrow();
      await expect(box().update(event, CLAIM)).rejects.toThrow();
      await expect(box().expire()).rejects.toThrow();
      expect(await stored(dead)).toEqual(dead);
      expect(await stored(claimed)).toEqual(claimed);
    },
  );

  it("keeps the order of a whole life: failure, death, edit, redrive, failure, completion", async () => {
    const row = await insert(aClaim({ completionAttempts: MAX_RETRIES - 1 }));
    const handle = async (mark) => {
      await collection().updateOne(
        { _id: row._id },
        { $set: { status: "PROCESSING", claimedBy: CLAIM } },
      );
      const event = box().Model.fromDocument(await stored(row));
      mark(event);
      await box().update(event, CLAIM);
    };

    await handle((event) => event.markAsFailed(new Error("first")));
    await box().updateDeadEvents();
    await box().editPayloadById(idOf(row), {
      revision: 0,
      event: { id: "evt-1", data: {} },
      by: "Ada",
      note: "fixed",
    });
    await box().redriveById(idOf(row), { by: "Ada" });
    await handle((event) => event.markAsFailed(new Error("second")));
    await handle((event) => event.markAsComplete());

    const after = await stored(row);

    expect(after.history.map(({ kind }) => kind)).toEqual([
      "attempt",
      "dead-lettered",
      "payload-edited",
      "redriven",
      "attempt",
    ]);
    expect(after).toMatchObject({ status: "COMPLETED", completionAttempts: 1 });
  });

  it("inserts a row with no history", async () => {
    const { Model } = box();
    await box().insertMany([
      new Model({
        ...SPECIFIC[name],
        event: { id: "evt-1" },
        segregationRef: "SEG-1",
        eventType: "CaseStatusUpdated",
        refs: [],
      }),
    ]);

    const row = await collection().findOne({});

    expect(row).not.toHaveProperty("history");
    expect(row).toMatchObject({ lastError: null, errorKey: null });
  });
});

describe("an ordered outbox claim on Mongo", () => {
  it("picks the head without its payload or its history", async () => {
    const row = {
      _id: new ObjectId(),
      ...SPECIFIC.outbox,
      event: { id: "evt-1" },
      segregationRef: "SEG-1",
      publicationDate: new Date(),
      deliverySequence: 1,
      status: "PUBLISHED",
      completionAttempts: 0,
      claimedBy: null,
      history: [anAttempt(1)],
    };
    await db.collection("outbox").insertOne(row);
    const heads = [];
    const record = ({ reply }) =>
      heads.push(...(reply.cursor?.firstBatch ?? []));
    mongoClient.on("commandSucceeded", record);

    const [claimed] = await boxes.outbox.claimEvents(CLAIM, "SEG-1");
    mongoClient.off("commandSucceeded", record);

    expect(claimed._id).toEqual(row._id);
    expect(heads).toEqual([
      {
        _id: row._id,
        status: "PUBLISHED",
        completionAttempts: 0,
        claimedBy: null,
      },
    ]);
  });
});

describe("a permanent inbox failure on Mongo", () => {
  it("appends its attempt and its death in one write", async () => {
    const { Model, update } = boxes.inbox;
    const _id = new ObjectId();
    const row = {
      _id,
      ...SPECIFIC.inbox,
      event: { id: "evt-1" },
      segregationRef: "SEG-1",
      status: "PROCESSING",
      completionAttempts: 0,
      claimedBy: CLAIM,
    };
    await db.collection("inbox").insertOne(row);
    const event = Model.fromDocument(row);
    event.markAsFailed(markPermanentFailure(new Error("bad definition")));

    await update(event, CLAIM);

    const after = await db.collection("inbox").findOne({ _id });

    expect(after).toMatchObject({
      status: "DEAD_LETTER",
      completionAttempts: 1,
      history: [
        { kind: "attempt", message: "bad definition" },
        { kind: "dead-lettered" },
      ],
    });
    expect(after.history[0].at).toBe(after.history[1].at);
  });
});
