import Boom from "@hapi/boom";
import {
  findConfigDefinition,
  findLatestUsableDefinition,
  updateDefinitionFetchStatus,
} from "../../common/config-broker/config-catalog.repository.js";
import { FetchStatus } from "../../common/fetch-status.js";
import { logger } from "../../common/logger.js";
import { fetchConfigFile, S3FetchError } from "../../common/s3-client.js";
import { parseSemver } from "../../common/semver.js";
import {
  findRequirementDefinition,
  insertRequirementDefinition,
} from "../repositories/requirement-definition.repository.js";
import { RequirementsDefinition } from "../models/requirement-definitions/requirements-definition.js";

const definitionType = "requirements";
const compiledDefinitions = new Map();
const loadsInFlight = new Map();

const unavailable = (code, version) =>
  Boom.badImplementation(
    `Requirements definition "${code}" version "${version}" is unavailable`,
  );

const findSameMajor = ({ code, configVersion }) =>
  findLatestUsableDefinition({
    grantCode: code,
    major: parseSemver(configVersion).major,
    definitionType,
  });

const findExact = ({ code, configVersion }) =>
  findConfigDefinition({
    grantCode: code,
    version: configVersion,
    definitionType,
  });

const resolutions = { exact: findExact, "same-major": findSameMajor };

const updateStatus = (target, fetchStatus, fetchError = null) =>
  updateDefinitionFetchStatus({
    grantCode: target.grantCode,
    version: target.version,
    definitionType,
    fetchStatus,
    fetchError,
  });

const failureStatus = (error) => {
  if (error instanceof S3FetchError) {
    return error.isPermanent || error.isParseError
      ? FetchStatus.PermanentError
      : FetchStatus.TransientError;
  }

  return error.isBoom ? FetchStatus.PermanentError : FetchStatus.TransientError;
};

const compile = (rawDefinition, code, version) =>
  RequirementsDefinition.fromPublished(rawDefinition, code, version);

// A version stored first by someone else is the one used, so every pod reads
// the same definition.
const fetchAndStore = async (target) => {
  const fetched = await fetchConfigFile(target.s3Bucket, target.s3Key);
  const compiled = compile(fetched, target.grantCode, target.version);
  const inserted = await insertRequirementDefinition({
    code: target.grantCode,
    version: target.version,
    definition: fetched,
  });

  return inserted
    ? compiled
    : compile(
        await findRequirementDefinition(target.grantCode, target.version),
        target.grantCode,
        target.version,
      );
};

// A failing status write must not hide why the load failed.
const recordFailureStatus = async (target, error) => {
  try {
    await updateStatus(target, failureStatus(error), error.message);
  } catch (statusError) {
    logger.error(
      {
        error: statusError,
        event: { action: "requirements-definition-status-update-failed" },
      },
      `Requirements definition status update failed for ${target.grantCode}@${target.version}`,
    );
  }
};

// A stored copy that fails to compile says nothing of the published file, so
// only a failed fetch is recorded in the catalog.
const load = async (target, cacheKey) => {
  const stored = await findRequirementDefinition(
    target.grantCode,
    target.version,
  );

  try {
    const compiled = stored
      ? compile(stored, target.grantCode, target.version)
      : await fetchAndStore(target);

    if (target.fetchStatus !== FetchStatus.Fetched) {
      await updateStatus(target, FetchStatus.Fetched);
    }

    compiledDefinitions.set(cacheKey, compiled);
    return compiled;
  } catch (error) {
    if (!stored) {
      await recordFailureStatus(target, error);
    }
    logger.error(
      { error, event: { action: "requirements-definition-load-failed" } },
      `Requirements definition load failed for ${target.grantCode}@${target.version}`,
    );
    throw error;
  }
};

const cacheKeyOf = (code, version) => `${code}@${version}`;

const loadOnce = (cacheKey, loadDefinition) => {
  const cached = compiledDefinitions.get(cacheKey);
  if (cached) {
    return cached;
  }

  const existing = loadsInFlight.get(cacheKey);
  if (existing) {
    return existing;
  }

  const loading = loadDefinition().finally(() =>
    loadsInFlight.delete(cacheKey),
  );
  loadsInFlight.set(cacheKey, loading);
  return loading;
};

const loadCompiled = (target) => {
  const cacheKey = cacheKeyOf(target.grantCode, target.version);

  return loadOnce(cacheKey, () => load(target, cacheKey));
};

// Null when the grant version publishes no requirements. "exact" reads the
// version given; "same-major" the latest usable one sharing its major.
export const loadRequirementsDefinition = async ({
  code,
  configVersion,
  resolution,
}) => {
  const target = await resolutions[resolution]({ code, configVersion });

  if (!target) {
    return null;
  }
  if (target.fetchStatus === FetchStatus.PermanentError) {
    throw unavailable(code, target.version);
  }

  return loadCompiled(target);
};

// The definition a requirement was recorded from. Its stored copy never
// changes, so it is read before the catalog, which is read only when the
// version was never stored.
export const loadPinnedRequirementsDefinition = async ({
  code,
  configVersion,
}) => {
  const cacheKey = cacheKeyOf(code, configVersion);

  return loadOnce(cacheKey, async () => {
    const stored = await findRequirementDefinition(code, configVersion);

    if (stored) {
      const compiled = compile(stored, code, configVersion);
      compiledDefinitions.set(cacheKey, compiled);
      return compiled;
    }

    const target = await findExact({ code, configVersion });
    if (!target || target.fetchStatus === FetchStatus.PermanentError) {
      throw unavailable(code, configVersion);
    }

    return load(target, cacheKey);
  });
};

export const clearRequirementsDefinitionCaches = () => {
  compiledDefinitions.clear();
  loadsInFlight.clear();
};
