// What the version before `history` writes of an event's life, as it sends it:
// a rolling deploy or a rollback runs it beside this one.
const REDRIVABLE = { $in: ["DEAD_LETTER", "PURGED"] };
const NOT_TERMINAL = { $nin: ["DEAD_LETTER", "COMPLETED", "PURGED"] };
const UNCLAIMED = { claimedBy: null, claimedAt: null, claimExpiresAt: null };

// A save writes everything its model held.
const held = (doc) => ({
  attemptHistory: doc.attemptHistory ?? [],
  lastError: doc.lastError ?? null,
  lastRedrive: doc.lastRedrive ?? null,
  lastResubmissionDate: doc.lastResubmissionDate ?? null,
  completionDate: doc.completionDate ?? null,
  completionAttempts: doc.completionAttempts,
  retryable: true,
  event: doc.event,
});

export const mainRow = (doc) => ({ ...doc, ...held(doc), claimedAt: null });

const save = (doc, claimedBy, changes) => [
  { _id: doc._id, claimedBy },
  { $set: { ...held(doc), ...UNCLAIMED, ...changes } },
];

export const mainCompletion = (doc, claimedBy, at) =>
  save(doc, claimedBy, { status: "COMPLETED", completionDate: at });

export const mainFailure = (doc, claimedBy, { at, error, dies }) => {
  const { attemptHistory, completionAttempts, lastError } = held(doc);
  const record = error && {
    at,
    name: error.name,
    message: error.message,
    stack: error.stack,
  };

  return save(doc, claimedBy, {
    status: dies ? "DEAD_LETTER" : "FAILED",
    lastResubmissionDate: at,
    lastError: record ?? lastError,
    attemptHistory: [...attemptHistory, ...(record ? [record] : [])].slice(-10),
    completionAttempts: completionAttempts + 1,
    retryable: !dies,
  });
};

const CLAIM_EXPIRED = {
  name: "ClaimExpired",
  message: "claim expired before completion",
};

export const mainClaimExpiry = (_id, at) => [
  { _id, status: NOT_TERMINAL },
  {
    $set: {
      status: "FAILED",
      lastError: { ...CLAIM_EXPIRED, at },
      ...UNCLAIMED,
    },
    $push: {
      attemptHistory: {
        $each: [{ at, ...CLAIM_EXPIRED, stack: null }],
        $slice: -10,
      },
    },
    $inc: { completionAttempts: 1 },
  },
];

export const mainDeath = (_id) => [
  { _id, status: NOT_TERMINAL },
  { $set: { status: "DEAD_LETTER", ...UNCLAIMED } },
];

export const mainRedrive = (_id, at) => [
  { _id, status: REDRIVABLE },
  {
    $set: {
      status: "RESUBMITTED",
      retryable: true,
      completionAttempts: 0,
      attemptHistory: [],
      lastRedrive: { at, by: null },
      expireAt: null,
      ...UNCLAIMED,
    },
    $inc: { payloadRevision: 1 },
  },
];

export const mainPurge = (_id, at, reason) => [
  { _id, status: "DEAD_LETTER" },
  {
    $set: { status: "PURGED", lastPurge: { at, by: null, ...reason } },
    $inc: { payloadRevision: 1 },
  },
];

// The first edit alone keeps the payload it replaced, read in its transaction.
export const mainEdit = (stored, at, event) => [
  { _id: stored._id, status: REDRIVABLE },
  {
    $set: {
      event,
      payloadRevision: (stored.payloadRevision ?? 0) + 1,
      lastEdit: { at, by: null, note: "note" },
      ...(!stored.lastEdit && { originalPayload: stored.event }),
    },
  },
];
