import { db } from "../../common/mongo-client.js";
import {
  agreementsCollection,
  versionsCollection,
} from "./agreement.repository.js";

// Temporary FGP-1320 access for the legacy Agreement import. Writes stored
// documents as given so a rerun can compare them exactly. Remove after cutover.

export const findStoredAgreement = async (agreementNumber, session) => {
  const [current, versions] = await Promise.all([
    db
      .collection(agreementsCollection)
      .findOne({ _id: agreementNumber }, { session }),
    db
      .collection(versionsCollection)
      .find({ agreementNumber }, { session, projection: { _id: 0 } })
      .sort({ version: 1 })
      .toArray(),
  ]);

  return { current, versions };
};

export const insertImportedAgreement = async (
  { current, versions },
  session,
) => {
  await db.collection(agreementsCollection).insertOne(current, { session });
  await db.collection(versionsCollection).insertMany(versions, { session });
};
