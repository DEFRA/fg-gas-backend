import { toEtag } from "./agreement-etag.js";
import { loadDefinitionForAgreement } from "./load-agreement-definition.js";
import {
  loadCurrentAgreement,
  loadCurrentAgreementByNumber,
} from "./load-current-agreement.js";

export const loadCurrentAgreementContext = async ({
  agreement: suppliedAgreement,
  agreementNumber,
  code,
  clientRef,
  sbi,
  session,
}) => {
  const agreement =
    suppliedAgreement ??
    (agreementNumber
      ? await loadCurrentAgreementByNumber({ agreementNumber, session })
      : await loadCurrentAgreement({ code, clientRef, sbi, session }));
  const agreementDefinition = await loadDefinitionForAgreement(agreement);

  return {
    agreement,
    agreementDefinition,
    etag: toEtag(agreement, agreementDefinition.configVersion),
  };
};

// The applicant is answered as if an agreement they may not see did not exist.
export const loadApplicantAgreementContext = async (options) => {
  const context = await loadCurrentAgreementContext(options);
  context.agreementDefinition.assertApplicantVisible(context.agreement.state);

  return context;
};
