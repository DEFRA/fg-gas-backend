import { getGrantWindow } from "../../grants/services/grant-settings.service.js";
import { adminReadHeadersSchema } from "../schemas/actor-header.schema.js";
import { grantWindowViewSchema } from "../schemas/grant-settings-view.schema.js";
import {
  safeFailAction,
  safeResponseFailAction,
} from "../services/safe-fail-action.js";
import { windowParamsSchema } from "../schemas/grant-window-params.schema.js";
import { windowArgsOf } from "../services/grant-window-args.js";

const LABEL = "Grant window";

export const getGrantWindowRoute = {
  method: "GET",
  path: "/grant-admin/grants/{code}/windows/{windowId}",
  options: {
    description: "Admin: view one window of a grant, with the revision",
    tags: ["api"],
    cache: { otherwise: "no-store" },
    validate: {
      params: windowParamsSchema,
      headers: adminReadHeadersSchema,
      failAction: safeFailAction(LABEL),
    },
    response: {
      schema: grantWindowViewSchema,
      failAction: safeResponseFailAction(LABEL),
    },
  },
  handler: (request) => getGrantWindow(windowArgsOf(request)),
};
