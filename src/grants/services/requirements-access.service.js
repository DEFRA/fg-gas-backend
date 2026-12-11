import Boom from "@hapi/boom";
import { asExpectedRefusal } from "../../common/expected-refusal.js";
import {
  REQUIREMENTS_NOT_CONFIGURED,
  assertMayChangeRequirements,
  assertMayViewRequirements,
  mayChangeRequirements,
  requirementsAccessFor,
} from "../models/requirements-access.js";
import {
  availableTabsFor,
  offersApplicationPage,
} from "../models/application-tabs.js";
import { ACCESS_FULL } from "../models/claims-access.js";
import {
  pinnedVersionOf,
  resolveCurrentGrantUseCase,
} from "../use-cases/resolve-current-grant.use-case.js";
import { mapApplicationNotFound } from "./entitlement-application.js";

const resolveAccess = async (grant, findHeldRoles) => {
  const requiredRoles = grant.requirements?.requiredRoles;

  return requiredRoles
    ? requirementsAccessFor(requiredRoles, await findHeldRoles())
    : ACCESS_FULL;
};

const requirementsNotConfigured = (code) => {
  const error = Boom.notFound(
    `Grant "${code}" configures no "requirements" page`,
  );
  error.output.payload.errorCode = REQUIREMENTS_NOT_CONFIGURED;
  return asExpectedRefusal(error);
};

const resolveRequirementsGrant = async ({ code, clientRef }) => {
  const application = await mapApplicationNotFound({ code, clientRef });
  const { grant } = await resolveCurrentGrantUseCase(
    code,
    pinnedVersionOf(application),
  );

  return { application, grant };
};

/**
 * What the requirements page needs from Grants: the banner it fills, the
 * operator's access, whether that access may change requirements, and the
 * tabs the application offers. Whether the operator
 * may view is asked by Agreements, through `requirementsViewAuthority`, so a
 * refused view is audited.
 */
export const getRequirementsPageContext = async ({
  code,
  clientRef,
  findHeldRoles,
}) => {
  const { application, grant } = await resolveRequirementsGrant({
    code,
    clientRef,
  });
  if (!offersApplicationPage(grant, "requirements")) {
    throw requirementsNotConfigured(code);
  }

  const access = await resolveAccess(grant, findHeldRoles);

  return {
    requirementsPage: structuredClone(grant.pages.requirements),
    applicationContext: application.referenceContext(),
    access,
    mayChange: mayChangeRequirements(access),
    availableTabs: availableTabsFor(grant),
    configVersion: grant.version,
  };
};

// Refuses an operator who may not see the grant's requirements.
export const requirementsViewAuthority = (access) => () =>
  assertMayViewRequirements(access);

// Refuses an operator who may only view, or not see, the grant's requirements.
export const requireRequirementsChange = async ({
  code,
  clientRef,
  findHeldRoles,
}) => {
  const { grant } = await resolveRequirementsGrant({ code, clientRef });
  assertMayChangeRequirements(await resolveAccess(grant, findHeldRoles));
};
