import {
  PMC_0706_SECURITY,
  auditActions,
  auditEntities,
} from "../../events/audit-constants.js";
import { auditedRead } from "../../events/audited-read.js";
import { buildAuditEvent } from "../../events/with-audit.js";
import { findSettingsOrClosed } from "./commit-grant-settings.js";
import { resolveGrantAdministration } from "./resolve-grant-administration.use-case.js";

export const getGrantSettingsUseCase = auditedRead(
  async (args) => {
    await resolveGrantAdministration(args);
    const settings = await findSettingsOrClosed(args.grantCode);
    return settings.toRepresentation();
  },
  ({ grantCode, caller }, result) =>
    buildAuditEvent({
      entity: auditEntities.GRANT,
      action: auditActions.VIEW_GRANT_SETTINGS,
      entityid: grantCode,
      details: { caller, ...(result && { settings: result }) },
      security: PMC_0706_SECURITY,
    }),
);
