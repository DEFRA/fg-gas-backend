import {
  PMC_0706_SECURITY,
  auditActions,
  auditEntities,
} from "../../events/audit-constants.js";
import { auditedRead } from "../../events/audited-read.js";
import { buildAuditEvent } from "../../events/with-audit.js";
import { GrantAllowList } from "../models/grant-allow-list.js";
import { findByGrantCode } from "../repositories/grant-allow-list.repository.js";
import { findSettingsOrClosed } from "./commit-grant-settings.js";
import { resolveGrantAdministration } from "./resolve-grant-administration.use-case.js";

const getGrantAllowList = async (args) => {
  await resolveGrantAdministration(args);
  const { grantCode } = args;

  // Read first: a newer allow list under an older revision is refused on save,
  // the other way round would let a stale form through.
  const { revision } = await findSettingsOrClosed(grantCode);
  const allowList =
    (await findByGrantCode(grantCode)) ??
    GrantAllowList.unrestricted(grantCode);

  return { ...allowList.toJSON(), revision };
};

const buildGetGrantAllowListAudit = ({ grantCode, caller }, result) =>
  buildAuditEvent({
    entity: auditEntities.GRANT,
    action: auditActions.VIEW_ALLOW_LIST,
    entityid: grantCode,
    details: {
      caller,
      ...(result && {
        sbiCount: result.global.sbi.length,
        crnCount: result.global.crn.length,
        global: result.global,
      }),
    },
    security: PMC_0706_SECURITY,
  });

export const getGrantAllowListUseCase = auditedRead(
  getGrantAllowList,
  buildGetGrantAllowListAudit,
);
