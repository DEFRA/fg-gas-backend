import { adminReadHeadersSchema } from "../schemas/actor-header.schema.js";
import {
  requirementsResponseSchema,
  requirementsViewParamsSchema,
} from "../schemas/requirements.schema.js";
import { callerOf } from "../services/request-caller.js";
import { viewRequirementsPageUseCase } from "../use-cases/view-requirements-page.use-case.js";
import { buildRequirementsView } from "../view-models/build-requirements-view.js";

export const getRequirementsViewRoute = {
  method: "GET",
  path: "/grant-admin/grants/{code}/applications/{clientRef}/requirements/views/{grouping}/{show}",
  options: {
    description:
      "Admin: an application's agreement requirements, as one view shows them",
    tags: ["api"],
    validate: {
      params: requirementsViewParamsSchema,
      headers: adminReadHeadersSchema,
    },
    response: { schema: requirementsResponseSchema },
  },
  handler: async (request) => {
    const { code, clientRef, grouping, show } = request.params;

    return buildRequirementsView(
      await viewRequirementsPageUseCase({
        code,
        clientRef,
        caller: callerOf(request),
      }),
      { grouping, show },
    );
  },
};
