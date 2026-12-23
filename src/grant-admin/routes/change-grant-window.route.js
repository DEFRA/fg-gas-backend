import { changeGrantWindow } from "../../grants/services/grant-settings.service.js";
import { adminReadHeadersSchema } from "../schemas/actor-header.schema.js";
import { grantSettingsViewSchema } from "../schemas/grant-settings-view.schema.js";
import { windowParamsSchema } from "../schemas/grant-window-params.schema.js";
import { grantWindowPayloadSchema } from "../schemas/grant-window-payload.schema.js";
import { windowArgsOf } from "../services/grant-window-args.js";
import {
  safeFailAction,
  safeResponseFailAction,
} from "../services/safe-fail-action.js";

const LABEL = "Change grant window";

export const changeGrantWindowRoute = {
  method: "PUT",
  path: "/grant-admin/grants/{code}/windows/{windowId}",
  options: {
    description: "Admin: change a window of a grant, whatever its status",
    tags: ["api"],
    validate: {
      params: windowParamsSchema,
      headers: adminReadHeadersSchema,
      payload: grantWindowPayloadSchema,
      failAction: safeFailAction(LABEL),
    },
    response: {
      schema: grantSettingsViewSchema,
      failAction: safeResponseFailAction(LABEL),
    },
  },
  handler: (request) => {
    const { name, opensAt, closesAt, revision } = request.payload;
    return changeGrantWindow({
      ...windowArgsOf(request),
      name,
      opensAt,
      closesAt,
      revision,
    });
  },
};
