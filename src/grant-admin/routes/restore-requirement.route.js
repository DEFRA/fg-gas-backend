import { constants } from "node:http2";
import { adminReadHeadersSchema } from "../schemas/actor-header.schema.js";
import {
  requirementParamsSchema,
  changeRequirementRequestSchema,
  requirementChangeResponseSchema,
} from "../schemas/requirements.schema.js";
import { callerOf } from "../services/request-caller.js";
import { requirementActorOf } from "../services/requirements-page.js";
import { changeRequirementUseCase } from "../use-cases/change-requirement.use-case.js";
import {
  buildRequirementChangeView,
  buildRequirementView,
} from "../view-models/build-requirements-view.js";
import { buildRequirementRefusalView } from "../view-models/requirement-refusal-view.js";

export const restoreRequirementRoute = {
  method: "POST",
  path: "/grant-admin/grants/{code}/applications/{clientRef}/requirements/{requirementId}/restore",
  options: {
    description: "Admin: restore a removed agreement requirement",
    tags: ["api"],
    validate: {
      params: requirementParamsSchema,
      headers: adminReadHeadersSchema,
      payload: changeRequirementRequestSchema,
    },
    response: { schema: requirementChangeResponseSchema },
  },
  async handler(request, h) {
    const result = await changeRequirementUseCase({
      change: "restore",
      params: request.params,
      payload: request.payload,
      actor: requirementActorOf(request),
      caller: callerOf(request),
      drawPage: buildRequirementView,
      buildRefusal: buildRequirementRefusalView,
    });

    return h
      .response(buildRequirementChangeView(result))
      .code(constants.HTTP_STATUS_OK);
  },
};
