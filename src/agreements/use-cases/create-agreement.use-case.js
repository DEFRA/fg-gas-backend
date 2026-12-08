import Boom from "@hapi/boom";
import { randomUUID } from "node:crypto";
import { isMongoDuplicateKeyError } from "../../common/mongo-errors.js";
import { saveEvents } from "../../events/index.js";
import { writeAuditEvent } from "../../events/write-audit-event.js";
import { withTransaction } from "../../common/with-transaction.js";
import {
  createAgreementCreatedReportingPublication,
  createAgreementStatusChangedReportingPublication,
} from "../events/agreement-reporting.event.js";
import { AgreementVersion } from "../models/agreement-version.js";
import {
  agreementsCollection,
  findAgreementBySourceIdentity,
  insertAgreementVersion,
  insertCurrentAgreement,
} from "../repositories/agreement.repository.js";
import { buildAgreementCreationAudit } from "../services/agreement-audit.js";
import { createAgreementPublications } from "../services/integrations/create-publications.js";
import { loadAgreementDefinition } from "./load-agreement-definition.js";
import { loadRequirementsDefinition } from "./load-requirements-definition.js";

const createAgreement = async (input) => {
  const { clientRef, code, currentConfigVersion } = input;
  const existingAgreement = await findAgreementBySourceIdentity({
    clientRef,
    code,
  });

  if (existingAgreement) {
    return existingAgreement;
  }

  const definition = await loadAgreementDefinition({
    code,
    configVersion: currentConfigVersion,
    resolution: "creation",
  });
  const execution = {
    correlationId: randomUUID(),
    executedAt: new Date().toISOString(),
  };
  const agreement = await definition.createAgreement({
    input,
    execution,
    requirementsDefinition: await loadRequirementsDefinition({
      code,
      configVersion: definition.configVersion,
      resolution: "exact",
    }),
  });

  return persistWithAgreementNumberRetry(definition, agreement);
};

const hasSourceIdentityKey = (error) =>
  Boolean(error.keyPattern?.code && error.keyPattern?.clientRef);

const hasAgreementNumberKey = (error) => Boolean(error.keyPattern?._id);

const mongoErrorDetail = (error) =>
  [error.errmsg, error.errorResponse, error.message].find(
    (value) => value && value !== "n/a",
  ) ?? "";

const hasAgreementNumberCollection = (error) =>
  mongoErrorDetail(error).includes(`${agreementsCollection} index: _id_`);

const isSourceIdentityConflict = (error) =>
  isMongoDuplicateKeyError(error) && hasSourceIdentityKey(error);

const isAgreementNumberConflict = (error) =>
  isMongoDuplicateKeyError(error) &&
  hasAgreementNumberKey(error) &&
  hasAgreementNumberCollection(error);

const persistAgreement = async (agreement) => {
  const agreementVersion = AgreementVersion.create({
    agreement,
    versionedAt: agreement.createdAt,
  });
  const outboundEvents = [
    ...createAgreementPublications(["lifecycle"], agreement),
    createAgreementCreatedReportingPublication(agreement),
    createAgreementStatusChangedReportingPublication(agreement),
  ];

  return withTransaction(async (session) => {
    await insertCurrentAgreement(agreement, session);
    await insertAgreementVersion(agreementVersion, session);
    await saveEvents(outboundEvents, session);
    await writeAuditEvent(buildAgreementCreationAudit(agreement), session);

    return agreement;
  });
};

// A drawn agreement number is only checked for uniqueness by the insert's
// _id constraint, so a collision is retried here with a freshly generated
// number rather than failing the create outright. Only persistence is
// retried - the creation Processes and calculator calls that built the rest
// of the Agreement already ran once and don't depend on the number.
const MAX_AGREEMENT_NUMBER_ATTEMPTS = 5;

const agreementNumberExhaustedError = (cause) =>
  Boom.badImplementation(
    `Could not generate a unique agreement number after ${MAX_AGREEMENT_NUMBER_ATTEMPTS} attempts`,
    cause,
  );

const persistWithAgreementNumberRetry = async (definition, agreement) => {
  let candidate = agreement;
  let lastConflict;

  for (let attempt = 1; attempt <= MAX_AGREEMENT_NUMBER_ATTEMPTS; attempt++) {
    try {
      return await persistAgreement(candidate);
    } catch (error) {
      if (!isAgreementNumberConflict(error)) {
        throw error;
      }

      lastConflict = error;
      candidate = candidate.withAgreementNumber(
        definition.generateAgreementNumber(),
      );
    }
  }

  throw agreementNumberExhaustedError(lastConflict);
};

// Owns the whole agreement creation operation so every caller shares identical
// behaviour: loading the agreement definition, building and persisting the
// Agreement with its version and durable publications, and collapsing concurrent
// duplicate requests onto the stored Agreement. The production message path and
// the QA test endpoint both map their own input into this single use case
// rather than reproducing the steps.
export const createAgreementUseCase = async (input) => {
  try {
    return await createAgreement(input);
  } catch (error) {
    if (!isSourceIdentityConflict(error)) {
      throw error;
    }

    const { clientRef, code } = input;
    return findAgreementBySourceIdentity({ clientRef, code });
  }
};
