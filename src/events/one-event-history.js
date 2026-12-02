import { logger } from "../common/logger.js";

// Moves the records kept before `history` existed into it, once, before what it
// holds. What the writers do orders most of them; times order the rest.
const DEAD_LETTERED = "dead-lettered";
const PAYLOAD_EDITED = "payload-edited";
const FIELDS = {
  attempt: ["name", "message", "stack"],
  [DEAD_LETTERED]: [],
  [PAYLOAD_EDITED]: ["by", "note"],
  purged: ["by", "reasonCode", "note"],
  redriven: ["by"],
};
const KINDS = Object.keys(FIELDS);
const ACTIONS = new Set([PAYLOAD_EDITED, "purged", "redriven"]);
const DEAD = ["DEAD_LETTER", "PURGED"];

const has = (value) => value !== null && value !== undefined;
const isPlain = (value) => value?.constructor === Object;
const isIso = (at) =>
  typeof at === "string" &&
  !Number.isNaN(Date.parse(at)) &&
  new Date(at).toISOString() === at;
const isEntry = (entry) =>
  isPlain(entry) &&
  KINDS.includes(entry.kind) &&
  FIELDS[entry.kind].every((field) => entry[field] !== undefined) &&
  (isIso(entry.at) || (entry.kind === DEAD_LETTERED && entry.at === null));
const isAttempt = (entry) => entry?.kind === "attempt";
const isRedrive = (entry) => entry?.kind === "redriven";
const isAction = (entry) => ACTIONS.has(entry?.kind);
const isDead = ({ status }) => DEAD.includes(status);

const requireThat = (condition, reason) => {
  if (!condition) {
    throw new Error(reason);
  }
};

const read = (kind, record) => {
  const fields = ["at", ...FIELDS[kind]];

  requireThat(
    isPlain(record) &&
      Object.keys(record).every((field) => fields.includes(field)),
    `unknown fields in a ${kind} record`,
  );

  return {
    kind,
    ...Object.fromEntries(fields.map((field) => [field, record[field]])),
  };
};

// Main leaves an error with no attempt where a redrive wiped the attempts, and
// where a dead row was inserted by hand.
const lastErrorIsAttempt = (row) =>
  !row.attemptHistory?.length &&
  has(row.lastError?.at) &&
  row.lastError.name !== "MissingStatus" &&
  (has(row.lastRedrive) || (isDead(row) && row.completionAttempts > 0));

const inOrder = (entries) =>
  entries.sort(
    (a, b) =>
      Date.parse(a.at) - Date.parse(b.at) ||
      KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind),
  );

// Two clocks, each at most 100 ms out.
const CLOCKS_MS = 200;

// A redrive wipes the attempts, so those left follow it, with no action between
// them: Save and redrive edits just before its redrive, and a purged row's purge
// is after it.
const orderLegacy = (row, { attempts, wiped, actions, redrive }) => {
  const isEarly = ({ kind, at }) => {
    const slack =
      kind === "purged" && row.status === "PURGED" ? -CLOCKS_MS : CLOCKS_MS;

    return redrive.some((by) => Date.parse(at) <= Date.parse(by.at) + slack);
  };

  return [
    ...inOrder([...wiped, ...actions.filter(isEarly)]),
    ...redrive,
    ...attempts,
    ...inOrder(actions.filter((action) => !isEarly(action))),
  ];
};

const needsDeath = (previous) =>
  !previous || isAttempt(previous) || isRedrive(previous);

// The deaths main did not record, at the attempt before, or where nothing was,
// at what the row remembers.
const withDeaths = (row, entries) => {
  const known = row.attemptHistory?.length
    ? null
    : (row.lastResubmissionDate ?? row.lastError?.at ?? null);
  const last = entries.at(-1);
  const death = (previous, next) => {
    const isKnown = !previous && (!next || known <= next.at);
    const at = isKnown ? known : null;

    return {
      kind: DEAD_LETTERED,
      at: isAttempt(previous) ? previous.at : at,
    };
  };
  const history = entries.flatMap((entry, i) =>
    isAction(entry) && needsDeath(entries[i - 1])
      ? [death(entries[i - 1], entry), entry]
      : [entry],
  );

  return isDead(row) && needsDeath(last) ? [...history, death(last)] : history;
};

// Always kept: as the edit's `before` only where the revision proves it the one
// edit.
const keepPayload = (row, stored, [edit], others) => {
  if (has(row.originalPayload)) {
    const revision = row.payloadRevision - stored.filter(isAction).length;
    const since = others.filter(({ at }) => at >= edit?.at).length;

    requireThat(edit, "an original payload with no edit");
    edit[revision === 1 + since ? "before" : "received"] = row.originalPayload;
  }
};

export const convert = (row) => {
  const { history: stored = [] } = row;
  const readOne = (kind, record) => (has(record) ? [read(kind, record)] : []);

  requireThat(
    row.history === undefined || (Array.isArray(stored) && stored.length > 0),
    "a history that is not a list of entries",
  );
  requireThat(stored.every(isEntry), "a malformed stored entry");

  const edit = readOne(PAYLOAD_EDITED, row.lastEdit);
  const purge = readOne("purged", row.lastPurge);
  const redrive = readOne("redriven", row.lastRedrive);
  const attempts = (row.attemptHistory ?? []).map((record) =>
    read("attempt", record),
  );
  // For a few days in September a redrive kept the attempts.
  const isKept = ({ at }) =>
    Date.parse(redrive[0]?.at) - Date.parse(at) > CLOCKS_MS;
  const legacy = {
    attempts: attempts.filter((attempt) => !isKept(attempt)),
    wiped: lastErrorIsAttempt(row)
      ? [read("attempt", { stack: null, ...row.lastError })]
      : attempts.filter(isKept),
    actions: [...edit, ...purge],
    redrive,
  };

  keepPayload(row, stored, edit, [...purge, ...redrive]);

  const history = withDeaths(row, [...orderLegacy(row, legacy), ...stored]);

  requireThat(history.every(isEntry), "a malformed legacy record");

  return history;
};

