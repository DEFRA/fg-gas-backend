import { constants } from "node:http2";
import { adminReadHeadersSchema } from "../schemas/actor-header.schema.js";
import {
  requirementsParamsSchema,
  addRequirementRequestSchema,
  requirementChangeResponseSchema,
} from "../schemas/requirements.schema.js";
import { callerOf } from "../services/request-caller.js";
import { requirementActorOf } from "../services/requirements-page.js";
import { changeRequirementUseCase } from "../use-cases/change-requirement.use-case.js";
import {
  buildAddRequirementView,
  buildRequirementChangeView,
} from "../view-models/build-requirements-view.js";
import { buildRequirementRefusalView } from "../view-models/requirement-refusal-view.js";

export const addRequirementRoute = {
  method: "POST",
  path: "/grant-admin/grants/{code}/applications/{clientRef}/requirements",
  options: {
    description: "Admin: add a requirement to an application's agreement",
    tags: ["api"],
    validate: {
      params: requirementsParamsSchema,
      headers: adminReadHeadersSchema,
      payload: addRequirementRequestSchema,
    },
    response: { schema: requirementChangeResponseSchema },
  },
  async handler(request, h) {
    const result = await changeRequirementUseCase({
      change: "add",
      params: request.params,
      payload: request.payload,
      actor: requirementActorOf(request),
      caller: callerOf(request),
      drawPage: (page, { templateCode }) =>
        buildAddRequirementView(page, templateCode),
      buildRefusal: buildRequirementRefusalView,
    });

    return h
      .response(buildRequirementChangeView(result))
      .code(constants.HTTP_STATUS_CREATED);
  },
};
