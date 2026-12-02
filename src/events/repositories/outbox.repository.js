import { ObjectId } from "mongodb";
import { config } from "../../common/config.js";
import { logger } from "../../common/logger.js";
import { db } from "../../common/mongo-client.js";
import { editUpdate, revisionFilter } from "../event-edit.js";
import {
  DEAD_LETTER,
  TERMINAL_STATUSES,
  claimExpiredUpdate,
  deadLetterUpdate,
  saveUpdate,
} from "../event-history.js";
import { purgeUpdate } from "../event-purge.js";
import { REDRIVABLE_STATUSES, redriveUpdate } from "../event-redrive.js";
import { Outbox, OutboxStatus } from "../models/outbox.js";

const collection = "outbox";

const MAX_RETRIES = config.outbox.outboxMaxRetries;
const EXPIRES_IN_MS = config.outbox.outboxExpiresMs;
const NUMBER_OF_RECORDS = config.outbox.outboxClaimMaxRecords;
const RETENTION_DAYS = config.events.retentionDays;

// What a handler never reads, and a save never writes back.
const claimProjection = { history: 0, lastError: 0 };

const nowIso = () => new Date().toISOString();

export const deadLetterEvent = async (event) => {
  const results = await db.collection(collection).updateOne(
    {
      _id: event._id,
      status: OutboxStatus.PUBLISHED,
      claimedBy: null,
    },
    deadLetterUpdate(nowIso()),
  );
  return results;
};

// Ordered delivery is opt-in metadata on the outbox row. The event envelope
// is passed through to its destination without interpreting its fields.
const unsentOrderedEvents = {
  deliverySequence: { $exists: true },
  status: {
    $in: [
      OutboxStatus.PUBLISHED,
      OutboxStatus.STAGED,
      OutboxStatus.PROCESSING,
      OutboxStatus.FAILED,
      OutboxStatus.RESUBMITTED,
      OutboxStatus.DEAD_LETTER,
    ],
  },
};
const readyToClaim = {
  status: OutboxStatus.PUBLISHED,
  claimedBy: null,
  completionAttempts: { $lt: MAX_RETRIES },
};
const deliveryOrder = {
  deliverySequence: 1,
  publicationDate: 1,
  _id: 1,
};

const firstUnsentOrderedEvent = (segregationRef) =>
  db.collection(collection).findOne(
    {
      segregationRef,
      ...unsentOrderedEvents,
    },
    {
      sort: deliveryOrder,
      projection: { status: 1, claimedBy: 1, completionAttempts: 1 },
      readPreference: "primary",
    },
  );

const canClaim = (doc) =>
  doc?.status === OutboxStatus.PUBLISHED &&
  !doc.claimedBy &&
  doc.completionAttempts < MAX_RETRIES;

const nextUnordered = (lockIds) =>
  db.collection(collection).findOne(
    {
      ...readyToClaim,
      segregationRef: { $nin: lockIds },
      $or: [
        { deliverySequence: { $exists: false } },
        // Preserve the subscriber's dead-letter handling for malformed rows.
        { segregationRef: { $in: [null, ""] } },
      ],
    },
    {
      sort: { publicationDate: 1 },
      projection: { segregationRef: 1, publicationDate: 1 },
    },
  );

const nextOrderedEvent = (lockIds) =>
  db
    .collection(collection)
    .aggregate(
      [
        {
          $match: {
            ...unsentOrderedEvents,
            segregationRef: { $nin: [...lockIds, null, ""] },
          },
        },
        { $sort: { segregationRef: 1, ...deliveryOrder } },
        {
          $group: {
            _id: "$segregationRef",
            head: {
              $first: {
                _id: "$_id",
                segregationRef: "$segregationRef",
                publicationDate: "$publicationDate",
                status: "$status",
                claimedBy: "$claimedBy",
                completionAttempts: "$completionAttempts",
              },
            },
          },
        },
        { $replaceWith: "$head" },
        { $match: readyToClaim },
        { $sort: { publicationDate: 1, _id: 1 } },
        { $limit: 1 },
      ],
      { readPreference: "primary" },
    )
    .next();

export const findNextMessage = async (lockIds) => {
  const [unordered, ordered] = await Promise.all([
    nextUnordered(lockIds),
    nextOrderedEvent(lockIds),
  ]);

  if (
    ordered &&
    (!unordered || ordered.publicationDate <= unordered.publicationDate)
  ) {
    return ordered;
  }
  return unordered;
};

const claim = (claimedBy, filter) =>
  db.collection(collection).findOneAndUpdate(
    { ...readyToClaim, ...filter },
    {
      $set: {
        status: OutboxStatus.PROCESSING,
        claimedBy,
        claimExpiresAt: new Date(Date.now() + EXPIRES_IN_MS),
      },
    },
    {
      sort: { publicationDate: 1, _id: 1 },
      returnDocument: "after",
      projection: claimProjection,
    },
  );

export const claimEvents = async (claimedBy, segregationRef) => {
  const first =
    segregationRef && (await firstUnsentOrderedEvent(segregationRef));
  if (canClaim(first)) {
    const doc = await claim(claimedBy, { _id: first._id });
    return doc ? [Outbox.fromDocument(doc)] : [];
  }
  return claimUnorderedEvents(claimedBy, segregationRef);
};

