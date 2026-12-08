import { availableTabsFor } from "../models/application-tabs.js";
import Boom from "@hapi/boom";
import { loadEntitlementReferenceContext } from "../../agreements/use-cases/load-entitlement-reference-context.js";
import { decimalPlaces } from "../../common/decimal-places.js";
import { logger } from "../../common/logger.js";
import {
  needsResolution,
  resolveRefs,
  UnresolvedReferenceError,
} from "../../common/resolve-refs.js";
import { withTransaction } from "../../common/with-transaction.js";
import { auditActions, auditEntities } from "../../events/audit-constants.js";
import { buildAuditEvent, withAudit } from "../../events/with-audit.js";
import { EntitlementCreationRejection } from "../models/entitlement-template.js";
import { Entitlement } from "../models/entitlement.js";
import {
  findExistingEntitlements,
  insertEntitlement,
} from "../repositories/entitlement.repository.js";
import {
  pinnedVersionOf,
  resolveCurrentGrantUseCase,
} from "../use-cases/resolve-current-grant.use-case.js";
import {
  lockApplication,
  mapApplicationNotFound,
} from "./entitlement-application.js";
import {
  requireClaimsChange,
  requireClaimsView,
  requiredClaimsRoles,
} from "./claims-access.js";
import { toCreatedValues } from "./entitlement-audit-values.js";
import {
  entitlementNotFound,
  errorCodes,
  invalidClaimCode,
  invalidDataMessage,
  withErrorCode,
} from "./entitlement-errors.js";
import { toEntitlementDto } from "./map-entitlement.js";

export { updateEntitlement } from "./update-entitlement.js";

const retries = 1;

const retryReasons = {
  SLOT_TAKEN: "SLOT_TAKEN",
  CONFIG_CHANGED: "CONFIG_CHANGED",
};

class RetryCreation extends Error {
  constructor(reason) {
    super(`Entitlement creation abandoned: ${reason}`);
    this.reason = reason;
  }
}

const toCreationOption = (template, existing) => {
  const createdCount = existing.filter(
    (entitlement) => entitlement.claimCode === template.claimCode,
  ).length;

  return {
    claimCode: template.claimCode,
    name: template.name,
    description: template.description,
    materialised: template.materialised,
    fields: structuredClone(template.fields),
    maxEntitlements: template.maxEntitlements,
    availableAt: structuredClone(template.availableAt),
    help: structuredClone(template.help),
    claim: structuredClone(template.claim),
    createdCount,
    remainingCapacity: template.maxEntitlements - createdCount,
  };
};

const resolveEntitlements = async ({ code, clientRef }) => {
  const application = await mapApplicationNotFound({ code, clientRef });
  const { grant } = await resolveCurrentGrantUseCase(
    code,
    pinnedVersionOf(application),
  );
  const existing = await findExistingEntitlements(clientRef, code);
  const offerable = grant
    .findEntitlementTemplatesAvailableAt(application.currentPosition())
    .filter((template) => !template.materialised);

  return { application, grant, offerable, existing };
};

const overviewDto = ({ application, grant, offerable, existing }) => ({
  entitlements: existing.map(toEntitlementDto),
  creationOptions: offerable.map((template) =>
    toCreationOption(template, existing),
  ),
  applicationContext: application.referenceContext(),
  claimsPage: structuredClone(grant.pages?.claims),
  claimsRequiredRoles: requiredClaimsRoles(grant),
  availableTabs: availableTabsFor(grant),
});

const availableCreationTemplate = ({
  grant,
  application,
  claimCode,
  clientRef,
}) => {
  const template = grant.findEntitlementTemplate(claimCode);

  if (
    !template ||
    template.materialised ||
    !template.isAvailableAt(application.currentPosition())
  ) {
    throw Boom.notFound(
      `No entitlement available for claim code "${claimCode}" on application "${clientRef}"`,
    );
  }

  return template;
};

// What an operator may see of an application's Claims. Refused outright when
// the grant's required roles leave them none; otherwise `access` says whether
// they may also change anything.
export const getApplicationClaimsOverview = async ({
  code,
  clientRef,
  findHeldRoles,
}) => {
  const resolved = await resolveEntitlements({ code, clientRef });
  const access = await requireClaimsView(resolved.grant, findHeldRoles);

  return { ...overviewDto(resolved), access };
};

