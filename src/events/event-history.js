import { NO_ERROR_KEY, toErrorKey } from "../common/buckets/error-key.js";

// What happened to an inbox or outbox event, oldest first, on the event's own
// document. Each entry is written in the same update as the status change it
// records, and nothing sorts or rewrites them.
export const DEAD_LETTER = "DEAD_LETTER";

const COMPLETED = "COMPLETED";
const FAILED = "FAILED";

export const TERMINAL_STATUSES = [DEAD_LETTER, COMPLETED, "PURGED"];

const ATTEMPT = "attempt";
const DEAD_LETTERED = "dead-lettered";
const REDRIVEN = "redriven";
const PURGED = "purged";
const PAYLOAD_EDITED = "payload-edited";

const MAX_MESSAGE_LENGTH = 1024;
const MAX_STACK_LENGTH = 4096;

// The first edit keeps the payload it replaced for good, and so do the newest.
const FIRST = 1;
const NEWEST = 5;

const CLAIM_EXPIRED = {
  name: "ClaimExpired",
  message: "claim expired before completion",
  stack: null,
};

const NOTHING_THROWN = { name: "Error", message: "", stack: null };

// Rebuilt from three fields: the error itself is not BSON-safe.
const failureOf = (error) =>
  error
    ? {
        name: String(error.name ?? "Error"),
        message: String(error.message ?? error).slice(0, MAX_MESSAGE_LENGTH),
        stack: String(error.stack ?? "").slice(0, MAX_STACK_LENGTH) || null,
      }
    : NOTHING_THROWN;

// The key always goes with its error, so Top errors never disagrees with it.
const errorState = ({ name, message }) => {
  const lastError = { name, message };

  return { lastError, errorKey: toErrorKey(lastError) };
};

const attemptEntry = (failure, at) => ({ kind: ATTEMPT, at, ...failure });

const deadLetteredEntry = (at) => ({ kind: DEAD_LETTERED, at });

const unclaimed = { claimedBy: null, claimExpiresAt: null };

export const completedSave = ({ at, expireAt }) => ({
  state: { status: COMPLETED, completionDate: at, expireAt, ...unclaimed },
});

export const failedSave = (error, { at, dies }) => {
  const failure = failureOf(error);

  return {
    state: {
      status: dies ? DEAD_LETTER : FAILED,
      ...errorState(failure),
      completionDate: null,
      expireAt: null,
      ...unclaimed,
    },
    inc: { completionAttempts: 1 },
    entries: [
      attemptEntry(failure, at),
      ...(dies ? [deadLetteredEntry(at)] : []),
    ],
  };
};

export const saveUpdate = ({ state, inc, entries }) => ({
  $set: state,
  ...(inc && { $inc: inc }),
  ...(entries && { $push: { history: { $each: entries } } }),
});

export const claimExpiredUpdate = (status, at) => ({
  $set: {
    status,
    ...errorState(CLAIM_EXPIRED),
    completionDate: null,
    ...unclaimed,
  },
  $push: { history: attemptEntry(CLAIM_EXPIRED, at) },
  $inc: { completionAttempts: 1 },
});

// No default, so a history that is neither an array nor absent fails the write.
const storedHistory = {
  $switch: {
    branches: [
      { case: { $isArray: "$history" }, then: "$history" },
      { case: { $eq: [{ $type: "$history" }, "missing"] }, then: [] },
    ],
  },
};

const appended = (entry) => ({
  $concatArrays: [storedHistory, [entry]],
});

// For an update pipeline. `$literal`, so a `$` string in a request value is
// stored as written rather than read as a field path.
export const append = (entry) => appended({ $literal: entry });

export const deadLetterUpdate = (at) => [
  {
    $set: {
      status: DEAD_LETTER,
      errorKey: { $ifNull: ["$errorKey", NO_ERROR_KEY] },
      ...unclaimed,
      history: append(deadLetteredEntry(at)),
    },
  },
];

export const redrivenEntry = ({ at, by }) => ({ kind: REDRIVEN, at, by });

export const purgedEntry = ({ at, by, reasonCode, note }) => ({
  kind: PURGED,
  at,
  by,
  reasonCode,
  note,
});

export const editedEntry = ({ at, by, note }) => ({
  kind: PAYLOAD_EDITED,
  at,
  by,
  note,
});

const positionsOf = (entries) => ({
  $range: [0, { $size: entries }],
});

const editPositions = {
  $filter: {
    input: positionsOf("$$entries"),
    cond: {
      $eq: [{ $arrayElemAt: ["$$entries.kind", "$$this"] }, PAYLOAD_EDITED],
    },
  },
};

const keptPositions = {
  $setUnion: [{ $slice: ["$$edits", FIRST] }, { $slice: ["$$edits", -NEWEST] }],
};

const withAgedBefores = {
  $map: {
    input: positionsOf("$$entries"),
    in: {
      $let: {
        vars: { entry: { $arrayElemAt: ["$$entries", "$$this"] } },
        in: {
          $cond: [
            { $in: ["$$this", keptPositions] },
            "$$entry",
            { $unsetField: { field: "before", input: "$$entry" } },
          ],
        },
      },
    },
  },
};

// The payload being replaced is the row's own, read in the same write.
export const appendEdit = (entry) => ({
  $let: {
    vars: {
      entries: appended({
        $mergeObjects: [{ $literal: entry }, { before: "$event" }],
      }),
    },
    in: {
      $let: { vars: { edits: editPositions }, in: withAgedBefores },
    },
  },
});

// Absent until something happens to the event.
export const historyOf = ({ history = [] }) => {
  if (!Array.isArray(history)) {
    throw new TypeError("Event history is not an array");
  }

  return history;
};
