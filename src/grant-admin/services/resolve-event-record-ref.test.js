import { describe, expect, it } from "vitest";
import { config } from "../../common/config.js";
import { recordRefOf, resolveRecordRef } from "./resolve-event-record-ref.js";

describe("resolveRecordRef", () => {
  it.each([
    [
      "application.status.updated",
      { clientRef: "ref-1", grantCode: "woodland" },
    ],
    [
      "application.created and agreement events",
      { clientRef: "ref-1", code: "woodland" },
    ],
    ["case events", { caseRef: "ref-1", workflowCode: "woodland" }],
    ["a claim payment", { source: { clientRef: "ref-1", code: "woodland" } }],
  ])("reads the refs of %s", (_name, data) => {
    expect(resolveRecordRef(data)).toEqual({ ref: "ref-1", code: "woodland" });
  });

  it("takes the first rule that matches", () => {
    expect(
      resolveRecordRef({
        clientRef: "ref-1",
        grantCode: "grant",
        code: "code",
        caseRef: "case",
        workflowCode: "workflow",
      }),
    ).toEqual({ ref: "ref-1", code: "grant" });
  });

  it("keeps hyphenated refs and codes whole", () => {
    expect(
      resolveRecordRef({ clientRef: "a-b-c", code: "frps-private-beta" }),
    ).toEqual({ ref: "a-b-c", code: "frps-private-beta" });
  });

  it.each([
    ["a ref without a code", { clientRef: "ref-1" }],
    ["a grant-level event", { grantCode: "woodland" }],
    ["an agreement number only", { agreementNumber: "FPTT123" }],
    ["an empty ref", { clientRef: "", code: "woodland" }],
    ["no data", undefined],
  ])("finds nothing for %s", (_name, data) => {
    expect(resolveRecordRef(data)).toBeNull();
  });

  it("never reads inside a payload, answers or snapshot", () => {
    expect(
      resolveRecordRef({
        payload: { clientRef: "ref-1", code: "woodland" },
        answers: { clientRef: "ref-1", code: "woodland" },
        snapshot: { clientRef: "ref-1", code: "woodland" },
      }),
    ).toBeNull();
  });
});

describe("recordRefOf", () => {
  const aRow = (overrides = {}) => ({
    target: "arn:aws:sns:eu-west-2:000000000000:gas__sns__create_new_case_fifo",
    event: { data: { caseRef: "ref-1", workflowCode: "woodland" } },
    ...overrides,
  });

  it("reads the event's own data", () => {
    expect(recordRefOf(aRow())).toEqual({ ref: "ref-1", code: "woodland" });
  });

  it("reads an inbox row's, which has no target", () => {
    expect(recordRefOf(aRow({ target: undefined }))).toEqual({
      ref: "ref-1",
      code: "woodland",
    });
  });

  it("gives an audit row none", () => {
    expect(recordRefOf(aRow({ target: config.sns.auditTopicArn }))).toBeNull();
  });
});
