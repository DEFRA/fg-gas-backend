import { auditedRead } from "../../events/audited-read.js";
import { findTemplateAddability } from "../models/requirement-addability.js";
import { categoriesFor } from "../models/requirement-read-model.js";
import { buildRequirementsViewAudit } from "../services/requirement-audit.js";
import {
  agreementSummary,
  readAgreementWithDefinition,
  readRequirementModels,
} from "../services/requirements-read.js";

const toAddableTemplate = (
  agreement,
  definition,
  { template, eligibleSubjectRefs },
) => ({
  code: template.code,
  referenceCode: template.referenceCode ?? null,
  title: template.title,
  description: template.description ?? null,
  scopeLevel: template.scope.level,
  eligibleSubjectRefs,
  subjectNoun: definition.subjectNoun(agreement, eligibleSubjectRefs),
  parameters: template.parameters,
  components: template.components,
  text: template.word(template.defaultValues()).text,
});

const templateAddability = async (agreement, definition, summary) => {
  if (!summary.requirementsEditable) {
    return { addableTemplates: [], notAddableTemplates: [] };
  }

  const { addable, notAddable } = await findTemplateAddability(
    agreement,
    definition,
  );

  return {
    addableTemplates: addable.map((addableTemplate) =>
      toAddableTemplate(agreement, definition, addableTemplate),
    ),
    notAddableTemplates: notAddable,
  };
};

// The operator is authorised inside the audited read, so a refused view is
// audited like any other. An application whose agreement is not yet created
// has an empty workspace.
const readRequirements = async ({
  code,
  clientRef,
  configVersion,
  authorise,
}) => {
  await authorise();
  const { agreement, definition } = await readAgreementWithDefinition({
    code,
    clientRef,
    configVersion,
  });

  if (!agreement) {
    return {
      agreement: null,
      categories: categoriesFor(definition.categories, []),
      subjectNoun: definition.sharedSubjectNoun(null, []),
      subjects: [],
      requirements: [],
      addableTemplates: [],
      notAddableTemplates: [],
      reasonComments: definition.reasonComments,
    };
  }

  const summary = await agreementSummary(agreement);
  const { worded, models } = await readRequirementModels(
    agreement,
    summary,
    agreement.requirementList,
  );

  return {
    agreement: summary,
    categories: categoriesFor(definition.categories, worded),
    subjectNoun: definition.sharedSubjectNoun(agreement, []),
    subjects: await definition.labelSubjects(agreement),
    requirements: models,
    ...(await templateAddability(agreement, definition, summary)),
    reasonComments: definition.reasonComments,
  };
};

export const getAgreementRequirementsUseCase = auditedRead(
  readRequirements,
  buildRequirementsViewAudit,
);
