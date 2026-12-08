import Boom from "@hapi/boom";
import { saveEvents } from "../../events/index.js";
import { findByClientRefAndCode } from "../repositories/application.repository.js";
import { createAgreementCaseUpdatePublication } from "./agreement-case-update.helpers.js";

// Agreements kept the agreement as it was because its requirements are
// incomplete. Case Working learns the application's new status.
export const reportAgreementNotReadyUseCase = async (command, session) => {
  const { clientRef, code, eventData } = command;
  const application = await findByClientRefAndCode(
    { clientRef, code },
    session,
  );

  if (
    application.getDraftAgreement()?.agreementRef !== eventData.agreementNumber
  ) {
    throw Boom.conflict(
      `Agreement "${eventData.agreementNumber}" is not the draft agreement of application "${clientRef}"`,
    );
  }

  await saveEvents(
    [
      createAgreementCaseUpdatePublication({
        clientRef,
        code,
        application,
        agreementNumber: eventData.agreementNumber,
      }),
    ],
    session,
  );
};
