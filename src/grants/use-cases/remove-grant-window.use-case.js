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
import { errorCodeOf } from "./grant-settings-error-code.js";
import { resolveGrantAdministration } from "./resolve-grant-administration.use-case.js";

// The audit event keeps the removed window, as removal is permanent.
const buildRemoveWindowAudit = (
  [{ grantCode, windowId, caller }],
  result,
  error,
) =>
  buildAuditEvent({
    entity: auditEntities.GRANT,
    action: auditActions.REMOVE_GRANT_WINDOW,
    entityid: grantCode,
    details: {
      caller,
      windowId,
      ...(error
        ? { errorCode: errorCodeOf(error) }
        : {
            removedWindow: result.removed,
            oldSettings: result.previous,
            newSettings: result.representation,
          }),
    },
    security: PMC_0706_SECURITY,
  });

const resolveWithAudit = withAudit(
  resolveGrantAdministration,
  (args, result, error) =>
    error ? buildRemoveWindowAudit(args, result, error) : null,
);
const removeWithAudit = withAudit(
  async ({ grantCode, windowId, revision }, session) => {
    const settings = await findSettingsOrClosed(grantCode, session);
    settings.checkRevision(revision);
    const previous = settings.toRepresentation();
    const removed = settings.windowRepresentation(windowId);
    settings.removeWindow(windowId);
    await commitGrantSettings(settings, revision, session);
    return { previous, removed, representation: settings.toRepresentation() };
  },
  buildRemoveWindowAudit,
);

export const removeGrantWindowUseCase = async (args) => {
  await resolveWithAudit(args);
  const result = await withTransaction((session) =>
    removeWithAudit(args, session),
  );
  if (!result) {
    throw Boom.internal("Grant window could not be removed");
  }
  return result.representation;
};
