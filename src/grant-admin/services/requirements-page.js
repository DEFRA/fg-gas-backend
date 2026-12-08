import {
  getAgreementRequirement,
  getAgreementRequirements,
  requirementErrorCodes,
} from "../../agreements/services/agreement-requirements.service.js";
import Boom from "@hapi/boom";
import { asExpectedRefusal } from "../../common/expected-refusal.js";
import { logger } from "../../common/logger.js";
import {
  getRequirementsPageContext,
  requireRequirementsChange,
  requirementsViewAuthority,
} from "../../grants/services/requirements-access.service.js";
import { decodeActor } from "./actor-header.js";
import { buildBanner } from "./build-banner.js";
import { prefetchOperatorRoles } from "./operator-roles.js";

// A template the grant offers but that can no longer be added is named, so
// Grant Ops can say which; any other is not one that can be added.
export const templateNotAddable = (templateCode, templateView) => {
  const error = Boom.notFound(
    `Requirement template "${templateCode}" cannot be added`,
  );
  Object.assign(error.output.payload, {
    errorCode: requirementErrorCodes.REQUIREMENT_TEMPLATE_NOT_ADDABLE,
    ...(templateView && { template: templateView }),
  });
  return asExpectedRefusal(error);
};

export const changesPageNotFound = (page) => {
  const error = Boom.notFound(`There is no page ${page} of changes`);
  error.output.payload.errorCode = "REQUIREMENT_CHANGES_PAGE_NOT_FOUND";
  return asExpectedRefusal(error);
};

// The operator a requirement change is recorded against.
export const requirementActorOf = (request) => ({
  id: request.headers["x-actor-id"],
  name: decodeActor(request.headers["x-actor"]),
});

// The roles lookup starts at once, beside the reads.
const readPageContext = async ({ code, clientRef }) => {
  const findHeldRoles = prefetchOperatorRoles();
  const context = await getRequirementsPageContext({
    code,
    clientRef,
    findHeldRoles,
  });

  return {
    access: context.access,
    mayChange: context.mayChange,
    availableTabs: context.availableTabs,
    configVersion: context.configVersion,
    banner: await buildBanner({
      page: context.requirementsPage,
      pageName: "requirements",
      applicationContext: context.applicationContext,
    }),
  };
};

export const readRequirementsWorkspace = async ({
  code,
  clientRef,
  caller,
}) => {
  const page = await readPageContext({ code, clientRef });
  const workspace = await getAgreementRequirements({
    code,
    clientRef,
    configVersion: page.configVersion,
    caller,
    authorise: requirementsViewAuthority(page.access),
  });

  return { ...page, workspace };
};

export const readRequirementDetail = async ({
  code,
  clientRef,
  requirementId,
  caller,
}) => {
  const page = await readPageContext({ code, clientRef });
  const detail = await getAgreementRequirement({
    code,
    clientRef,
    requirementId,
    configVersion: page.configVersion,
    caller,
    authorise: requirementsViewAuthority(page.access),
  });

  return { ...page, detail };
};

// Asked by Agreements before it changes anything, so a refusal is audited.
export const requirementChangeAuthority = ({ code, clientRef }) => {
  const findHeldRoles = prefetchOperatorRoles();

  return () => requireRequirementsChange({ code, clientRef, findHeldRoles });
};

// Refusals Grant Ops answers by showing the form again, as it now stands.
const REDRAWN_REFUSALS = new Set([
  requirementErrorCodes.REQUIREMENT_REVISION_CONFLICT,
  requirementErrorCodes.INVALID_REQUIREMENT_NOTE,
  requirementErrorCodes.INVALID_REQUIREMENT_PARAMETERS,
  requirementErrorCodes.INVALID_REQUIREMENT_SUBJECTS,
  requirementErrorCodes.INVALID_REQUIREMENT_TEMPLATE,
  requirementErrorCodes.INVALID_SPLIT_SUBJECTS,
  requirementErrorCodes.REQUIREMENT_NOT_EDITABLE,
  requirementErrorCodes.MANDATORY_REQUIREMENT_NOT_REMOVABLE,
  requirementErrorCodes.REQUIREMENT_ALREADY_EXISTS,
  requirementErrorCodes.REQUIREMENT_ALREADY_COVERED,
]);

const readPage = async (buildPage) => {
  try {
    return (await buildPage()) ?? undefined;
  } catch (pageError) {
    logger.warn(
      pageError,
      "The page for a refused requirement change could not be read",
    );
    return undefined;
  }
};

// A refusal is answered as Grant Ops shows it, with the page its form is drawn
// again from when it has one.
export const withRefusalPage = async (write, buildPage, buildRefusal) => {
  try {
    return await write();
  } catch (error) {
    const refusal = error.output?.payload;

    if (refusal?.errorCode) {
      const page = REDRAWN_REFUSALS.has(refusal.errorCode)
        ? await readPage(buildPage)
        : undefined;
      error.output.payload = buildRefusal(refusal, page);
    }
    throw error;
  }
};
