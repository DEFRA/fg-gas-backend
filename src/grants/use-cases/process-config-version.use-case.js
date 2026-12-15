import Boom from "@hapi/boom";
import { config } from "../../common/config.js";
import { logger } from "../../common/logger.js";
import {
  fetchConfigFile,
  findDefinitionKey,
  S3FetchError,
} from "../../common/s3-client.js";
import { markPermanentFailure } from "../../events/retryable.js";
import { parseSemver } from "../../common/semver.js";
import {
  ConfigVersion,
  ConfigVersionStatus,
} from "../models/config-version.js";
import { upsert } from "../repositories/config-version.repository.js";
import { validateConfigDefinitions } from "./validate-config-definitions.js";
import { validateGrantDefinition } from "./validate-grant-definition.js";

const VALID_STATUSES = Object.values(ConfigVersionStatus);

const assertIdentified = ({ grantCode, version }) => {
  if (!grantCode || !version) {
    throw Boom.badRequest(
      `Config version event missing required fields: grantCode=${grantCode}, version=${version}`,
    );
  }
};

const assertHasBucket = ({ grantCode, version, s3Bucket }) => {
  if (!s3Bucket) {
    throw Boom.badRequest(
      `Config version event for ${grantCode}@${version} has no bucket`,
    );
  }
};

const assertValidStatus = ({ status }) => {
  if (!status || !VALID_STATUSES.includes(status)) {
    throw Boom.badRequest(
      `Config version event has invalid status: "${status}" (expected one of: ${VALID_STATUSES.join(", ")})`,
    );
  }
};

const assertHasManifest = ({ manifest }) => {
  if (!Array.isArray(manifest) || manifest.length === 0) {
    throw Boom.badRequest(
      "Config version event missing required field: manifest (expected a non-empty array)",
    );
  }
};

const assertSemver = ({ version }) => {
  if (!parseSemver(version)) {
    throw Boom.badRequest(`Invalid semver version in config event: ${version}`);
  }
};

const validateEventData = (eventData) => {
  assertIdentified(eventData);
  assertHasBucket(eventData);
  assertValidStatus(eventData);
  assertHasManifest(eventData);
  assertSemver(eventData);
};

// Every Boom raised on this path is a bad message or a definition that will not build,
// both of which will be exactly as bad next time.
const cannotBeFixedByRetrying = (error) => {
  if (Boom.isBoom(error)) {
    return true;
  }

  if (error instanceof S3FetchError) {
    return error.isPermanent || error.isParseError;
  }

  // A definition malformed rather than merely invalid dies on a plain TypeError.
  return error instanceof TypeError;
};

const applyConfigVersion = async (eventData) => {
  const { grantCode, version, status, manifest, s3Bucket } = eventData;

  validateEventData(eventData);

  logger.info(`Processing config version: ${grantCode}@${version} (${status})`);

  const { variant } = config.configBroker;
  const s3Key = findDefinitionKey(manifest, "gas.json", variant);
  if (!s3Key) {
    logger.warn(
      `Skipping config version: ${grantCode}@${version} (manifest has no matching GAS definition)`,
    );
    return;
  }

  // Checked before the version is recorded, so a definition nothing can use never becomes
  // something a grant, agreement or payment later resolves to.
  const grant = validateGrantDefinition({
    definition: await fetchConfigFile(s3Bucket, s3Key),
    grantCode,
    version,
  });
  if (!grant.isFor(grantCode)) {
    logger.warn(
      `Skipping config version: ${grantCode}@${version} (definition is for ${grant.code})`,
    );
    return;
  }

  const agreementS3Key = findDefinitionKey(manifest, "agreement.json", variant);
  const paymentS3Key = findDefinitionKey(manifest, "payment.json", variant);
  const requirementsS3Key = findDefinitionKey(
    manifest,
    "requirements.json",
    variant,
  );

  await validateConfigDefinitions({
    grantCode,
    version,
    s3Bucket,
    s3Keys: {
      agreement: agreementS3Key,
      payment: paymentS3Key,
      requirements: requirementsS3Key,
    },
  });

  const configVersion = ConfigVersion.new({
    grantCode,
    version,
    status,
    s3Key,
    s3Bucket,
  });

  await upsert(configVersion, {
    ...(agreementS3Key && { agreementS3Key }),
    ...(paymentS3Key && { paymentS3Key }),
    ...(requirementsS3Key && { requirementsS3Key }),
  });

  logger.info(
    `Upserted config version: ${grantCode}@${version} (s3Key: ${s3Key})`,
  );
};

export const processConfigVersionUseCase = async (eventData) => {
  try {
    await applyConfigVersion(eventData);
  } catch (error) {
    throw cannotBeFixedByRetrying(error) ? markPermanentFailure(error) : error;
  }
};
