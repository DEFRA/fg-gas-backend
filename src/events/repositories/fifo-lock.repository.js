import { config } from "../../common/config.js";
import { db } from "../../common/mongo-client.js";
import { FifoLock } from "../models/fifo-lock.js";

const collection = "fifo_locks";

export const getFifoLocks = async (actor) => {
  const results = await db
    .collection(collection)
    .find({ locked: true, actor })
    .toArray();
  return results.map((doc) => FifoLock.fromDocument(doc));
};

const DUPLICATE_KEY = 11000;

// The upsert filter only matches a free lock, so when another worker holds
// it Mongo tries to insert a second document for the same identity and the
// unique (segregationRef, actor) index rejects it. That is contention, not
// a failure. Any other duplicate key or error is genuine and is rethrown.
const isLockHeldElsewhere = (error) =>
  error?.code === DUPLICATE_KEY &&
  error.keyPattern?.segregationRef === 1 &&
  error.keyPattern?.actor === 1 &&
  Object.keys(error.keyPattern).length === 2;

export const setFifoLock = async (actor, segregationRef) => {
  try {
    const result = await db.collection(collection).updateOne(
      { segregationRef, actor, locked: false },
      {
        $set: {
          lockedAt: new Date(Date.now()),
          locked: true,
        },
      },
      { upsert: true },
    );
    return Boolean(result.upsertedCount || result.modifiedCount);
  } catch (error) {
    if (isLockHeldElsewhere(error)) {
      return false;
    }
    throw error;
  }
};

export const freeFifoLock = async (actor, segregationRef) => {
  await db.collection(collection).updateOne(
    { segregationRef, actor },
    {
      $set: {
        lockedAt: null,
        locked: false,
      },
    },
  );
};

export const cleanupStaleLocks = async (actor) => {
  const staleThreshold = new Date(Date.now() - config.fifoLock.ttlMs);
  const result = await db.collection(collection).updateMany(
    {
      locked: true,
      lockedAt: { $lt: staleThreshold },
      actor,
    },
    {
      $set: {
        lockedAt: null,
        locked: false,
      },
    },
  );
  return result;
};
