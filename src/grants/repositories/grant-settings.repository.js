import { db } from "../../common/mongo-client.js";
import { GrantSettings } from "../models/grant-settings.js";

export const findByGrantCodes = async (grantCodes) => {
  if (grantCodes.length === 0) {
    return [];
  }
  const documents = await db
    .collection("grant_settings")
    .find({ grantCode: { $in: grantCodes } })
    .toArray();
  return documents.map((doc) => GrantSettings.fromDocument(doc));
};

export const findByGrantCode = async (grantCode, session) => {
  const document = await db
    .collection("grant_settings")
    .findOne({ grantCode }, ...(session ? [{ session }] : []));
  return document ? GrantSettings.fromDocument(document) : null;
};

const DUPLICATE_KEY = 11000;

// Grants with no settings saved yet, or settings saved before revisions
// existed, are at revision 0.
const atRevision = ({ grantCode }, revision) => ({
  grantCode,
  revision: revision === 0 ? { $in: [0, null] } : revision,
});

/**
 * Writes the settings only if the stored revision still equals
 * `expectedRevision`, and increases it by one. Returns false when it doesn't,
 * so the caller can refuse and roll back.
 */
export const saveAtRevision = async (settings, expectedRevision, session) => {
  const { grantCode, revision, ...fields } = settings.toDocument();

  try {
    const result = await db.collection("grant_settings").updateOne(
      atRevision(settings, expectedRevision),
      { $set: fields, $inc: { revision: 1 } },
      {
        upsert: expectedRevision === 0,
        ...(session && { session }),
      },
    );
    return result.matchedCount + result.upsertedCount > 0;
  } catch (error) {
    // The upsert found a document at another revision and tried to insert.
    if (error.code === DUPLICATE_KEY) {
      return false;
    }
    throw error;
  }
};