// Read to create an entitlement, so only an operator who may change Claims.
export const getEntitlementCreationDetails = async ({
  code,
  clientRef,
  claimCode,
  findHeldRoles,
}) => {
  const { application, grant, existing } = await resolveEntitlements({
    code,
    clientRef,
  });
  await requireClaimsChange(grant, findHeldRoles);

  const template = availableCreationTemplate({
    grant,
    application,
    claimCode,
    clientRef,
  });

  const option = toCreationOption(template, existing);

  if (option.createdCount >= template.maxEntitlements) {
    throw Boom.conflict(
      `Application "${clientRef}" already has ${option.createdCount} of ${template.maxEntitlements} entitlements for claim code "${claimCode}"`,
    );
  }

  return option;
};

export const getEntitlementTemplateDetails = async ({
  code,
  clientRef,
  entitlementId,
}) => {
  const { grant, existing } = await resolveEntitlements({ code, clientRef });
  const entitlement = existing.find((each) => each.id === entitlementId);

  if (!entitlement) {
    throw entitlementNotFound({ clientRef, entitlementId });
  }

  const template = grant.findEntitlementTemplate(entitlement.claimCode);

  if (!template) {
    throw invalidClaimCode({
      code,
      clientRef,
      claimCode: entitlement.claimCode,
      grant,
    });
  }

  return toCreationOption(template, existing);
};

const flattenData = (data) =>
  Object.fromEntries(
    Object.entries(data).map(([name, field]) => [name, field.value]),
  );

const fixedFields = (template) =>
  Object.entries(template.fields ?? {}).filter(([, field]) => !field.input);

const unresolvedField = (name, claimCode, reference) => {
  logger.warn(
    { claimCode, field: name, reference },
    `Entitlement field "${name}" could not be resolved`,
  );

  return withErrorCode(
    Boom.badData(
      `Entitlement data for claim code '${claimCode}' could not be resolved: field '${name}' requests data the application does not provide.`,
    ),
    errorCodes.ENTITLEMENT_DATA_UNRESOLVED,
  );
};

const unstorableDecimal = (name, claimCode, field) =>
  withErrorCode(
    Boom.badData(
      `Entitlement data for claim code '${claimCode}' could not be resolved: field '${name}' is not a number with at most ${field.decimalPlaces} decimal places.`,
    ),
    errorCodes.ENTITLEMENT_DATA_UNRESOLVED,
  );

// Decimals are stored as scaled integers, the form an input field is submitted
// in, so a fixed decimal taken from the application is scaled to match. One
// with more decimal places than the template allows is refused rather than
// rounded, so a capping value is never quietly changed.
const toStoredDecimal = (name, field, value, claimCode) => {
  if (!Number.isFinite(value) || decimalPlaces(value) > field.decimalPlaces) {
    throw unstorableDecimal(name, claimCode, field);
  }

  return Math.round(value * 10 ** field.decimalPlaces);
};

const toStoredValue = (name, field, value, claimCode) =>
  field.unitType === "decimal"
    ? toStoredDecimal(name, field, value, claimCode)
    : value;

const resolveFixedValue = async (name, field, context, claimCode) => {
  if (!needsResolution(field.value)) {
    return field.value;
  }

  try {
    return await resolveRefs(field.value, { context });
  } catch (error) {
    if (error instanceof UnresolvedReferenceError) {
      throw unresolvedField(name, claimCode, error.reference);
    }

    throw error;
  }
};

const resolveFixedField = async (name, field, context, claimCode) =>
  toStoredValue(
    name,
    field,
    await resolveFixedValue(name, field, context, claimCode),
    claimCode,
  );

const resolveFixedData = async ({
  template,
  application,
  code,
  clientRef,
  session,
}) => {
  const fields = fixedFields(template);

  if (fields.length === 0) {
    return {};
  }

  const valuesNeedResolution = fields.some(([, field]) =>
    needsResolution(field.value),
  );
  const referenceContext = valuesNeedResolution
    ? await loadEntitlementReferenceContext({ code, clientRef }, session)
    : {};
  const applicationContext = application.referenceContext();
  const context = {
    ...applicationContext,
    application: applicationContext,
    ...referenceContext,
  };

  return Object.fromEntries(
    await Promise.all(
      fields.map(async ([name, field]) => [
        name,
        await resolveFixedField(name, field, context, template.claimCode),
      ]),
    ),
  );
};

