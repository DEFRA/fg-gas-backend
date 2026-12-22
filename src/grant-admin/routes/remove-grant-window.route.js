import Joi from "joi";
import { removeGrantWindow } from "../../grants/services/grant-settings.service.js";
import { adminReadHeadersSchema } from "../schemas/actor-header.schema.js";
import { grantSettingsViewSchema } from "../schemas/grant-settings-view.schema.js";
import { revisionSchema } from "../schemas/revision.schema.js";
import {
  safeFailAction,
  safeResponseFailAction,
} from "../services/safe-fail-action.js";
import { windowParamsSchema } from "../schemas/grant-window-params.schema.js";
import { windowArgsOf } from "../services/grant-window-args.js";

const LABEL = "Grant window";

export const removeGrantWindowRoute = {
  method: "POST",
  path: "/grant-admin/grants/{code}/windows/{windowId}/remove",
  options: {
    description: "Admin: remove a window from a grant, whatever its status",
    tags: ["api"],
    validate: {
      params: windowParamsSchema,
      headers: adminReadHeadersSchema,
      payload: Joi.object({ revision: revisionSchema }).unknown(false),
      failAction: safeFailAction(LABEL),
    },
    response: {
      schema: grantSettingsViewSchema,
      failAction: safeResponseFailAction(LABEL),
    },
  },
  handler: (request) =>
    removeGrantWindow({
      ...windowArgsOf(request),
      revision: request.payload.revision,
    }),
};
