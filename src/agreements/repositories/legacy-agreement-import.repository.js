import { db } from "../../common/mongo-client.js";
import {
  agreementsCollection,
  versionsCollection,
} from "./agreement.repository.js";

// Temporary FGP-1320 access for the legacy Agreement import. Writes stored
// documents as given so a rerun can compare them exactly. Remove after cutover.

// Reads go to the primary so the report sees what the import just committed,
// and run one at a time because a transaction session allows no parallel
// operations.
const primary = (session) => ({ session, readPreference: "primary" });

export const findStoredAgreement = async (agreementNumber, session) => {
  const current = await db
    .collection(agreementsCollection)
    .findOne({ _id: agreementNumber }, primary(session));
  const versions = await db
    .collection(versionsCollection)
    .find({ agreementNumber }, { ...primary(session), projection: { _id: 0 } })
    .sort({ version: 1 })
    .toArray();

  return { current, versions };
};

export const findAgreementNumberBySourceIdentity = async (
  { code, clientRef },
  session,
) => {
  const document = await db
    .collection(agreementsCollection)
    .findOne(
      { code, clientRef },
      { ...primary(session), projection: { _id: 1 } },
    );

  return document?._id ?? null;
};

export const insertImportedAgreement = async (
  { current, versions },
  session,
) => {
  await db.collection(agreementsCollection).insertOne(current, { session });
  await db.collection(versionsCollection).insertMany(versions, { session });
};
