import { logger } from "../../common/logger.js";
import { saveEvents } from "../../events/index.js";
import { IncompleteAgreementRequirementsError } from "../models/incomplete-agreement-requirements.error.js";
import { InvalidAgreementTransitionError } from "../models/invalid-agreement-transition.error.js";
import { findVersionByIdempotencyKey } from "../repositories/agreement.repository.js";
import { recordAgreementActionFailure } from "../services/agreement-audit.js";
import { createAgreementPublications } from "../services/integrations/create-publications.js";
import {
  commitAgreementAction,
  isAgreementActionConcurrencyLoss,
} from "./execute-agreement-action.use-case.js";
import { loadCurrentAgreementContext } from "./load-current-agreement-context.js";

const findCompleted = async ({ agreementNumber, status }, idempotencyKey) => {
  const version = await findVersionByIdempotencyKey(
    agreementNumber,
    idempotencyKey,
  );

  if (!version) {
    return null;
  }
  if (version.snapshot.state !== status) {
    logger.error(
      `Agreement status command ${idempotencyKey} was already used for state ${version.snapshot.state}`,
    );
    return version.snapshot;
  }
  return version.snapshot;
};

const executeStatusTransition = async ({
  command,
  agreement,
  definition,
  attempt,
}) => {
  const { status } = command.data;
  const actionName = definition.resolveActionForStatus({
    state: agreement.state,
    status,
  }).transition.action;
  attempt.actionName = actionName;
  const execution = {
    correlationId: agreement.correlationId,
    executedAt: new Date().toISOString(),
  };
  const next = await definition.executeAction({
    agreement,
    actionName,
    values: {},
    execution,
  });
  return commitAgreementAction({
    actionName,
    current: agreement,
    idempotencyKey: command.id,
    next,
  });
};

// The agreement stays as it is until its requirements are complete, and its
// unchanged status tells Grants it is not ready for the transition.
const reportNotReady = async (error, command, agreement) => {
  await saveEvents(createAgreementPublications(["lifecycle"], agreement));

  logger.warn(
    {
      event: { action: "agreement-not-ready" },
      agreementNumber: agreement.agreementNumber,
      clientRef: agreement.clientRef,
      incompleteIds: error.incompleteIds,
    },
    `Agreement ${agreement.agreementNumber} not ready to be ${command.data.status}: ${error.incompleteIds.length} incomplete requirements (${error.incompleteIds.join(", ")})`,
  );
};

// Only a command that asks for it is reported as not ready. Any
// other they refuse is a definition that shows the applicant an incomplete
// agreement, so it fails.
const isNotReady = (error, command) =>
  error instanceof IncompleteAgreementRequirementsError &&
  command.data.reportIfNotReady === true;

const reportRejectedTransition = async (error, command, agreement) => {
  if (isNotReady(error, command)) {
    await reportNotReady(error, command, agreement);
    return;
  }
  if (!(error instanceof InvalidAgreementTransitionError)) {
    throw error;
  }
  if (agreement.state === command.data.status) {
    logger.info(
      `Agreement ${agreement.agreementNumber} is already ${agreement.state}; status command ${command.id} changes nothing`,
    );
    return;
  }

  logger.error(
    error,
    `Rejected Agreement status ${command.data.status} for ${agreement.agreementNumber} in state ${agreement.state}`,
  );
};

const MAX_STATUS_ATTEMPTS = 3;

const recordFailure = (command, agreement, attempt, error) =>
  recordAgreementActionFailure({
    actionName: attempt.actionName,
    current: agreement,
    attempted: { state: attempt.state },
    error,
    idempotencyKey: command.id,
  });

// Another change to the agreement can win the version race. The command is
// then tried again against the agreement as it now is; once that keeps failing
// it is audited and fails the command, so it is retried and, in the end,
// dead-lettered.
const executeWithRetry = async (command) => {
  for (let attempt = 1; ; attempt++) {
    const { agreement, agreementDefinition } =
      await loadCurrentAgreementContext({
        agreementNumber: command.data.agreementNumber,
      });
    const tried = {
      actionName: command.data.status,
      state: command.data.status,
    };

    try {
      return await executeStatusTransition({
        command,
        agreement,
        definition: agreementDefinition,
        attempt: tried,
      });
    } catch (error) {
      if (
        !isAgreementActionConcurrencyLoss(error) ||
        attempt === MAX_STATUS_ATTEMPTS
      ) {
        await recordFailure(command, agreement, tried, error);
        return reportRejectedTransition(error, command, agreement);
      }
      logger.info(
        `Agreement status ${command.data.status} for ${agreement.agreementNumber} lost a concurrent update; retrying (attempt ${attempt})`,
      );
    }
  }
};

export const handleUpdateAgreementStatusCommandUseCase = async (command) => {
  const completed = await findCompleted(command.data, command.id);
  if (completed) {
    return completed;
  }

  return executeWithRetry(command);
};
