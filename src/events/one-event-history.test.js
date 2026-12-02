import { isDeepStrictEqual } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { logger } from "../common/logger.js";
import { convert, convertBoxes } from "./one-event-history.js";

vi.mock("../common/logger.js", () => ({ logger: { error: vi.fn() } }));

const at = (seconds) =>
  new Date(Date.UTC(2026, 9, 1) + seconds * 1000).toISOString();

const PAYLOAD = { data: { version: "first" } };
const BY = { by: "operator" };
const PURGE = { ...BY, reasonCode: "OTHER", note: null };
const EDIT = { ...BY, note: "note" };

const failure = (seconds) => ({
  at: at(seconds),
  name: "Error",
  message: `failed at ${seconds}`,
  stack: null,
});
const failed = (...times) => ({
  completionAttempts: times.length,
  attemptHistory: times.map(failure),
  lastError: failure(times.at(-1)),
});
const wiped = { attemptHistory: [], lastError: failure(1) };
const redriven = (seconds) => ({ lastRedrive: { at: at(seconds), ...BY } });
const purged = (seconds) => ({ lastPurge: { at: at(seconds), ...PURGE } });
const edited = (seconds, payloadRevision) => ({
  lastEdit: { at: at(seconds), ...EDIT },
  originalPayload: PAYLOAD,
  payloadRevision,
});

const tried = (seconds) => ({ kind: "attempt", ...failure(seconds) });
const died = (seconds) => ({
  kind: "dead-lettered",
  at: seconds === null ? null : at(seconds),
});
const redrive = (seconds) => ({ kind: "redriven", at: at(seconds), ...BY });
const purge = (seconds) => ({ kind: "purged", at: at(seconds), ...PURGE });
const edit = (seconds, kept) => ({
  kind: "payload-edited",
  at: at(seconds),
  ...EDIT,
  ...kept,
});
const before = { before: PAYLOAD };
const received = { received: PAYLOAD };

const FAILED = { status: "FAILED" };
const DEAD = { status: "DEAD_LETTER" };
const GONE = { status: "PURGED" };
const DONE = { status: "COMPLETED" };
const AGAIN = { status: "RESUBMITTED", completionAttempts: 0 };

