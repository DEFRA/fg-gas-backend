import { logger } from "../src/common/logger.js";
import { fetchConfigFile } from "../src/common/s3-client.js";
import { checkGrantDefinition } from "../src/grants/use-cases/check-grant-definition.js";

// GAS now records a config version only when its grant code is its grant
// definition's code. The versions recorded before that whose gas.json carries
// another code can never load, so they are removed. The grant is built from
// the gas.json each version points at, once per file. A version whose grant is
// stored under its own code has that code and is not read. A gas.json that
// cannot be read or built leaves its versions as they are, counted in a
// warning, and so does a version an application, agreement or entitlement is
// on.
const unstoredVersions = (configVersions) =>
  configVersions.aggregate([
    { $match: { "definitions.grant.s3Key": { $type: "string" } } },
    {
      $lookup: {
        from: "grants",
        let: { code: "$grantCode", version: "$version" },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ["$code", "$$code"] },
                  { $eq: ["$version", "$$version"] },
                ],
              },
            },
          },
          { $project: { _id: 1 } },
        ],
        as: "stored",
      },
    },
    { $match: { stored: { $size: 0 } } },
    {
      $group: {
        _id: { s3Bucket: "$s3Bucket", s3Key: "$definitions.grant.s3Key" },
        versions: {
          $push: { _id: "$_id", grantCode: "$grantCode", version: "$version" },
        },
      },
    },
  ]);

const grantOf = async ({ s3Bucket, s3Key }, version) => {
  try {
    return checkGrantDefinition(
      await fetchConfigFile(s3Bucket, s3Key),
      version,
    );
  } catch (error) {
    logger.warn(`Could not read ${s3Bucket}/${s3Key}: ${error.message}`);
    return null;
  }
};

const isReferenced = async (db, { grantCode: code, version }) => {
  const references = [
    [
      "applications",
      {
        code,
        $or: [
          { originalConfigVersion: version },
          { currentConfigVersion: version },
        ],
      },
    ],
    ["agreements__agreements", { code, configVersion: version }],
    [
      "agreements__versions",
      { "snapshot.code": code, "snapshot.configVersion": version },
    ],
    ["entitlements", { code, configVersion: version }],
  ];

  for (const [collection, filter] of references) {
    if (
      await db
        .collection(collection)
        .findOne(filter, { projection: { _id: 1 } })
    ) {
      return true;
    }
  }

  return false;
};

const named = (versions) =>
  versions
    .map(({ grantCode, version }) => `${grantCode}@${version}`)
    .sort((a, b) => a.localeCompare(b));

export const up = async (db) => {
  const configVersions = db.collection("config_versions");
  const mismatched = [];
  const referenced = [];
  let unread = 0;

  for await (const { _id: file, versions } of unstoredVersions(
    configVersions,
  )) {
    const grant = await grantOf(file, versions[0].version);

    if (!grant) {
      unread += versions.length;
      continue;
    }

    for (const row of versions) {
      if (grant.isFor(row.grantCode)) {
        continue;
      }

      if (await isReferenced(db, row)) {
        referenced.push(row);
      } else {
        mismatched.push(row);
      }
    }
  }

  const { deletedCount } = await configVersions.deleteMany({
    _id: { $in: mismatched.map(({ _id }) => _id) },
  });

  logger.info(
    `Removed ${deletedCount} config versions whose definition is for another code: ${named(mismatched).join(", ") || "none"}`,
  );
  if (unread > 0) {
    logger.warn(
      `${unread} config versions were left as stored: their definition could not be read or built`,
    );
  }
  if (referenced.length > 0) {
    logger.warn(
      `${referenced.length} config versions whose definition is for another code were left as stored, as records are on them: ${named(referenced).join(", ")}`,
    );
  }
};