const claimUnorderedEvents = async (claimedBy, segregationRef) => {
  const docs = [];

  logger.info(
    `Outbox repository claim events with segregationRef: ${segregationRef}`,
  );

  const filter = { segregationRef, deliverySequence: { $exists: false } };
  for (let i = 0; i < NUMBER_OF_RECORDS; i++) {
    const doc = await claim(claimedBy, filter); // NOSONAR: Keep atomic claims in delivery order.
    if (!doc) {
      break;
    }
    docs.push(doc);
  }

  logger.info(
    `Outbox repository claim events (segregationRef ${segregationRef}) end with number of docs ${docs.length}`,
  );
  return docs.map((doc) => Outbox.fromDocument(doc));
};

export const update = async (event, claimedBy) => {
  return db
    .collection(collection)
    .updateOne({ _id: event._id, claimedBy }, saveUpdate(event.save));
};

export const insertMany = async (events, session) => {
  return db.collection(collection).insertMany(
    events.map((event) => event.toDocument()),
    { session },
  );
};

export const updateExpiredEvents = async () => {
  const results = await db.collection(collection).updateMany(
    {
      claimExpiresAt: { $lt: new Date() },
      // Terminal too: a stale claim must not put a purged row back in the cycle.
      status: { $nin: TERMINAL_STATUSES },
    },
    claimExpiredUpdate(OutboxStatus.FAILED, nowIso()),
  );
  return results;
};

export const updateFailedEvents = async () => {
  const results = await db.collection(collection).updateMany(
    {
      status: OutboxStatus.FAILED,
    },
    {
      $set: {
        status: OutboxStatus.RESUBMITTED,
        claimExpiresAt: null,
        claimedBy: null,
      },
    },
  );
  return results;
};

export const updateResubmittedEvents = async () => {
  const results = await db.collection(collection).updateMany(
    { status: { $in: [OutboxStatus.RESUBMITTED, OutboxStatus.STAGED] } },
    {
      $set: {
        status: OutboxStatus.PUBLISHED,
        claimExpiresAt: null,
        claimedBy: null,
      },
      // No `$inc`: a state transition, not an attempt.
    },
  );
  return results;
};

export const countDeadLetters = () =>
  db
    .collection(collection)
    .countDocuments({ status: OutboxStatus.DEAD_LETTER });

export const updateDeadEvents = async () => {
  const results = await db.collection(collection).updateMany(
    {
      completionAttempts: { $gte: MAX_RETRIES },
      // A success is terminal. The counter counts failures, so a row that
      // succeeded normally sits below the cap and never matches - but lowering
      // `OUTBOX_MAX_RETRIES` puts already-succeeded rows at or above it.
      // A purged row keeps the attempts that killed it, so it sits at the cap
      // and this sweep would flip it back to DEAD_LETTER on the next tick.
      status: { $nin: TERMINAL_STATUSES },
    },
    deadLetterUpdate(nowIso()),
  );
  return results;
};

const toId = (id) => ObjectId.createFromHexString(id);

// `claimedBy` is a live claim token and is never exposed. From the primary, so
// a page or a watch opened by a write reads what it wrote.
export const findById = (id) =>
  db.collection(collection).findOne(
    { _id: toId(id) },
    {
      projection: { claimedBy: 0 },
      maxTimeMS: config.adminReadTimeoutMs,
      readPreference: "primary",
    },
  );

// What a watch on the row reads: its status and attempts, never its payload.
export const findProgressById = (id) =>
  db.collection(collection).findOne(
    { _id: toId(id) },
    {
      projection: { _id: 0, status: 1, completionAttempts: 1 },
      maxTimeMS: config.adminReadTimeoutMs,
      readPreference: "primary",
    },
  );

export const findStatusById = async (id, session) => {
  const doc = await db
    .collection(collection)
    .findOne({ _id: toId(id) }, { projection: { status: 1 }, session });

  return doc ? doc.status : null;
};

// Purging a sequenced row releases its successors and makes that row terminal.
const redrivableOutbox = {
  status: { $in: REDRIVABLE_STATUSES },
  $or: [{ status: DEAD_LETTER }, { deliverySequence: { $exists: false } }],
};
export const redriveById = async (id, { by, session }) => {
  const { matchedCount } = await db.collection(collection).updateOne(
    {
      _id: toId(id),
      ...redrivableOutbox,
    },
    redriveUpdate(OutboxStatus.RESUBMITTED, { at: nowIso(), by }),
    { session },
  );

  return matchedCount > 0;
};

// True when a DEAD_LETTER row was purged. The fence is the whole of the
// concurrency control: a lost race returns false and the caller reads the
// status.
export const purgeById = async (id, { by, reasonCode, note, session }) => {
  const { matchedCount } = await db.collection(collection).updateOne(
    { _id: toId(id), status: DEAD_LETTER },
    purgeUpdate(OutboxStatus.PURGED, {
      at: nowIso(),
      by,
      reasonCode,
      note,
      retentionDays: RETENTION_DAYS,
    }),
    { session },
  );

  return matchedCount > 0;
};

// What an edit needs to decide on and to diff against, read in its transaction.
export const findEditableById = (id, session) =>
  db.collection(collection).findOne(
    { _id: toId(id) },
    {
      projection: {
        status: 1,
        event: 1,
        payloadRevision: 1,
        deliverySequence: 1,
      },
      session,
    },
  );

// True when a redrivable row still at `revision` took the new payload. A lost
// race - a status change or another edit - returns false and the caller reads
// the status.
export const editPayloadById = async (
  id,
  { revision, event, by, note, session },
) => {
  const { matchedCount } = await db.collection(collection).updateOne(
    {
      _id: toId(id),
      ...redrivableOutbox,
      payloadRevision: revisionFilter(revision),
    },
    editUpdate({
      at: nowIso(),
      event,
      by,
      note,
      revision,
    }),
    { session },
  );

  return matchedCount > 0;
};
