import { adminReadHeadersSchema } from "../schemas/actor-header.schema.js";
import {
  addRequirementParamsSchema,
  addRequirementResponseSchema,
} from "../schemas/requirements.schema.js";
import { callerOf } from "../services/request-caller.js";
import { templateNotAddable } from "../services/requirements-page.js";
import { viewRequirementsPageUseCase } from "../use-cases/view-requirements-page.use-case.js";
import { buildAddRequirementView } from "../view-models/build-requirements-view.js";
import { toNotAddableTemplateView } from "../view-models/requirement-refusal-view.js";

export const getAddRequirementRoute = {
  method: "GET",
  path: "/grant-admin/grants/{code}/applications/{clientRef}/requirements/add/{templateCode}",
  options: {
    description:
      "Admin: the form for adding one requirement to an application's agreement",
    tags: ["api"],
    validate: {
      params: addRequirementParamsSchema,
      headers: adminReadHeadersSchema,
    },
    response: { schema: addRequirementResponseSchema },
  },
  handler: async (request) => {
    const { code, clientRef, templateCode } = request.params;
    const page = await viewRequirementsPageUseCase({
      code,
      clientRef,
      caller: callerOf(request),
    });
    const view = buildAddRequirementView(page, templateCode);

    if (!view) {
      const template = page.workspace.notAddableTemplates.find(
        (candidate) => candidate.code === templateCode,
      );

      throw templateNotAddable(
        templateCode,
        template && toNotAddableTemplateView(template),
      );
    }

    return view;
  },
};
