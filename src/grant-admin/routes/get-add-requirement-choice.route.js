import { adminReadHeadersSchema } from "../schemas/actor-header.schema.js";
import {
  addRequirementChoiceResponseSchema,
  requirementsParamsSchema,
} from "../schemas/requirements.schema.js";
import { callerOf } from "../services/request-caller.js";
import { viewRequirementsPageUseCase } from "../use-cases/view-requirements-page.use-case.js";
import { buildAddRequirementChoiceView } from "../view-models/build-requirements-view.js";

export const getAddRequirementChoiceRoute = {
  method: "GET",
  path: "/grant-admin/grants/{code}/applications/{clientRef}/requirements/add",
  options: {
    description:
      "Admin: the requirements that can be added to an application's agreement",
    tags: ["api"],
    validate: {
      params: requirementsParamsSchema,
      headers: adminReadHeadersSchema,
    },
    response: { schema: addRequirementChoiceResponseSchema },
  },
  handler: async (request) =>
    buildAddRequirementChoiceView(
      await viewRequirementsPageUseCase({
        ...request.params,
        caller: callerOf(request),
      }),
    ),
};
