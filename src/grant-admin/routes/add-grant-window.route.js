import Joi from "joi";
import { addGrantWindow } from "../../grants/services/grant-settings.service.js";
import { adminReadHeadersSchema } from "../schemas/actor-header.schema.js";
import { allowListParamsSchema } from "../schemas/allow-list-params.schema.js";
import { grantSettingsViewSchema } from "../schemas/grant-settings-view.schema.js";
import { revisionSchema } from "../schemas/revision.schema.js";
import { findOperatorRoles } from "../services/operator-roles.js";
import { callerOf } from "../services/request-caller.js";
import {
  safeFailAction,
  safeResponseFailAction,
} from "../services/safe-fail-action.js";

const LABEL = "Add grant window";
const CREATED = 201;

// Only the shape is checked here. What the name and dates must be is a rule of
// the grants module, which runs after access and the revision.
const text = Joi.string().strict().allow("");

export const addGrantWindowRoute = {
  method: "POST",
  path: "/grant-admin/grants/{code}/windows",
  options: {
    description: "Admin: add a window to a grant",
    tags: ["api"],
    validate: {
      params: allowListParamsSchema,
      headers: adminReadHeadersSchema,
      payload: Joi.object({
        name: text,
        opensAt: text,
        closesAt: text,
        revision: revisionSchema,
      }).unknown(false),
      failAction: safeFailAction(LABEL),
    },
    response: {
      schema: grantSettingsViewSchema,
      failAction: safeResponseFailAction(LABEL),
    },
  },
  handler: async (request, h) => {
    const { name, opensAt, closesAt, revision } = request.payload;
    const settings = await addGrantWindow({
      grantCode: request.params.code,
      name,
      opensAt,
      closesAt,
      revision,
      caller: callerOf(request),
      findUserRoles: findOperatorRoles,
    });
    return h.response(settings).code(CREATED);
  },
};