const rejectedCreation = ({ reason, template, command }) => {
  if (reason === EntitlementCreationRejection.INVALID_ENTITLEMENT_DATA) {
    return withErrorCode(
      Boom.badData(
        invalidDataMessage({
          template,
          data: command.data,
          claimCode: command.claimCode,
        }),
      ),
      errorCodes.INVALID_ENTITLEMENT_DATA,
    );
  }

  if (reason === EntitlementCreationRejection.CAPACITY_REACHED) {
    return withErrorCode(
      Boom.conflict(
        `Cannot create entitlement '${command.claimCode}'. Maximum instance limit of ${template.maxEntitlements} has been reached.`,
      ),
      errorCodes.ENTITLEMENT_LIMIT_EXCEEDED,
    );
  }

  return invalidClaimCode({ ...command, grant: command.grant });
};

const writeEntitlement = async ({ entitlement }, session) => {
  if ((await insertEntitlement(entitlement, session)) === false) {
    throw new RetryCreation(retryReasons.SLOT_TAKEN);
  }

  return entitlement;
};

const auditDataBuilder = (args, entitlement) => {
  if (!entitlement) {
    return null;
  }

  const { code, clientRef, claimCode, actor, template } = args[0];

  return buildAuditEvent({
    entity: auditEntities.ENTITLEMENT,
    action: auditActions.CREATE,
    entityid: entitlement.id,
    details: {
      code,
      clientRef,
      claimCode,
      name: template.name,
      actor: actor ?? null,
      ...toCreatedValues(template, entitlement),
    },
  });
};

const writeEntitlementWithAudit = withAudit(writeEntitlement, auditDataBuilder);

const entitlementCreationDecision = ({
  command,
  grant,
  application,
  existing,
}) => {
  const template = grant.findEntitlementTemplate(command.claimCode);

  if (!template) {
    throw invalidClaimCode({ ...command, grant });
  }

  const decision = template.assessEntitlementCreation(
    application.currentPosition(),
    existing,
    command.data,
  );

  if (!decision.allowed) {
    throw rejectedCreation({
      reason: decision.reason,
      template,
      command: { ...command, grant },
    });
  }

  return { template, decision };
};

const createInTransaction = async (
  { command, grant, pinnedVersion },
  session,
) => {
  const application = await lockApplication(command, session);

  if (pinnedVersionOf(application) !== pinnedVersion) {
    throw new RetryCreation(retryReasons.CONFIG_CHANGED);
  }

  const existing = await findExistingEntitlements(
    command.clientRef,
    command.code,
    session,
  );
  const { template, decision } = entitlementCreationDecision({
    command,
    grant,
    application,
    existing,
  });

  const entitlement = Entitlement.create({
    clientRef: command.clientRef,
    code: command.code,
    claimCode: command.claimCode,
    instanceNumber: decision.nextInstanceNumber,
    configVersion: application.currentConfigVersion,
    data: {
      ...flattenData(command.data),
      ...(await resolveFixedData({
        ...command,
        template,
        application,
        session,
      })),
    },
  });

  return writeEntitlementWithAudit(
    { entitlement, template, ...command },
    session,
  );
};

// A retry may resolve a different grant, so each attempt is checked against the
// one it is about to create under.
const createAttempt = async (command, findHeldRoles) => {
  const application = await mapApplicationNotFound(command);
  const pinnedVersion = pinnedVersionOf(application);
  const { grant } = await resolveCurrentGrantUseCase(
    command.code,
    pinnedVersion,
  );
  await requireClaimsChange(grant, findHeldRoles);

  return withTransaction((session) =>
    createInTransaction({ command, grant, pinnedVersion }, session),
  );
};

const exhausted = (error, command) => {
  if (error.reason === retryReasons.SLOT_TAKEN) {
    return withErrorCode(
      Boom.conflict(
        `Cannot create entitlement '${command.claimCode}'. Maximum instance limit has been reached.`,
      ),
      errorCodes.ENTITLEMENT_LIMIT_EXCEEDED,
    );
  }

  return withErrorCode(
    Boom.conflict(
      `Grant configuration for '${command.code}' changed while creating entitlement '${command.claimCode}'. Try again.`,
    ),
    errorCodes.CONFIGURATION_CHANGED,
  );
};

const retryCreation = async (command, remaining, findHeldRoles) => {
  try {
    return await createAttempt(command, findHeldRoles);
  } catch (error) {
    if (!(error instanceof RetryCreation)) {
      throw error;
    }

    if (remaining === 0) {
      throw exhausted(error, command);
    }

    return retryCreation(command, remaining - 1, findHeldRoles);
  }
};

export const createEntitlement = (command, findHeldRoles) =>
  retryCreation(command, retries, findHeldRoles);
