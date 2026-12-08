import Boom from "@hapi/boom";
import { auditActions } from "../../events/audit-constants.js";
import { writeAuditEvent } from "../../events/write-audit-event.js";
import { isMongoDuplicateKeyError } from "../../common/mongo-errors.js";
import { withTransaction } from "../../common/with-transaction.js";
import { AgreementVersion } from "../models/agreement-version.js";
import {
  agreementNotFound,
  concurrentModification,
  requirementsNotConfigured,
} from "../models/requirement-refusals.js";
import {
  findAgreementBySourceIdentity,
  insertAgreementVersion,
  replaceCurrentAgreement,
} from "../repositories/agreement.repository.js";
import {
  buildRequirementChangeAudit,
  buildRequirementRefusalAudit,
} from "../services/requirement-audit.js";
import { pinnedDefinition } from "../services/word-requirements.js";
import { logger } from "../../common/logger.js";
import { loadDefinitionForAgreement } from "./load-agreement-definition.js";
import { loadRequirementsDefinition } from "./load-requirements-definition.js";

export const MAX_OUTER_ATTEMPTS = 3;

// Another write moved the agreement on between this one's read and its write.
// A refusal, so the transaction does not log it as a failure.
const agreementMovedOn = () =>
  Object.assign(Boom.conflict("The agreement moved on"), {
    agreementMovedOn: true,
  });

const loadAgreement = async ({ code, clientRef }, session) => {
  const agreement = await findAgreementBySourceIdentity(
    { code, clientRef },
    session,
  );

  if (!agreement) {
    throw agreementNotFound();
  }

  return agreement;
};

// A refusal is recorded outside the transaction, so it carries the agreement
// it was about.
const aboutAgreement = (error, agreement) =>
  Object.assign(error, { agreementNumber: agreement.agreementNumber });

const currentRequirementsDefinition = async (agreement) => {
  const definition = await loadRequirementsDefinition({
    code: agreement.code,
    configVersion: agreement.configVersion,
    resolution: "same-major",
  });

  if (!definition) {
    throw requirementsNotConfigured(agreement.code);
  }

  return definition;
};

const fenced = async (current, next, at, session) => {
  const { modifiedCount } = await replaceCurrentAgreement(
    next,
    current.version,
    session,
  );

  if (modifiedCount !== 1) {
    throw agreementMovedOn();
  }

  try {
    await insertAgreementVersion(
      AgreementVersion.create({ agreement: next, versionedAt: at }),
      session,
    );
  } catch (error) {
    throw isMongoDuplicateKeyError(error) ? agreementMovedOn() : error;
  }
};

const applyMutation = async (mutation, current, command) => {
  try {
    const lifecycle = await loadDefinitionForAgreement(current);
    return await current.changeRequirements(lifecycle, mutation.kind, {
      ...(await mutation.prepare(current, command)),
      definition: await currentRequirementsDefinition(current),
    });
  } catch (error) {
    throw aboutAgreement(error, current);
  }
};

const commitOnce = (mutation, command) =>
  withTransaction(async (session) => {
    const current = await loadAgreement(command, session);
    const at = new Date().toISOString();
    const change = await applyMutation(mutation, current, { ...command, at });

    if (!change.unchanged) {
      await fenced(current, change.agreement, at, session);
    }
    await writeAuditEvent(
      buildRequirementChangeAudit({
        action: mutation.auditAction,
        command,
        change,
      }),
      session,
    );

    return change;
  });

const commitWithRetry = async (mutation, command, attempt = 1) => {
  try {
    return await commitOnce(mutation, command);
  } catch (error) {
    if (!error.agreementMovedOn) {
      throw error;
    }
    if (attempt === MAX_OUTER_ATTEMPTS) {
      throw concurrentModification();
    }

    return commitWithRetry(mutation, command, attempt + 1);
  }
};

const recordRefusal = async (mutation, command, error) => {
  try {
    await writeAuditEvent(
      buildRequirementRefusalAudit({
        action: mutation.auditAction,
        command,
        error,
      }),
      null,
    );
  } catch (auditError) {
    logger.error(
      auditError,
      `Failed to record a refused requirement change for ${command.code} ${command.clientRef}`,
    );
  }
};

// The operator is authorised first, so a refusal is recorded like any other.
const commitRequirementMutation = (mutation) => async (command) => {
  try {
    await command.authorise();
    const change = await commitWithRetry(mutation, command);

    return mutation.answer(change);
  } catch (error) {
    await recordRefusal(mutation, command, error);
    throw error;
  }
};

const answerChange = (change) => ({ requirementId: change.after.id });

const withPinnedTemplate = async (agreement, command) => {
  const requirement = agreement.findRequirement(command.requirementId);
  const { template } = await pinnedDefinition(agreement.code, requirement);

  return { ...command, template };
};

const asGiven = async (_agreement, command) => command;

// An edit begun at an earlier revision is merged over the latest from the
// values it started from.
const withStartingPoint = async (agreement, command) => {
  const pinned = await withPinnedTemplate(agreement, command);
  const requirement = agreement.findRequirement(command.requirementId);

  return command.revision >= requirement.revision
    ? pinned
    : { ...pinned, startedFrom: requirement.valuesAt(command.revision) };
};

export const editAgreementRequirementUseCase = commitRequirementMutation({
  kind: "edit",
  auditAction: auditActions.EDIT_AGREEMENT_REQUIREMENT,
  prepare: withStartingPoint,
  answer: (change) => ({ ...answerChange(change), changed: !change.unchanged }),
});

export const addAgreementRequirementUseCase = commitRequirementMutation({
  kind: "add",
  auditAction: auditActions.ADD_AGREEMENT_REQUIREMENT,
  answer: answerChange,
  prepare: asGiven,
});

export const removeAgreementRequirementUseCase = commitRequirementMutation({
  kind: "remove",
  auditAction: auditActions.REMOVE_AGREEMENT_REQUIREMENT,
  answer: (change) => ({
    ...answerChange(change),
    ...(change.split && {
      removedRequirementId: change.split.id,
    }),
  }),
  prepare: asGiven,
});

export const restoreAgreementRequirementUseCase = commitRequirementMutation({
  kind: "restore",
  auditAction: auditActions.RESTORE_AGREEMENT_REQUIREMENT,
  answer: answerChange,
  prepare: asGiven,
});

export const splitAgreementRequirementUseCase = commitRequirementMutation({
  kind: "split",
  auditAction: auditActions.SPLIT_AGREEMENT_REQUIREMENT,
  prepare: withPinnedTemplate,
  answer: (change) => ({
    ...answerChange(change),
    splitRequirementId: change.split.id,
  }),
});
