import { adminReadHeadersSchema } from "../schemas/actor-header.schema.js";
import {
  requirementParamsSchema,
  requirementResponseSchema,
} from "../schemas/requirements.schema.js";
import { callerOf } from "../services/request-caller.js";
import { viewRequirementPageUseCase } from "../use-cases/view-requirement-page.use-case.js";
import { buildRequirementView } from "../view-models/build-requirements-view.js";

export const getRequirementRoute = {
  method: "GET",
  path: "/grant-admin/grants/{code}/applications/{clientRef}/requirements/{requirementId}",
  options: {
    description: "Admin: one agreement requirement and its template",
    tags: ["api"],
    validate: {
      params: requirementParamsSchema,
      headers: adminReadHeadersSchema,
    },
    response: { schema: requirementResponseSchema },
  },
  handler: async (request) =>
    buildRequirementView(
      await viewRequirementPageUseCase({
        ...request.params,
        caller: callerOf(request),
      }),
    ),
};
