import { constants } from "node:http2";
import { adminReadHeadersSchema } from "../schemas/actor-header.schema.js";
import {
  requirementParamsSchema,
  editRequirementRequestSchema,
  requirementEditResponseSchema,
} from "../schemas/requirements.schema.js";
import { callerOf } from "../services/request-caller.js";
import { requirementActorOf } from "../services/requirements-page.js";
import { changeRequirementUseCase } from "../use-cases/change-requirement.use-case.js";
import {
  buildRequirementChangeView,
  buildRequirementView,
} from "../view-models/build-requirements-view.js";
import { buildRequirementRefusalView } from "../view-models/requirement-refusal-view.js";

export const editRequirementRoute = {
  method: "PUT",
  path: "/grant-admin/grants/{code}/applications/{clientRef}/requirements/{requirementId}",
  options: {
    description: "Admin: edit an agreement requirement's values",
    tags: ["api"],
    validate: {
      params: requirementParamsSchema,
      headers: adminReadHeadersSchema,
      payload: editRequirementRequestSchema,
    },
    response: { schema: requirementEditResponseSchema },
  },
  async handler(request, h) {
    const result = await changeRequirementUseCase({
      change: "edit",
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
