import { createHash } from "node:crypto";
import {
  PMC_0706_SECURITY,
  auditActions,
  auditEntities,
  auditStatus,
} from "../../events/audit-constants.js";
import { buildAuditEvent } from "../../events/with-audit.js";

const byCodeUnits = (a, b) => {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
};

// Keys in order, so the same values always hash the same.
const canonicalJson = (value) => {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .toSorted(byCodeUnits)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }

  return JSON.stringify(value);
};

// Values and notes may name people or places, so an audit holds their hashes,
// never the text. The audit leaves out what is absent.
export const contentHash = (value) =>
  value === null || value === undefined
    ? undefined
    : `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`;

const changedParamKeys = (before, after) =>
  [
    ...new Set([
      ...Object.keys(before?.parameterValues ?? {}),
      ...Object.keys(after?.parameterValues ?? {}),
    ]),
  ]
    .filter(
      (key) =>
        JSON.stringify(before?.parameterValues?.[key]) !==
        JSON.stringify(after?.parameterValues?.[key]),
    )
    .sort((a, b) => a.localeCompare(b));

const accountsOf = (agreement) => ({
  sbi: agreement?.identifiers?.sbi,
  frn: agreement?.identifiers?.frn,
  crn: agreement?.identifiers?.crn,
});

const splitDetails = (before, split) => ({
  sourceRequirementId: before.id,
  splitRequirementId: split.id,
  splitAction: split.included ? "tailor" : "remove",
  subjectRefCount: split.subjectRefs.length,
});

// For a split, the content compared is the new requirement's.
const requirementDetails = ({ before, after, split }) => {
  const changed = split ?? after;

  return {
    requirementId: after.id,
    templateCode: after.templateCode,
    templateConfigVersion: after.templateConfigVersion,
    previousRevision: before?.revision,
    newRevision: after.revision,
    previousStatus: before?.status,
    newStatus: changed.status,
    changedParamKeys: changedParamKeys(before, changed),
    beforeValuesHash: contentHash(before?.includedValues),
    afterValuesHash: contentHash(changed.includedValues),
    ...(split && splitDetails(before, split)),
  };
};

const auditOf = ({ action, command, agreement, details }) =>
  buildAuditEvent({
    entity: auditEntities.AGREEMENT,
    action,
    entityid: agreement?.agreementNumber ?? command.clientRef,
    details: {
      ...accountsOf(agreement),
      code: command.code,
      clientRef: command.clientRef,
      agreementNumber: agreement?.agreementNumber,
      hasNote: command.note !== undefined,
      actor: command.actor.name,
      ...details,
    },
    security: PMC_0706_SECURITY,
    segregationRef: `agreement-requirements-${command.code}-${command.clientRef}`,
  });

export const buildRequirementChangeAudit = ({ action, command, change }) => ({
  ...auditOf({
    action,
    command,
    agreement: change.agreement,
    details: {
      agreementVersion: change.agreement.version,
      changed: !change.unchanged,
      ...requirementDetails(change),
    },
  }),
  status: auditStatus.SUCCESS,
});

export const buildRequirementRefusalAudit = ({ action, command, error }) => ({
  ...auditOf({
    action,
    command,
    agreement: error.agreementNumber && {
      agreementNumber: error.agreementNumber,
    },
    details: {
      requirementId: command.requirementId,
      templateCode: command.templateCode,
      errorCode: error.output?.payload?.errorCode,
      statusCode: error.output?.statusCode,
      error: error.message,
    },
  }),
  status: auditStatus.FAILURE,
});

export const buildRequirementsViewAudit = (
  { code, clientRef, requirementId, caller },
  result,
) =>
  buildAuditEvent({
    entity: auditEntities.AGREEMENT,
    action: auditActions.VIEW_AGREEMENT_REQUIREMENTS,
    entityid: result?.agreement?.agreementNumber ?? clientRef,
    details: {
      caller,
      code,
      clientRef,
      agreementNumber: result?.agreement?.agreementNumber,
      requirementId,
    },
    security: PMC_0706_SECURITY,
    segregationRef: "admin-view-agreement-requirements",
  });
