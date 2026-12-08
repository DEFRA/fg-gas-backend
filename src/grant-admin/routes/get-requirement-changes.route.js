import { adminReadHeadersSchema } from "../schemas/actor-header.schema.js";
import {
  requirementChangesParamsSchema,
  requirementChangesResponseSchema,
} from "../schemas/requirements.schema.js";
import { callerOf } from "../services/request-caller.js";
import { changesPageNotFound } from "../services/requirements-page.js";
import { viewRequirementsPageUseCase } from "../use-cases/view-requirements-page.use-case.js";
import { buildRequirementChangesView } from "../view-models/build-requirements-view.js";

export const getRequirementChangesRoute = {
  method: "GET",
  path: "/grant-admin/grants/{code}/applications/{clientRef}/requirements/changes/{page}",
  options: {
    description:
      "Admin: one page of the changes to an application's agreement requirements",
    tags: ["api"],
    validate: {
      params: requirementChangesParamsSchema,
      headers: adminReadHeadersSchema,
    },
    response: { schema: requirementChangesResponseSchema },
  },
  handler: async (request) => {
    const { code, clientRef, page } = request.params;
    const view = buildRequirementChangesView(
      await viewRequirementsPageUseCase({
        code,
        clientRef,
        caller: callerOf(request),
      }),
      page,
    );

    if (!view) {
      throw changesPageNotFound(page);
    }

    return view;
  },
};