const BOXES = ["inbox", "outbox"];
const RECORDS = [
  "lastRedrive",
  "lastPurge",
  "lastEdit",
  "lastResubmissionDate",
];
const LEGACY_FIELDS = [
  ...RECORDS,
  "attemptHistory",
  "originalPayload",
  "retryable",
  "claimedAt",
  "lastError.at",
  "lastError.stack",
];
const READ_FIELDS = [
  ...RECORDS,
  "status",
  "completionAttempts",
  "payloadRevision",
  "attemptHistory",
  "lastError",
];

const isNull = (path) => ({ $eq: [{ $ifNull: [path, null] }, null] });
const storedKinds = { $cond: [{ $isArray: "$history" }, "$history.kind", []] };
// A dead row has had its death recorded where its history ends in anything but
// an attempt or a redrive.
const lacksDeath = {
  $in: [
    { $ifNull: [{ $arrayElemAt: [storedKinds, -1] }, null] },
    [null, "attempt", "redriven"],
  ],
};

export const NEEDS = {
  $or: [
    ...LEGACY_FIELDS.map((field) => ({ [field]: { $exists: true } })),
    { status: { $ne: "COMPLETED" }, completionDate: { $ne: null } },
    { status: { $in: DEAD }, $expr: lacksDeath },
  ],
};

// Nothing to keep: the fields only go.
const FAST = {
  $and: [NEEDS, { $or: [{ status: "COMPLETED" }, { completionDate: null }] }],
  status: { $nin: DEAD },
  history: { $exists: false },
  $expr: {
    $and: [
      ...[...RECORDS, "lastError", "originalPayload"].map((field) =>
        isNull(`$${field}`),
      ),
      { $eq: [{ $ifNull: ["$attemptHistory", []] }, []] },
    ],
  },
};

const BATCH_SIZE = 200;

// Payloads stay in the database: all that is read of one is whether it is there.
const readRows = (collection) =>
  collection.aggregate(
    [
      { $match: { $and: [NEEDS, { $nor: [FAST] }] } },
      {
        $set: {
          originalPayload: {
            $cond: [isNull("$originalPayload"), "$$REMOVE", true],
          },
        },
      },
      { $unset: ["event", "history.before", "history.received"] },
    ],
    { batchSize: BATCH_SIZE },
  );

const asRead = (row) => ({
  _id: row._id,
  ...Object.fromEntries(
    READ_FIELDS.map((field) => [
      field,
      row[field] === undefined ? { $exists: false } : { $eq: row[field] },
    ]),
  ),
  originalPayload: row.originalPayload ? { $ne: null } : null,
  history: row.history ? { $size: row.history.length } : { $exists: false },
});

const asWritten = (entry, stored) => {
  if (stored.includes(entry)) {
    return { $arrayElemAt: ["$history", stored.indexOf(entry)] };
  }

  const kept = ["before", "received"].find((field) => field in entry);

  return {
    $mergeObjects: [
      { $literal: entry },
      kept ? { [kept]: "$originalPayload" } : {},
    ],
  };
};

const updateOf = (row) => {
  const history = convert(row).map((entry) =>
    asWritten(entry, row.history ?? []),
  );

  return {
    updateOne: {
      filter: asRead(row),
      update: [
        {
          $set: {
            ...(history.length && { history }),
            ...(row.status !== "COMPLETED" && { completionDate: null }),
          },
        },
        { $unset: LEGACY_FIELDS },
      ],
    },
  };
};

// Rebuilt without the cause, which can carry a row's content.
const writeRows = async (collection, updates) => {
  try {
    if (updates.length) {
      await collection.bulkWrite(updates, { ordered: false });
    }
  } catch (error) {
    throw new Error(
      `Writing ${collection.collectionName} history failed: ${error.name} ${error.code}`,
    );
  }
};

const updatesOf = (row, malformed) => {
  try {
    return [updateOf(row)];
  } catch (error) {
    malformed.set(String(row._id), error.message);

    return [];
  }
};

// The rows it could not convert, with the reason.
const rewriteRows = async (collection) => {
  const malformed = new Map();
  let updates = [];

  for await (const row of readRows(collection)) {
    updates.push(...updatesOf(row, malformed));

    if (updates.length === BATCH_SIZE) {
      await writeRows(collection, updates);
      updates = [];
    }
  }

  await writeRows(collection, updates);

  return malformed;
};

const PASSES = 4;

// A row changed since it was read is not written, and the next pass reads it
// again. How many are left.
const convertBox = async (collection) => {
  await collection.updateMany(FAST, {
    $unset: Object.fromEntries(LEGACY_FIELDS.map((field) => [field, ""])),
  });

  let malformed = await rewriteRows(collection);
  let left = await collection.countDocuments(NEEDS);

  for (let pass = 1; pass < PASSES && left > malformed.size; pass++) {
    malformed = await rewriteRows(collection);
    left = await collection.countDocuments(NEEDS);
  }

  malformed.forEach((reason, id) =>
    logger.error(
      `Cannot convert ${collection.collectionName} event ${id}: ${reason}`,
    ),
  );

  return left;
};

// On the primary: a secondary may not have the rows as they are. What is
// written stays, and the next run goes on from there.
export const convertBoxes = async (db) => {
  let left = 0;

  for (const box of BOXES) {
    left += await convertBox(db.collection(box, { readPreference: "primary" }));
  }

  if (left) {
    throw new Error(`Events left to convert: ${left}`);
  }
};
