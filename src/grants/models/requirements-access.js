import Boom from "@hapi/boom";
import { asExpectedRefusal } from "../../common/expected-refusal.js";
import { ACCESS_FULL, ACCESS_HIDDEN } from "./claims-access.js";

// Requirements follow the Claims model: open until the grant names roles.
export { claimsAccessFor as requirementsAccessFor } from "./claims-access.js";

export const REQUIREMENTS_ACCESS_DENIED = "REQUIREMENTS_ACCESS_DENIED";

export const REQUIREMENTS_NOT_CONFIGURED = "REQUIREMENTS_NOT_CONFIGURED";

const denied = (message) => {
  const error = Boom.forbidden(message);
  error.output.payload.errorCode = REQUIREMENTS_ACCESS_DENIED;
  return asExpectedRefusal(error);
};

export const assertMayViewRequirements = (access) => {
  if (access === ACCESS_HIDDEN) {
    throw denied(
      "You do not have the required roles to view requirements for this grant",
    );
  }
};

export const mayChangeRequirements = (access) => access === ACCESS_FULL;

export const assertMayChangeRequirements = (access) => {
  if (!mayChangeRequirements(access)) {
    throw denied("You do not have the required roles to change requirements");
  }
};
