import Boom from "@hapi/boom";
import { withTransaction } from "../../common/with-transaction.js";
import {
  PMC_0706_SECURITY,
  auditActions,
  auditEntities,
} from "../../events/audit-constants.js";
import { buildAuditEvent, withAudit } from "../../events/with-audit.js";
import {
  commitGrantSettings,
  findSettingsOrClosed,
} from "./commit-grant-settings.js";
import { resolveGrantAdministration } from "./resolve-grant-administration.use-case.js";

const DOMAIN_ERROR_CODES = new Set([
  "GRANT_SETTINGS_VALIDATION_FAILED",
  "GRANT_SETTINGS_CHANGED",
]);
const errorCodes = { 403: "GRANT_ADMIN_ACCESS_DENIED", 404: "GRANT_NOT_FOUND" };
const errorCodeOf = (error) => {
  if (!Boom.isBoom(error)) {
    return "UNEXPECTED_FAILURE";
  }
  const { payload, statusCode } = error.output;
  return DOMAIN_ERROR_CODES.has(payload.errorCode)
    ? payload.errorCode
    : (errorCodes[statusCode] ?? "UNEXPECTED_FAILURE");
};

const buildSaveAudit = ([{ grantCode, caller }], result, error) =>
  buildAuditEvent({
    entity: auditEntities.GRANT,
    action: auditActions.SAVE_GRANT_SETTINGS,
    entityid: grantCode,
    details: {
      caller,
      ...(error
        ? {
            errorCode: errorCodeOf(error),
          }
        : { oldSettings: result.previous, newSettings: result.representation }),
    },
    security: PMC_0706_SECURITY,
  });

const resolveWithAudit = withAudit(
  resolveGrantAdministration,
  (args, result, error) => (error ? buildSaveAudit(args, result, error) : null),
);
const saveWithAudit = withAudit(
  async ({ grantCode, open, revision }, session) => {
    const settings = await findSettingsOrClosed(grantCode, session);
    settings.checkRevision(revision);
    const previous = settings.toRepresentation();
    settings.setOpen(open);
    await commitGrantSettings(settings, revision, session);
    return { previous, representation: settings.toRepresentation() };
  },
  buildSaveAudit,
);

export const saveGrantSettingsUseCase = async (args) => {
  await resolveWithAudit(args);
  const result = await withTransaction((session) =>
    saveWithAudit(args, session),
  );
  if (!result) {
    throw Boom.internal("Grant settings could not be saved");
  }
  return result.representation;
};
