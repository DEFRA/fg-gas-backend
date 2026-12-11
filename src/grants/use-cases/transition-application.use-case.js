import { config } from "../../common/config.js";
import { logger } from "../../common/logger.js";
import { saveEvents } from "../../events/index.js";
import { UpdateCaseStatusCommand } from "../commands/update-case-status.command.js";
import { createApplicationStatusReportingPublication } from "../events/application-status-reporting.event.js";
import { ApplicationStatus } from "../models/application.js";
import {
  findByClientRefAndCode,
  nextApplicationReportingSequence,
  update,
} from "../repositories/application.repository.js";
import { acceptAgreementUseCase } from "./accept-agreement.use-case.js";
import { addAgreementUseCase } from "./add-agreement.use-case.js";
import { applyAgreementTerminationUseCase } from "./apply-agreement-termination.use-case.js";
import { cancelAgreementUseCase } from "./cancel-agreement.use-case.js";
import { createAgreementCommandUseCase } from "./create-agreement-command.use-case.js";
import { createStatusTransitionUpdateUseCase } from "./create-status-transition-update.use-case.js";
import { reportAgreementNotReadyUseCase } from "./report-agreement-not-ready.use-case.js";
import { offerAgreementUseCase } from "./offer-agreement.use-case.js";
import { requestAgreementCancellationUseCase } from "./request-agreement-cancellation.use-case.js";
import { requestAgreementOfferUseCase } from "./request-agreement-offer.use-case.js";
import { requestAgreementTerminationUseCase } from "./request-agreement-termination.use-case.js";
import { withdrawAgreementUseCase } from "./withdraw-agreement.use-case.js";
import { withdrawApplicationUseCase } from "./withdraw-application.use-case.js";

const grantProcess = (handle, effects) => ({
  handle,
  setsStatus: null,
  tellsCw: false,
  onlyWhen: null,
  ...effects,
});

// What each process does beyond the move: a status it sets itself, and
// whether it tells CW the application's status.
const grantProcesses = {
  GENERATE_OFFER: grantProcess(createAgreementCommandUseCase),
  // The same command, named for grants whose agreements start as drafts.
  CREATE_DRAFT_AGREEMENT: grantProcess(createAgreementCommandUseCase),
  STORE_AGREEMENT_CASE: grantProcess(addAgreementUseCase, { tellsCw: true }),
  ACCEPT_AGREEMENT: grantProcess(acceptAgreementUseCase, { tellsCw: true }),
  CANCEL_AGREEMENT: grantProcess(cancelAgreementUseCase, { tellsCw: true }),
  REQUEST_APPLICATION_WITHDRAWAL: grantProcess(withdrawApplicationUseCase, {
    setsStatus: ApplicationStatus.Withdrawn,
    tellsCw: true,
    onlyWhen: "no agreement is drafted or on offer",
  }),
  REQUEST_AGREEMENT_CANCELLATION: grantProcess(
    requestAgreementCancellationUseCase,
  ),
  REQUEST_AGREEMENT_OFFER: grantProcess(requestAgreementOfferUseCase),
  REPORT_AGREEMENT_NOT_READY: grantProcess(reportAgreementNotReadyUseCase, {
    tellsCw: true,
  }),
  OFFER_AGREEMENT: grantProcess(offerAgreementUseCase, { tellsCw: true }),
  WITHDRAW_AGREEMENT: grantProcess(withdrawAgreementUseCase, {
    tellsCw: true,
  }),
  REQUEST_AGREEMENT_TERMINATION: grantProcess(
    requestAgreementTerminationUseCase,
  ),
  APPLY_AGREEMENT_TERMINATION: grantProcess(applyAgreementTerminationUseCase, {
    tellsCw: true,
  }),
};

// A process with no handler is skipped when a transition runs.
export const isGrantProcess = (processName) =>
  Object.hasOwn(grantProcesses, processName);

// Null for a process with no handler, which does nothing.
export const processEffectsOf = (processName) => {
  if (!isGrantProcess(processName)) {
    return null;
  }

  const { setsStatus, tellsCw, onlyWhen } = grantProcesses[processName];

  return { process: processName, setsStatus, tellsCw, onlyWhen };
};

const getHandlersForAllProcesses = (processes) => {
  if (!processes) {
    return [];
  }

  if (typeof processes === "string") {
    logger.warn("processes is type string");
    return [];
  }

  return processes
    .filter(isGrantProcess)
    .map((processName) => grantProcesses[processName].handle);
};

const enqueueCaseWorkingStatusUpdate = async (
  { application, previousPosition, newStatus },
  session,
) => {
  const statusCommand = new UpdateCaseStatusCommand({
    caseRef: application.clientRef,
    workflowCode: application.code,
    configVersion: application.currentConfigVersion,
    newStatus,
    phase: previousPosition.phase,
    stage: previousPosition.stage,
  });

  await saveEvents(
    [
      {
        event: statusCommand,
        target: config.sns.updateCaseStatusTopicArn,
      },
    ],
    session,
  );
};

const publishCaseWorkingUpdateIfRequested = async (
  requested,
  transition,
  session,
) => {
  if (requested) {
    await enqueueCaseWorkingStatusUpdate(transition, session);
  }
};

const runTransitionProcesses = async (handlers, context, session) => {
  for (const handler of handlers) {
    await handler(context, session);
  }
};

const transitionUserId = (context) => {
  const userId = context?.eventData?.userId;
  return typeof userId === "string" ? userId.trim() : undefined;
};

const reportApplicationStatusChange = async (
  { application, previousStatus, reload, userId },
  session,
) => {
  const { code, clientRef } = application;
  // A transition process can set the final status in this transaction.
  const saved = reload
    ? await findByClientRefAndCode({ code, clientRef }, session)
    : application;

  if (saved.currentStatus === previousStatus) {
    return;
  }

  const sequence = await nextApplicationReportingSequence(saved, session);
  const publication = createApplicationStatusReportingPublication({
    application: saved,
    userId,
    sequence,
  });
  await saveEvents([publication], session);
};

export const transitionApplicationUseCase = async (
  {
    application,
    grant,
    targetPosition,
    sideEffectContext,
    publishCaseWorkingStatusUpdate = false,
  },
  session,
) => {
  const { clientRef, code, currentConfigVersion } = application;
  const previousPosition = application.currentPosition();
  const move = application.moveTo(targetPosition, grant);

  if (!move.changed) {
    return;
  }

  await update(application, session);

  const publishStatusTransition = createStatusTransitionUpdateUseCase({
    clientRef,
    code,
    configVersion: currentConfigVersion,
    originalFullyQualifiedStatus: move.previous,
    newFullyQualifiedStatus: move.new,
  });
  await publishStatusTransition(session);

  await publishCaseWorkingUpdateIfRequested(
    publishCaseWorkingStatusUpdate,
    { application, previousPosition, newStatus: move.new },
    session,
  );

  const handlers = getHandlersForAllProcesses(move.processes);
  await runTransitionProcesses(handlers, sideEffectContext, session);

  await reportApplicationStatusChange(
    {
      application,
      previousStatus: previousPosition.status,
      reload: handlers.length > 0,
      userId: transitionUserId(sideEffectContext),
    },
    session,
  );
};
