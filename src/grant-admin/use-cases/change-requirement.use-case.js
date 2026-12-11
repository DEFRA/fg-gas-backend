import {
  addAgreementRequirement,
  editAgreementRequirement,
  removeAgreementRequirement,
  restoreAgreementRequirement,
  splitAgreementRequirement,
} from "../../agreements/services/agreement-requirements.service.js";
import {
  requirementChangeAuthority,
  withRefusalPage,
} from "../services/requirements-page.js";
import { viewRequirementPageUseCase } from "./view-requirement-page.use-case.js";
import { viewRequirementsPageUseCase } from "./view-requirements-page.use-case.js";

// Each change, and the page its form is drawn from again when it is refused:
// adding redraws the template's form, every other change its requirement's
// page.
const changes = {
  add: { write: addAgreementRequirement, page: viewRequirementsPageUseCase },
  edit: { write: editAgreementRequirement, page: viewRequirementPageUseCase },
  remove: {
    write: removeAgreementRequirement,
    page: viewRequirementPageUseCase,
  },
  restore: {
    write: restoreAgreementRequirement,
    page: viewRequirementPageUseCase,
  },
  split: { write: splitAgreementRequirement, page: viewRequirementPageUseCase },
};

// `drawPage` turns the page read into the body the page's own GET answers,
// and `buildRefusal` the refusal into what Grant Ops shows with that page.
export const changeRequirementUseCase = ({
  change,
  params,
  payload,
  actor,
  caller,
  drawPage,
  buildRefusal,
}) => {
  const { write, page } = changes[change];

  return withRefusalPage(
    () =>
      write({
        ...params,
        ...payload,
        actor,
        authorise: requirementChangeAuthority(params),
      }),
    async () => drawPage(await page({ ...params, caller }), payload),
    buildRefusal,
  );
};
