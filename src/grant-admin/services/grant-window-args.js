import { findOperatorRoles } from "./operator-roles.js";
import { callerOf } from "./request-caller.js";

export const windowArgsOf = (request) => ({
  grantCode: request.params.code,
  windowId: request.params.windowId,
  caller: callerOf(request),
  findUserRoles: findOperatorRoles,
});
