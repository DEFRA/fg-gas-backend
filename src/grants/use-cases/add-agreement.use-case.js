import { auditActions, auditEntities } from "../../events/audit-constants.js";
import { config } from "../../common/config.js";
import { logger } from "../../common/logger.js";
import { saveEvents } from "../../events/index.js";
import { buildAuditEvent, withAudit } from "../../events/with-audit.js";
import { UpdateCaseStatusCommand } from "../commands/update-case-status.command.js";
import { Agreement } from "../models/agreement.js";
import {
  findByClientRefAndCode,
  update,
} from "../repositories/application.repository.js";

export const auditDataBuilder = (args) => {
  const {
    clientRef,
    code,
    eventData: { agreementNumber, date },
  } = args[0];
  return buildAuditEvent({
    entity: auditEntities.AGREEMENT,
    action: auditActions.ADD_AGREEMENT,
    entityid: agreementNumber,
    details: {
      clientRef,
      code,
      agreementDate: date,
    },
    segregationRef: `add-agreement-${agreementNumber}`,
  });
};

const addAgreement = async (command, session) => {
  const { clientRef, code, eventData } = command;
  const { agreementNumber, date, status } = eventData;

  logger.info(
    `Adding agreement ${agreementNumber} for application ${clientRef} with code ${code} on ${date}`,
  );

  const application = await findByClientRefAndCode(
    { clientRef, code },
    session,
  );
  const { currentPhase, currentStage } = application;

  const agreement = Agreement.new({
    agreementRef: agreementNumber,
    date,
    status,
  });

  // store the agreement on the application
  application.addAgreement(agreement);
  await update(application, session);

  logger.debug(
    `Application updated with agreement for ${clientRef} with code ${code}`,
  );

  const agreementData = application
    .getAgreementsData()
    .find((a) => a.agreementRef === agreementNumber);

  const statusCommand = new UpdateCaseStatusCommand({
    caseRef: clientRef,
    workflowCode: code,
    configVersion: application.currentConfigVersion,
    newStatus: application.getFullyQualifiedStatus(),
    phase: currentPhase,
    stage: currentStage,
    targetNode: "agreements",
    dataType: "ARRAY",
    key: "agreementRef",
    data: agreementData,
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

  logger.info(
    `Finished: Adding agreement ${agreementNumber} for application ${clientRef} with code ${code}`,
  );
};

export const addAgreementUseCase = withAudit(addAgreement, auditDataBuilder);