// [name, row, history]
const ROWS = [
  ["nothing recorded", { ...DONE, attemptHistory: [], lastError: null }, []],
  ["attempts", { ...FAILED, ...failed(1, 2) }, [tried(1), tried(2)]],
  [
    "attempts, dead",
    { ...DEAD, ...failed(1, 2) },
    [tried(1), tried(2), died(2)],
  ],
  ["dead, nothing recorded", { ...DEAD, attemptHistory: [] }, [died(null)]],
  [
    "dead by a failure with no error",
    { ...DEAD, lastResubmissionDate: at(7) },
    [died(7)],
  ],
  [
    "dead with no status, its error not an attempt",
    {
      ...DEAD,
      completionAttempts: 0,
      lastError: { ...failure(5), name: "MissingStatus" },
    },
    [died(5)],
  ],
  [
    "inserted dead by hand",
    {
      ...DEAD,
      completionAttempts: 5,
      attemptHistory: [],
      lastError: failure(5),
    },
    [tried(5), died(5)],
  ],
  [
    "a live row's error with no attempt",
    {
      ...FAILED,
      completionAttempts: 1,
      attemptHistory: [],
      lastError: failure(5),
    },
    [],
  ],
  [
    "redriven, delivered",
    { ...DONE, ...wiped, ...redriven(50) },
    [tried(1), died(1), redrive(50)],
  ],
  [
    "redriven, dead again",
    { ...DEAD, ...failed(60, 61), ...redriven(50) },
    [died(null), redrive(50), tried(60), tried(61), died(61)],
  ],
  [
    "an attempt stamped before its redrive",
    { ...FAILED, ...failed(49.95), ...redriven(50) },
    [died(null), redrive(50), tried(49.95)],
  ],
  [
    "purged",
    { ...GONE, ...failed(1), ...purged(40) },
    [tried(1), died(1), purge(40)],
  ],
  [
    "purged, redriven, dead again",
    { ...DEAD, ...failed(60), ...purged(40), ...redriven(50) },
    [died(null), purge(40), redrive(50), tried(60), died(60)],
  ],
  [
    "a purge stamped before its redrive",
    { ...GONE, ...failed(50.11), ...purged(50.05), ...redriven(50.1) },
    [died(null), redrive(50.1), tried(50.11), died(50.11), purge(50.05)],
  ],
  [
    "purged and redriven by an old version, then purged in this one",
    {
      ...GONE,
      ...failed(60),
      ...purged(40),
      ...redriven(50),
      history: [died(60), purge(90)],
    },
    [died(null), purge(40), redrive(50), tried(60), died(60), purge(90)],
  ],
  [
    "redriven in September, which kept its attempts, delivered",
    { ...DONE, ...failed(1, 2), ...redriven(50) },
    [tried(1), tried(2), died(2), redrive(50)],
  ],
  [
    "redriven in September, dead again and edited",
    { ...DEAD, ...failed(1, 60), ...redriven(50), ...edited(90, 2) },
    [tried(1), died(1), redrive(50), tried(60), died(60), edit(90, received)],
  ],
  [
    "redriven in September, an attempt stamped just before it",
    { ...FAILED, ...failed(49.7, 49.8), ...redriven(50) },
    [tried(49.7), died(49.7), redrive(50), tried(49.8)],
  ],
  [
    "redriven in September, two attempts kept from one millisecond",
    {
      ...DONE,
      ...failed(1),
      attemptHistory: [
        { ...failure(1), message: "first" },
        { ...failure(1), message: "second" },
      ],
      ...redriven(50),
    },
    [
      { ...tried(1), message: "first" },
      { ...tried(1), message: "second" },
      died(1),
      redrive(50),
    ],
  ],
  [
    "edited once",
    { ...DEAD, ...failed(1), ...edited(50, 1) },
    [tried(1), died(1), edit(50, before)],
  ],
  [
    "edited once, then purged",
    { ...GONE, ...failed(1), ...edited(50, 2), ...purged(60) },
    [tried(1), died(1), edit(50, before), purge(60)],
  ],
  [
    "saved and redriven, delivered at once, the edit stamped second",
    { ...DONE, ...wiped, ...edited(50.05, 2), ...redriven(50) },
    [tried(1), died(1), edit(50.05, received), redrive(50)],
  ],
  [
    "saved and redriven, the edit stamped second",
    { ...DEAD, ...failed(51), ...edited(50.05, 2), ...redriven(50) },
    [died(null), edit(50.05, received), redrive(50), tried(51), died(51)],
  ],
  [
    "redriven, dead again, edited",
    { ...DEAD, ...failed(60), ...redriven(50), ...edited(90, 2) },
    [died(null), redrive(50), tried(60), died(60), edit(90, received)],
  ],
  [
    "attempts of both versions, the old ones first",
    { ...FAILED, ...failed(1, 3), history: [tried(2)] },
    [tried(1), tried(3), tried(2)],
  ],
  [
    "an old life after a converted one, shown first",
    {
      ...FAILED,
      ...failed(60),
      ...redriven(50),
      history: [died(1), redrive(5), tried(7), tried(6)],
    },
    [
      died(null),
      redrive(50),
      tried(60),
      died(1),
      redrive(5),
      tried(7),
      tried(6),
    ],
  ],
  [
    "attempts of this version, an old death",
    { ...DEAD, attemptHistory: [], history: [tried(1)] },
    [tried(1), died(1)],
  ],
  [
    "an old purge, then redriven by this version",
    { ...AGAIN, ...failed(1), ...purged(40), history: [redrive(90)] },
    [tried(1), died(1), purge(40), redrive(90)],
  ],
  [
    "one old edit, then this version's",
    {
      ...DEAD,
      ...failed(1),
      ...edited(50, 2),
      history: [edit(90, { before: {} })],
    },
    [tried(1), died(1), edit(50, before), edit(90, { before: {} })],
  ],
];

// [name, row, reason]
const MALFORMED = [
  ["a null history", { ...FAILED, history: null }, "not a list"],
  ["an empty history", { ...FAILED, history: [] }, "not a list"],
  ["an unknown entry", { ...FAILED, history: [{ kind: "paused" }] }, "stored"],
  ["attempts not in a list", { ...FAILED, attemptHistory: {} }, "map"],
  ["a null attempt", { ...FAILED, attemptHistory: [null] }, "unknown fields"],
  [
    "an unknown field",
    { ...DEAD, ...failed(1), lastPurge: { at: at(2), ...PURGE, more: 1 } },
    "unknown fields",
  ],
  [
    "a missing field",
    { ...DEAD, ...failed(1), lastPurge: { at: at(2), ...BY } },
    "a malformed legacy record",
  ],
  [
    "a time that is not one",
    { ...FAILED, attemptHistory: [{ ...failure(1), at: "soon" }] },
    "a malformed legacy record",
  ],
  [
    "a payload with no edit",
    { ...DEAD, ...failed(1), originalPayload: PAYLOAD },
    "no edit",
  ],
];

