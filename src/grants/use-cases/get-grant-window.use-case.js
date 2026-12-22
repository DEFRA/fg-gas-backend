import {
  PMC_0706_SECURITY,
  auditActions,
  auditEntities,
} from "../../events/audit-constants.js";
import { auditedRead } from "../../events/audited-read.js";
import { buildAuditEvent } from "../../events/with-audit.js";
import { findSettingsOrClosed } from "./commit-grant-settings.js";
import { errorCodeOf } from "./grant-settings-error-code.js";
import { resolveGrantAdministration } from "./resolve-grant-administration.use-case.js";

export const getGrantWindowUseCase = auditedRead(
  async ({ grantCode, windowId, ...access }) => {
    await resolveGrantAdministration({ grantCode, ...access });
    const settings = await findSettingsOrClosed(grantCode);
    return {
      revision: settings.revision,
      window: settings.windowRepresentation(windowId),
    };
  },
  ({ grantCode, windowId, caller }, result, error) =>
    buildAuditEvent({
      entity: auditEntities.GRANT,
      action: auditActions.VIEW_GRANT_WINDOW,
      entityid: grantCode,
      details: {
        caller,
        windowId,
        ...(error
          ? { errorCode: errorCodeOf(error) }
          : { window: result.window }),
      },
      security: PMC_0706_SECURITY,
    }),
);
