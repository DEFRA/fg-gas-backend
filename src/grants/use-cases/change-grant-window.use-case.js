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

// The audit event keeps the window as it was and as it is now, because a
// change to an open or ended window can change who can apply straight away.
const buildChangeWindowAudit = (
  [{ grantCode, windowId, caller }],
  result,
  error,
) =>
  buildAuditEvent({
    entity: auditEntities.GRANT,
    action: auditActions.CHANGE_GRANT_WINDOW,
    entityid: grantCode,
    details: {
      caller,
      windowId,
      ...(error
        ? { errorCode: errorCodeOf(error) }
        : {
            oldWindow: result.oldWindow,
            newWindow: result.newWindow,
            oldSettings: result.previous,
            newSettings: result.representation,
          }),
    },
    security: PMC_0706_SECURITY,
  });

const resolveWithAudit = withAudit(
  resolveGrantAdministration,
  (args, result, error) =>
    error ? buildChangeWindowAudit(args, result, error) : null,
);
const changeWithAudit = withAudit(
  async (
    { grantCode, windowId, name, opensAt, closesAt, revision },
    session,
  ) => {
    const settings = await findSettingsOrClosed(grantCode, session);
    settings.checkRevision(revision);
    const previous = settings.toRepresentation();
    const oldWindow = settings.windowRepresentation(windowId);
    settings.changeWindow(windowId, { name, opensAt, closesAt });
    await commitGrantSettings(settings, revision, session);
    return {
      previous,
      oldWindow,
      newWindow: settings.windowRepresentation(windowId),
      representation: settings.toRepresentation(),
    };
  },
  buildChangeWindowAudit,
);

export const changeGrantWindowUseCase = async (args) => {
  await resolveWithAudit(args);
  const result = await withTransaction((session) =>
    changeWithAudit(args, session),
  );
  if (!result) {
    throw Boom.internal("Grant window could not be changed");
  }
  return result.representation;
};
