import { db } from "../../common/mongo-client.js";

export const countersCollection = "payments__counters";

export const ClaimIdCounter = "claimIds";

/**
 * Atomically allocates the next value for a named counter. Must be called with
 * the action's session so the allocation rolls back with the rest of the
 * transaction when the commit fails.
 */
export const allocateNextSequence = async (counterName, session) => {
  const counter = await db
    .collection(countersCollection)
    .findOneAndUpdate(
      { _id: counterName },
      { $inc: { seq: 1 } },
      { returnDocument: "after", upsert: true, session },
    );

  return counter.seq;
};

export const findCounterSequence = async (counterName, session) => {
  const counter = await db
    .collection(countersCollection)
    .findOne({ _id: counterName }, { session });

  return typeof counter?.seq === "number" ? counter.seq : null;
};

/**
 * Ensures the named counter is at least `minSequence` without ever moving it
 * backwards. Safe to rerun idempotently.
 */
export const seedCounterMinimum = async (counterName, minSequence, session) => {
  if (!Number.isSafeInteger(minSequence) || minSequence < 0) {
    throw new Error("minSequence must be a non-negative safe integer");
  }

  const counter = await db
    .collection(countersCollection)
    .findOneAndUpdate(
      { _id: counterName },
      { $max: { seq: minSequence } },
      { returnDocument: "after", upsert: true, session },
    );

  return counter.seq;
};
