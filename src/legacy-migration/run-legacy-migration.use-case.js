import Boom from "@hapi/boom";
import { buildAgreementPageModel } from "../agreements/services/build-agreement-page-model.js";
import { loadAgreementDefinition } from "../agreements/use-cases/load-agreement-definition.js";
import { config } from "../common/config.js";
import {
  buildHistoricalAgreementPayment,
  findClaimIdCounterSequence,
} from "../payments/index.js";
import { fetchLegacyMigrationSource } from "./legacy-migration-source.js";
import {
  applyLegacyMigrationBatch,
  inspectTargetAgreementState,
  reconcileMigratedRecords,
} from "./legacy-migration.repository.js";
import { mapLegacyAgreementRecord } from "./map-legacy-agreement.js";

const resolveConfigVersion = (requested) => {
  const version = requested ?? config.legacyMigration.configVersion;
  if (!version) {
    throw Boom.badRequest(
      "configVersion is required (in request payload or LEGACY_MIGRATION_CONFIG_VERSION)",
    );
  }
  return version;
};

const verifyRenderable = async (agreement, agreementDefinition) => {
  try {
    const { pageId } = agreementDefinition.resolvePageForState(agreement.state);
    await buildAgreementPageModel({
      agreement,
      agreementDefinition,
      page: pageId,
    });
    return null;
  } catch (error) {
    return `Failed to render state "${agreement.state}": ${error.message}`;
  }
};

const buildValidatedPayment = async (paymentSpec) => {
  if (!paymentSpec) {
    return { payment: null, error: null };
  }
  try {
    const payment = await buildHistoricalAgreementPayment(paymentSpec);
    return { payment, error: null };
  } catch (error) {
    return {
      payment: null,
      error: `Invalid historical payment: ${error.message}`,
    };
  }
};

const validateVersionStates = (mappedVersions, agreementDefinition) => {
  for (const version of mappedVersions) {
    try {
      agreementDefinition.resolvePageForState(version.snapshot.state);
    } catch (error) {
      return `Version ${version.version}: ${error.message}`;
    }
  }
  return null;
};

const evaluateSingleRecord = async ({ record, code, agreementDefinition }) => {
  const mapped = mapLegacyAgreementRecord({
    record,
    code,
    configVersion: agreementDefinition.configVersion,
  });

  if (mapped.errors.length > 0 || !mapped.currentAgreement) {
    return { ...mapped, payment: null, targetState: "failed" };
  }

  const stateError = validateVersionStates(
    mapped.mappedVersions,
    agreementDefinition,
  );
  if (stateError) {
    mapped.errors.push(stateError);
    return { ...mapped, payment: null, targetState: "failed" };
  }

  const renderError = await verifyRenderable(
    mapped.currentAgreement,
    agreementDefinition,
  );
  if (renderError) {
    mapped.errors.push(renderError);
    return { ...mapped, payment: null, targetState: "failed" };
  }

  const { payment, error: paymentError } = await buildValidatedPayment(
    mapped.paymentSpec,
  );
  if (paymentError) {
    mapped.errors.push(paymentError);
    return { ...mapped, payment: null, targetState: "failed" };
  }

  const targetState = await inspectTargetAgreementState({
    currentAgreement: mapped.currentAgreement,
    mappedVersions: mapped.mappedVersions,
    payment,
  });

  if (targetState === "conflict") {
    mapped.errors.push("Existing target record differs from source data");
  }

  return { ...mapped, payment, targetState };
};

const hasBatchCollision = (seen, { agreementNumber, sourceKey, claimId }) =>
  seen.numbers.has(agreementNumber) ||
  seen.sourceKeys.has(sourceKey) ||
  Boolean(claimId && seen.claimIds.has(claimId));

const flagBatchIdentityCollisions = (evaluated) => {
  const seen = {
    numbers: new Set(),
    sourceKeys: new Set(),
    claimIds: new Set(),
  };

  for (const item of evaluated) {
    if (!item.currentAgreement) {
      continue;
    }
    const { agreementNumber, code, clientRef } = item.currentAgreement;
    const sourceKey = `${code}|${clientRef}`;
    const claimId = item.payment?.paymentHubClaimId;

    if (hasBatchCollision(seen, { agreementNumber, sourceKey, claimId })) {
      item.errors.push(
        "Duplicate agreementNumber, (code, clientRef), or paymentHubClaimId in batch",
      );
      item.targetState = "conflict";
    }
    seen.numbers.add(agreementNumber);
    seen.sourceKeys.add(sourceKey);
    if (claimId) {
      seen.claimIds.add(claimId);
    }
  }
};

