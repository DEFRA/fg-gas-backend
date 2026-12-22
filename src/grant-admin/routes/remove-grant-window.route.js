import Joi from "joi";
import {
  getGrantWindow,
  removeGrantWindow,
} from "../../grants/services/grant-settings.service.js";
import { adminReadHeadersSchema } from "../schemas/actor-header.schema.js";
import { allowListParamsSchema } from "../schemas/allow-list-params.schema.js";
import {
  grantSettingsViewSchema,
  grantWindowViewSchema,
} from "../schemas/grant-settings-view.schema.js";
import { revisionSchema } from "../schemas/revision.schema.js";
import { findOperatorRoles } from "../services/operator-roles.js";
import { callerOf } from "../services/request-caller.js";
import {
  safeFailAction,
  safeResponseFailAction,
} from "../services/safe-fail-action.js";

const LABEL = "Grant window";
const MAX_WINDOW_ID_LENGTH = 64;
const params = allowListParamsSchema.keys({
  windowId: Joi.string()
    .pattern(/^[a-z0-9-]+$/)
    .max(MAX_WINDOW_ID_LENGTH)
    .required()
    .label("windowId"),
});
const argsOf = (request) => ({
  grantCode: request.params.code,
  windowId: request.params.windowId,
  caller: callerOf(request),
  findUserRoles: findOperatorRoles,
});

export const getGrantWindowRoute = {
  method: "GET",
  path: "/grant-admin/grants/{code}/windows/{windowId}",
  options: {
    description: "Admin: view one window of a grant, with the revision",
    tags: ["api"],
    cache: { otherwise: "no-store" },
    validate: {
      params,
      headers: adminReadHeadersSchema,
      failAction: safeFailAction(LABEL),
    },
    response: {
      schema: grantWindowViewSchema,
      failAction: safeResponseFailAction(LABEL),
    },
  },
  handler: (request) => getGrantWindow(argsOf(request)),
};

export const removeGrantWindowRoute = {
  method: "POST",
  path: "/grant-admin/grants/{code}/windows/{windowId}/remove",
  options: {
    description: "Admin: remove a window from a grant, whatever its status",
    tags: ["api"],
    validate: {
      params,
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
      ...argsOf(request),
      revision: request.payload.revision,
    }),
};
