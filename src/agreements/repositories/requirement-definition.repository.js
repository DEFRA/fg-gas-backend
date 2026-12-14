import { config } from "../../common/config.js";
import { db } from "../../common/mongo-client.js";
import { isMongoDuplicateKeyError } from "../../common/mongo-errors.js";

const requirementDefinitionsCollection = "agreements__requirement_definitions";

export const findRequirementDefinition = async (code, version) => {
  const document = await db
    .collection(requirementDefinitionsCollection)
    .findOne({ code, version }, { readPreference: "primary" });

  return document?.definition ?? null;
};

// Whether it was inserted: a version stored first by someone else is left as
// it is. Inside a transaction the duplicate has already aborted it, so it goes
// to the caller.
export const insertRequirementDefinition = async (
  { code, version, definition },
  session,
) => {
  try {
    await db
      .collection(requirementDefinitionsCollection)
      .insertOne({ code, version, definition }, { session });
    return true;
  } catch (error) {
    if (session || !isMongoDuplicateKeyError(error)) {
      throw error;
    }
    return false;
  }
};

export const findStoredVersions = async (code, versions, session) => {
  const documents = await db
    .collection(requirementDefinitionsCollection)
    .find(
      { code, version: { $in: versions } },
      {
        projection: { _id: 0, version: 1 },
        maxTimeMS: config.adminReadTimeoutMs,
        session,
      },
    )
    .toArray();

  return documents.map(({ version }) => version);
};
