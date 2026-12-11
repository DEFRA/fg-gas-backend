import { requirementsNotConfigured } from "../models/requirement-refusals.js";
import {
  inListOrder,
  toRequirementReadModel,
} from "../models/requirement-read-model.js";
import { findAgreementBySourceIdentity } from "../repositories/agreement.repository.js";
import { loadDefinitionForAgreement } from "../use-cases/load-agreement-definition.js";
import { loadRequirementsDefinition } from "../use-cases/load-requirements-definition.js";
import { wordRequirements } from "./word-requirements.js";

// The agreement, with the grant's requirements definition for its major. An
// application with no agreement yet is read against the grant's version.
export const readAgreementWithDefinition = async ({
  code,
  clientRef,
  configVersion,
}) => {
  const agreement = await findAgreementBySourceIdentity({ code, clientRef });
  const definition = await loadRequirementsDefinition({
    code,
    configVersion: agreement?.configVersion ?? configVersion,
    resolution: "same-major",
  });

  if (!definition) {
    throw requirementsNotConfigured(code);
  }

  return { agreement, definition };
};

export const agreementSummary = async (agreement) => {
  const agreementDefinition = await loadDefinitionForAgreement(agreement);

  return {
    agreementNumber: agreement.agreementNumber,
    state: agreement.state,
    requirementsEditable: agreementDefinition.isRequirementsEditable(
      agreement.state,
    ),
  };
};

// Each requirement is read against the template it was recorded from, in
// list order, beside how each reads.
export const readRequirementModels = async (
  agreement,
  { requirementsEditable },
  requirements,
) => {
  const entries = await wordRequirements(agreement.code, requirements);
  const worded = entries.map((entry) => entry.worded);
  const byId = new Map(entries.map((entry) => [entry.worded.id, entry]));

  return {
    worded,
    models: inListOrder(worded)
      .map(({ id }) => byId.get(id))
      .map(({ requirement, definition, template, worded: wording }) =>
        toRequirementReadModel(requirement, {
          worded: wording,
          template,
          requirements: agreement.requirementList,
          requirementsEditable,
          subjectNoun: definition.subjectNoun(
            agreement,
            requirement.subjectRefs,
          ),
        }),
      ),
  };
};