describe("convert", () => {
  it.each(ROWS)("orders %s", (_name, row, history) => {
    const given = structuredClone(row);

    expect(convert(row)).toStrictEqual(history);
    expect(row).toStrictEqual(given);
  });

  it.each(ROWS.filter(([, , history]) => history.length))(
    "leaves a converted row as it is: %s",
    (_name, { status }, history) => {
      expect(convert({ status, history })).toStrictEqual(history);
    },
  );

  it.each(MALFORMED)("refuses %s", (_name, row, reason) => {
    expect(() => convert(row)).toThrow(reason);
  });
});

const LEGACY_FIELDS = [
  "lastRedrive",
  "lastPurge",
  "lastEdit",
  "lastResubmissionDate",
  "attemptHistory",
  "originalPayload",
  "retryable",
  "claimedAt",
  "lastError.at",
  "lastError.stack",
];

const isAsRead = (row, filter) =>
  Object.entries(filter).every(
    ([field, { $eq }]) =>
      $eq === undefined || isDeepStrictEqual(row[field], $eq),
  );

// A box as the walk sees it: a row leaves once a write that still holds of it
// is sent. `changes` happens to the rows before each write.
const aBox = (collectionName, rows = [], changes = () => {}) => {
  const left = new Map(rows.map((row) => [row._id, row]));
  const writes = [];

  return {
    collectionName,
    writes,
    updateMany: vi.fn(async () => ({})),
    aggregate: vi.fn(() => structuredClone([...left.values()])),
    countDocuments: vi.fn(async () => left.size),
    bulkWrite: vi.fn(async (updates) => {
      await changes(left);
      writes.push(updates.map(({ updateOne }) => updateOne));
      writes
        .at(-1)
        .filter(({ filter: { _id, history, originalPayload, ...read } }) =>
          isAsRead(left.get(_id), read),
        )
        .forEach(({ filter }) => left.delete(filter._id));
    }),
  };
};

const run = (inbox, outbox = aBox("outbox")) =>
  convertBoxes({
    collection: vi.fn(
      (name, { readPreference }) =>
        readPreference === "primary" && { inbox, outbox }[name],
    ),
  });

const aDeadRow = (_id, fields) => ({ _id, ...DEAD, ...failed(1), ...fields });

const deadRows = (count) =>
  Array.from({ length: count }, (_, i) => aDeadRow(`dead-${i}`));

