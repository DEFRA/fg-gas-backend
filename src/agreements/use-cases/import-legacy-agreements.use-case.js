import Boom from "@hapi/boom";
import { isDeepStrictEqual } from "node:util";
import { config } from "../../common/config.js";
import { logger } from "../../common/logger.js";
import { withTransaction } from "../../common/with-transaction.js";
import {
  findStoredAgreement,
  insertImportedAgreement,
} from "../repositories/legacy-agreement-import.repository.js";
import {
  buildAgreementDocumentPageModel,
  buildAgreementPageModel,
} from "../services/build-agreement-page-model.js";
import { fetchLegacyAgreements } from "../services/fetch-legacy-agreements.js";
import {
  legacyEvidence,
  mapLegacyAgreement,
} from "../models/map-legacy-agreement.js";
import { loadAgreementDefinition } from "./load-agreement-definition.js";

// Temporary FGP-1320: imports the frozen legacy Agreements for one grant code
// before that code is activated in GAS. Remove after cutover.

// Stored documents, compared as JSON so a rerun can tell identical from
// different regardless of key order or class instances.
const toPlain = (value) => JSON.parse(JSON.stringify(value));

const toDocuments = (record, agreementVersions) => {
  const current = agreementVersions.at(-1).snapshot;

  return toPlain({
    current: { _id: current.agreementNumber, ...current },
    versions: agreementVersions.map((agreementVersion, index) => ({
      agreementNumber: agreementVersion.agreementNumber,
      version: agreementVersion.version,
      snapshot: agreementVersion.snapshot,
      versionedAt: agreementVersion.versionedAt,
      legacy: legacyEvidence(record, index),
    })),
  });
};

const renderCheck = async (agreementDefinition, { snapshot: agreement }) => {
  const { pageId } = agreementDefinition.resolvePageForState(agreement.state);
  await buildAgreementPageModel({
    agreement,
    agreementDefinition,
    page: pageId,
    mode: "view",
  });
  await buildAgreementDocumentPageModel({ agreement, agreementDefinition });
};

const prepare = async ({
  record,
  code,
  configVersion,
  agreementDefinition,
}) => {
  if (record.grant.code !== code) {
    throw new Error(`grant code "${record.grant.code}" is not "${code}"`);
  }
  const agreementVersions = mapLegacyAgreement(record, configVersion);
  for (const agreementVersion of agreementVersions) {
    await renderCheck(agreementDefinition, agreementVersion);
  }
  return toDocuments(record, agreementVersions);
};

const withoutMarker = (current) => {
  const unmarked = { ...current };
  delete unmarked.migration;
  return unmarked;
};

// Already imported identically: skip. Anything else under that number: leave
// it alone and report a conflict.
const classify = async (documents, session) => {
  const stored = await findStoredAgreement(documents.current._id, session);

  if (!stored.current && stored.versions.length === 0) {
    return "ready";
  }

  const identical =
    stored.current &&
    isDeepStrictEqual(
      toPlain(withoutMarker(stored.current)),
      documents.current,
    ) &&
    isDeepStrictEqual(toPlain(stored.versions), documents.versions);

  return identical ? "skipped" : "conflict";
};

const assess = async (record, options) => {
  const agreementNumber = record.agreement.agreementNumber;

  try {
    const documents = await prepare({ record, ...options });
    const outcome = await classify(documents);
    return {
      agreementNumber,
      record,
      documents,
      outcome,
      ...(outcome === "conflict" && {
        reason: "a different Agreement with this number is already in GAS",
      }),
    };
  } catch (error) {
    return {
      agreementNumber,
      record,
      outcome: "failed",
      reason: error.message,
    };
  }
};

const write = async (results, marker) =>
  withTransaction(async (session) => {
    for (const { documents } of results) {
      if ((await classify(documents, session)) !== "ready") {
        throw Boom.conflict(
          `${documents.current._id} changed in GAS during the import`,
        );
      }
      await insertImportedAgreement(
        {
          current: { ...documents.current, migration: marker },
          versions: documents.versions,
        },
        session,
      );
    }
  });

const summariseSource = ({ versions, grant }) => ({
  state: versions.at(-1).status,
  versions: versions.length,
  claimId: versions.at(-1).claimId ?? grant.claimId,
});

const summariseGas = async (agreementNumber) => {
  const { current, versions } = await findStoredAgreement(agreementNumber);
  return current
    ? {
        state: current.state,
        versions: versions.length,
        claimId: versions.at(-1)?.legacy?.claimId,
      }
    : null;
};

const FINAL_OUTCOME = { written: "imported", blocked: "not imported" };

const report = async ({ code, configVersion, results, status }) => {
  const agreements = await Promise.all(
    results.map(async ({ agreementNumber, record, outcome, reason }) => ({
      agreementNumber,
      outcome: outcome === "ready" ? FINAL_OUTCOME[status] : outcome,
      ...(reason && { reason }),
      source: summariseSource(record),
      gas: await summariseGas(agreementNumber),
    })),
  );
  const count = (...outcomes) =>
    agreements.filter(({ outcome }) => outcomes.includes(outcome)).length;

  return {
    code,
    configVersion,
    imported: count("imported"),
    skipped: count("skipped"),
    failed: count("failed", "conflict"),
    agreements,
  };
};

/**
 * Imports every legacy Agreement for one grant code, or none: a record that
 * cannot be mapped or rendered, or that conflicts with GAS, stops all writes.
 * Creates no events, publications or Payments.
 */
export const importLegacyAgreementsUseCase = async ({ code, importedBy }) => {
  const { configVersion } = config.legacyAgreementImport;
  const records = await fetchLegacyAgreements(code);
  const agreementDefinition = await loadAgreementDefinition({
    code,
    configVersion,
    resolution: "exact",
  });
  const results = await Promise.all(
    records.map((record) =>
      assess(record, { code, configVersion, agreementDefinition }),
    ),
  );
  const blocked = results.some(({ outcome }) =>
    ["failed", "conflict"].includes(outcome),
  );
  const ready = results.filter(({ outcome }) => outcome === "ready");

  if (!blocked && ready.length > 0) {
    await write(ready, {
      source: "farming-grants-agreements-api",
      importedAt: new Date().toISOString(),
      importedBy,
    });
  }

  const result = await report({
    code,
    configVersion,
    results,
    status: blocked ? "blocked" : "written",
  });

  logger.info(
    {
      event: {
        action: "legacy-agreement-import",
        outcome: blocked ? "failure" : "success",
        reason: `code=${code} imported=${result.imported} skipped=${result.skipped} failed=${result.failed} by=${importedBy}`,
      },
    },
    "Legacy agreement import completed",
  );

  return result;
};
