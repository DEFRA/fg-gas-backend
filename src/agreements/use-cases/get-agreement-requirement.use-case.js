import { auditedRead } from "../../events/audited-read.js";
import { agreementNotFound } from "../models/requirement-refusals.js";
import { buildRequirementsViewAudit } from "../services/requirement-audit.js";
import {
  agreementSummary,
  readAgreementWithDefinition,
  readRequirementModels,
} from "../services/requirements-read.js";
import { pinnedDefinition } from "../services/word-requirements.js";

const toTemplateDetail = (template) => ({
  parameters: template.parameters,
  components: template.components,
});

// One requirement beside the template it was recorded from, at that version,
// so its form shows the parameters its values were checked against. The
// operator is authorised inside the audited read.
const readRequirement = async ({
  code,
  clientRef,
  requirementId,
  configVersion,
  authorise,
}) => {
  await authorise();
  const { agreement, definition: latest } = await readAgreementWithDefinition({
    code,
    clientRef,
    configVersion,
  });

  if (!agreement) {
    throw agreementNotFound();
  }

  const requirement = agreement.findRequirement(requirementId);
  const { definition, template } = await pinnedDefinition(code, requirement);
  const summary = await agreementSummary(agreement);
  const {
    models: [readModel],
  } = await readRequirementModels(agreement, summary, [requirement]);

  return {
    agreement: summary,
    subjects: await definition.labelSubjects(agreement),
    requirement: {
      ...readModel,
      missingParameterKeys: template.missingFields(requirement.parameterValues),
    },
    templateDefinition: toTemplateDetail(template),
    reasonComments: latest.reasonComments,
  };
};

export const getAgreementRequirementUseCase = auditedRead(
  readRequirement,
  buildRequirementsViewAudit,
);