const countByState = (evaluated) =>
  evaluated.reduce((acc, item) => {
    const state = item.currentAgreement?.state ?? "unknown";
    acc[state] = (acc[state] ?? 0) + 1;
    return acc;
  }, {});

const runMigrationPlan = async ({ code, configVersion }) => {
  const resolvedConfigVersion = resolveConfigVersion(configVersion);
  const [source, agreementDefinition, currentGasClaimSeq] = await Promise.all([
    fetchLegacyMigrationSource(code),
    loadAgreementDefinition({
      code,
      configVersion: resolvedConfigVersion,
      resolution: "exact",
    }),
    findClaimIdCounterSequence(),
  ]);

  const evaluated = [];
  for (const record of source.agreements) {
    evaluated.push(
      await evaluateSingleRecord({ record, code, agreementDefinition }),
    );
  }
  flagBatchIdentityCollisions(evaluated);

  const failures = evaluated
    .filter((item) => item.errors.length > 0)
    .map((item) => ({
      agreementNumber: item.agreementNumber,
      reasons: item.errors,
    }));

  const maxObservedClaimSeq = evaluated.reduce(
    (max, item) => Math.max(max, item.maxClaimSeq),
    0,
  );
  const legacyCounterSeq = source.claimIdCounter?.seq ?? 0;
  const requiredMinClaimSeq = Math.max(legacyCounterSeq, maxObservedClaimSeq);
  const totalVersions = evaluated.reduce(
    (sum, item) => sum + item.mappedVersions.length,
    0,
  );

  return {
    evaluated,
    report: {
      valid: failures.length === 0,
      code,
      configVersion: agreementDefinition.configVersion,
      sourceChecksum: source.sourceChecksum,
      agreements: evaluated.length,
      versions: totalVersions,
      byState: countByState(evaluated),
      toInsert: evaluated.filter((item) => item.targetState === "missing")
        .length,
      toSkip: evaluated.filter((item) => item.targetState === "identical")
        .length,
      conflicts: evaluated.filter((item) => item.targetState === "conflict")
        .length,
      failures,
      claimCounter: {
        legacySeq: legacyCounterSeq,
        maxObservedClaimSeq,
        currentGasSeq: currentGasClaimSeq,
        requiredMinClaimSeq,
      },
    },
  };
};

export const dryRunLegacyMigration = async ({ code, configVersion }) => {
  const { report } = await runMigrationPlan({ code, configVersion });
  return report;
};

const assertApplyPreconditions = (report, payload) => {
  if (!report.valid) {
    throw Boom.conflict(
      `Migration plan has ${report.failures.length} failure(s); refusing to apply`,
    );
  }
  if (report.sourceChecksum !== payload.sourceChecksum) {
    throw Boom.conflict("Source checksum mismatch; re-run dry-run first");
  }
  if (
    report.agreements !== payload.expectedAgreements ||
    report.versions !== payload.expectedVersions
  ) {
    throw Boom.conflict(
      "Expected agreement or version counts do not match dry-run plan",
    );
  }
};

export const applyLegacyMigration = async (payload) => {
  const { evaluated, report } = await runMigrationPlan({
    code: payload.code,
    configVersion: payload.configVersion,
  });

  assertApplyPreconditions(report, payload);

  const applied = await applyLegacyMigrationBatch({
    records: evaluated,
    minClaimCounterSeq: report.claimCounter.requiredMinClaimSeq,
  });

  const reconciliation = await reconcileMigratedRecords(evaluated);

  return {
    valid: true,
    code: report.code,
    configVersion: report.configVersion,
    sourceChecksum: report.sourceChecksum,
    agreements: report.agreements,
    versions: report.versions,
    byState: report.byState,
    inserted: applied.inserted,
    skipped: applied.skipped,
    seededCounterSeq: applied.seededCounterSeq,
    reconciliation,
  };
};
