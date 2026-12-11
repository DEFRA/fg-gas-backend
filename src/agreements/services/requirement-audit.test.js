import Boom from "@hapi/boom";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildRequirementChangeAudit,
  buildRequirementRefusalAudit,
  buildRequirementsViewAudit,
  contentHash,
} from "./requirement-audit.js";
import { Requirement } from "../models/requirement.js";

const command = {
  code: "test-grant",
  clientRef: "client-1",
  requirementId: "requirement:1",
  actor: { id: "operator-1", name: "Test Operator" },
};

const requirement = new Requirement({
  id: "requirement:1",
  revision: 1,
  templateCode: "KEEP_TIDY",
  templateConfigVersion: "1.0.0",
  status: "complete",
  included: true,
  subjectRefs: ["action:1", "action:2"],
  parameterValues: { landName: "North field", width: 2 },
});

const agreement = {
  agreementNumber: "TEST900000001",
  version: 4,
  identifiers: { sbi: "900000001", frn: "1100000001", crn: "1100000002" },
};

describe("requirement audits", () => {
  it("hashes content as sha256 of its JSON, and nothing as absent", () => {
    const expected = createHash("sha256")
      .update(JSON.stringify("Keep tidy"))
      .digest("hex");

    expect(contentHash("Keep tidy")).toBe(`sha256:${expected}`);
    expect(contentHash(null)).toBeUndefined();
    expect(contentHash(undefined)).toBeUndefined();
  });

  it("hashes the same values the same, whatever order their keys are in", () => {
    const expected = createHash("sha256")
      .update('{"a":[{"x":1,"y":2}],"b":"two"}')
      .digest("hex");

    expect(contentHash({ b: "two", a: [{ y: 2, x: 1 }] })).toBe(
      `sha256:${expected}`,
    );
    expect(contentHash({ a: [{ x: 1, y: 2 }], b: "two" })).toBe(
      `sha256:${expected}`,
    );
  });

  it("records a change by the keys and hashes it changed", () => {
    const after = new Requirement({
      ...requirement,
      revision: 2,
      parameterValues: { landName: "South meadow", width: 2, depth: 1 },
    });

    const audit = buildRequirementChangeAudit({
      action: "EDIT_AGREEMENT_REQUIREMENT",
      command: { ...command, note: "Applicant asked" },
      change: { agreement, before: requirement, after },
    });

    expect(audit).toEqual({
      entities: [
        {
          entity: "AGREEMENT",
          action: "EDIT_AGREEMENT_REQUIREMENT",
          entityid: "TEST900000001",
        },
      ],
      accounts: { sbi: "900000001", frn: "1100000001", crn: "1100000002" },
      details: {
        code: "test-grant",
        clientRef: "client-1",
        agreementNumber: "TEST900000001",
        hasNote: true,
        actor: "Test Operator",
        agreementVersion: 4,
        changed: true,
        requirementId: "requirement:1",
        templateCode: "KEEP_TIDY",
        templateConfigVersion: "1.0.0",
        previousRevision: 1,
        newRevision: 2,
        previousStatus: "complete",
        newStatus: "complete",
        changedParamKeys: ["depth", "landName"],
        beforeValuesHash: contentHash({ landName: "North field", width: 2 }),
        afterValuesHash: contentHash({
          landName: "South meadow",
          width: 2,
          depth: 1,
        }),
      },
      security: { pmccode: "0706" },
      segregationRef: "agreement-requirements-test-grant-client-1",
      status: "success",
    });
    expect(JSON.stringify(audit)).not.toMatch(
      /North field|South meadow|Applicant asked/,
    );
  });

  it("records an added requirement as having no previous revision", () => {
    const { details } = buildRequirementChangeAudit({
      action: "ADD_AGREEMENT_REQUIREMENT",
      command,
      change: { agreement, after: requirement },
    });

    expect(details).toMatchObject({
      changedParamKeys: ["landName", "width"],
      hasNote: false,
    });
    expect(details.previousRevision).toBeUndefined();
    expect(details.previousStatus).toBeUndefined();
    expect(details.beforeValuesHash).toBeUndefined();
  });

  it("hashes the values of an excluded requirement as none", () => {
    const { details } = buildRequirementChangeAudit({
      action: "REMOVE_AGREEMENT_REQUIREMENT",
      command,
      change: {
        agreement,
        before: requirement,
        after: new Requirement({
          ...requirement,
          revision: 2,
          included: false,
        }),
      },
    });

    expect(details.afterValuesHash).toBeUndefined();
    expect(details.changedParamKeys).toEqual([]);
  });

  it("records a split by the new requirement's content", () => {
    const split = new Requirement({
      ...requirement,
      id: "requirement:5",
      subjectRefs: ["action:2"],
      parameterValues: { landName: "East field", width: 2 },
    });

    const { details } = buildRequirementChangeAudit({
      action: "SPLIT_AGREEMENT_REQUIREMENT",
      command,
      change: {
        agreement,
        before: requirement,
        after: new Requirement({
          ...requirement,
          revision: 2,
          subjectRefs: ["action:1"],
        }),
        split,
      },
    });

    expect(details).toMatchObject({
      requirementId: "requirement:1",
      changedParamKeys: ["landName"],
      afterValuesHash: contentHash({ landName: "East field", width: 2 }),
      sourceRequirementId: "requirement:1",
      splitRequirementId: "requirement:5",
      splitAction: "tailor",
      subjectRefCount: 1,
    });
  });

  it("records a refusal with its errorCode and status", () => {
    const error = Boom.conflict("Requirement is mandatory");
    error.output.payload.errorCode = "MANDATORY_REQUIREMENT_NOT_REMOVABLE";

    const audit = buildRequirementRefusalAudit({
      action: "REMOVE_AGREEMENT_REQUIREMENT",
      command,
      error,
    });

    expect(audit).toMatchObject({
      entities: [{ entityid: "client-1" }],
      status: "failure",
      details: {
        requirementId: "requirement:1",
        errorCode: "MANDATORY_REQUIREMENT_NOT_REMOVABLE",
        statusCode: 409,
        error: "Requirement is mandatory",
      },
    });
    expect(audit.details.agreementNumber).toBeUndefined();
    expect(audit.details.templateCode).toBeUndefined();
  });

  it("records a refusal that is not a Boom without a code", () => {
    const { details } = buildRequirementRefusalAudit({
      action: "ADD_AGREEMENT_REQUIREMENT",
      command: { ...command, requirementId: undefined, templateCode: "T1" },
      error: new Error("boom"),
    });

    expect(details.templateCode).toBe("T1");
    expect(details.requirementId).toBeUndefined();
    expect(details.errorCode).toBeUndefined();
    expect(details.statusCode).toBeUndefined();
  });

  it("records a view by the agreement it read, else the application", () => {
    const viewed = buildRequirementsViewAudit(
      { code: "test-grant", clientRef: "client-1", caller: "grant-ui" },
      { agreement: { agreementNumber: "TEST900000001" } },
    );
    const empty = buildRequirementsViewAudit(
      {
        code: "test-grant",
        clientRef: "client-1",
        requirementId: "requirement:2",
        caller: "grant-ui",
      },
      { agreement: null },
    );

    expect(viewed).toMatchObject({
      entities: [
        {
          action: "VIEW_AGREEMENT_REQUIREMENTS",
          entityid: "TEST900000001",
        },
      ],
      details: { agreementNumber: "TEST900000001" },
      segregationRef: "admin-view-agreement-requirements",
    });
    expect(viewed.details.requirementId).toBeUndefined();
    expect(empty).toMatchObject({
      entities: [{ entityid: "client-1" }],
      details: { requirementId: "requirement:2" },
    });
    expect(empty.details.agreementNumber).toBeUndefined();
  });
});