describe("convertBoxes", () => {
  it("does nothing more where there is nothing to convert", async () => {
    const inbox = aBox("inbox");

    await run(inbox);

    expect(inbox.writes).toEqual([]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("takes the fields off live rows with nothing to keep, in one update", async () => {
    const inbox = aBox("inbox");
    const outbox = aBox("outbox");

    await run(inbox, outbox);

    [inbox, outbox].forEach(({ updateMany }) => {
      expect(updateMany).toHaveBeenCalledTimes(1);
      const [filter, { $unset }] = updateMany.mock.calls[0];
      expect(filter).toMatchObject({
        status: { $nin: ["DEAD_LETTER", "PURGED"] },
        history: { $exists: false },
      });
      expect(Object.keys($unset).sort()).toEqual(LEGACY_FIELDS.toSorted());
    });
  });

  it("rewrites the rest of both boxes in batches", async () => {
    const inbox = aBox("inbox", deadRows(450));
    const outbox = aBox("outbox", deadRows(1));

    await run(inbox, outbox);

    expect(inbox.writes.map(({ length }) => length)).toEqual([200, 200, 50]);
    expect(outbox.writes.map(({ length }) => length)).toEqual([1]);
    expect(inbox.bulkWrite).toHaveBeenCalledWith(expect.any(Array), {
      ordered: false,
    });
  });

  it("writes new entries as literals, and stored entries and payloads from the row", async () => {
    const inbox = aBox("inbox", [
      aDeadRow("edited", {
        ...edited(50, 2),
        originalPayload: true,
        history: [edit(90)],
      }),
    ]);

    await run(inbox);

    const [[{ update }]] = inbox.writes;
    expect(update).toEqual([
      {
        $set: {
          history: [
            { $mergeObjects: [{ $literal: tried(1) }, {}] },
            { $mergeObjects: [{ $literal: died(1) }, {}] },
            {
              $mergeObjects: [
                { $literal: edit(50, { before: true }) },
                { before: "$originalPayload" },
              ],
            },
            { $arrayElemAt: ["$history", 0] },
          ],
          completionDate: null,
        },
      },
      { $unset: expect.arrayContaining(LEGACY_FIELDS) },
    ]);
  });

  it("keeps a delivered row's date, and gives a row nothing happened to no history", async () => {
    const inbox = aBox("inbox", [
      { _id: "delivered", ...DONE, lastResubmissionDate: at(1) },
    ]);

    await run(inbox);

    expect(inbox.writes[0][0].update[0]).toEqual({ $set: {} });
  });

  it("writes a row only as it was read", async () => {
    const inbox = aBox("inbox", [
      aDeadRow("edited", {
        ...edited(50, 1),
        originalPayload: true,
        history: [died(2)],
      }),
      aDeadRow("plain"),
    ]);

    await run(inbox);

    const [[kept, plain]] = inbox.writes;
    expect(kept.filter).toMatchObject({
      _id: "edited",
      status: { $eq: "DEAD_LETTER" },
      payloadRevision: { $eq: 1 },
      attemptHistory: { $eq: [failure(1)] },
      lastRedrive: { $exists: false },
      originalPayload: { $ne: null },
      history: { $size: 1 },
    });
    expect(plain.filter).toMatchObject({
      payloadRevision: { $exists: false },
      originalPayload: null,
      history: { $exists: false },
    });
  });

  it("reads a row again that changed before it was written", async () => {
    let changed = false;
    const inbox = aBox("inbox", deadRows(2), (left) => {
      if (!changed) {
        changed = true;
        left.set(
          "dead-1",
          aDeadRow("dead-1", { ...AGAIN, history: [redrive(90)] }),
        );
      }
    });

    await run(inbox);

    const [first, second] = inbox.writes;
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(1);
    expect(second[0].filter).toMatchObject({
      _id: "dead-1",
      status: { $eq: "RESUBMITTED" },
    });
    expect(second[0].update[0].$set.history.at(-1)).toEqual({
      $arrayElemAt: ["$history", 0],
    });
  });

  it("stops after four reads of a row that never holds still", async () => {
    let completionAttempts = 1;
    const inbox = aBox("inbox", deadRows(1), (left) => {
      completionAttempts += 1;
      left.set("dead-0", aDeadRow("dead-0", { completionAttempts }));
    });

    await expect(run(inbox)).rejects.toThrow("Events left to convert: 1");
    expect(inbox.writes).toHaveLength(4);
  });

  it("logs a malformed row and converts the rest of both boxes before it stops", async () => {
    const inbox = aBox("inbox", [
      aDeadRow("bad", { lastPurge: { at: "soon", ...PURGE } }),
      ...deadRows(2),
    ]);
    const outbox = aBox("outbox", deadRows(1));

    await expect(run(inbox, outbox)).rejects.toThrow(
      "Events left to convert: 1",
    );

    expect(logger.error.mock.calls).toEqual([
      ["Cannot convert inbox event bad: a malformed legacy record"],
    ]);
    expect(inbox.writes.flat().map(({ filter }) => filter._id)).toEqual([
      "dead-0",
      "dead-1",
    ]);
    expect(inbox.aggregate).toHaveBeenCalledTimes(1);
    expect(outbox.writes.flat()).toHaveLength(1);
  });

  it("says nothing of a row when a write fails", async () => {
    const inbox = aBox("inbox", deadRows(1), () => {
      throw Object.assign(new Error("bad row { message: 'failed at 1' }"), {
        name: "MongoBulkWriteError",
        code: 17419,
        writeErrors: [{ op: aDeadRow("dead-0") }],
      });
    });

    const error = await run(inbox).catch((thrown) => thrown);

    expect(error.message).toBe(
      "Writing inbox history failed: MongoBulkWriteError 17419",
    );
    expect(error.cause).toBeUndefined();
    expect(error).not.toHaveProperty("writeErrors");
  });
});
