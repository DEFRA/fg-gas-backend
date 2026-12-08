import { describe, expect, it } from "vitest";
import { withTraceParent } from "../../common/trace-parent.js";
import { AgreementServiceStatus } from "../models/agreement.js";
import { UpdateAgreementStatusCommand } from "./update-agreement-status.command.js";

describe("UpdateAgreementStatusCommand", () => {
  it("should create event", () => {
    const command = {
      clientRef: "application-123",
      code: "code-1",
      status: AgreementServiceStatus.Withdrawn,
      agreementNumber: "agreement-1234",
    };
    const event = withTraceParent(
      "trace-id-1",
      () => new UpdateAgreementStatusCommand(command),
    );

    expect(event).toEqual({
      id: expect.any(String),
      type: "cloud.defra.local.fg-gas-backend.agreement.status.update",
      source: "fg-gas-backend",
      specversion: "1.0",
      traceparent: "trace-id-1",
      time: expect.any(String),
      datacontenttype: "application/json",
      data: {
        clientRef: "application-123",
        code: "code-1",
        status: "withdrawn",
        agreementNumber: "agreement-1234",
      },
      messageGroupId: "application-123-code-1",
    });
  });

  it("asks to be reported as not ready while the agreement's requirements are incomplete", () => {
    const event = new UpdateAgreementStatusCommand({
      clientRef: "application-123",
      code: "code-1",
      status: AgreementServiceStatus.Offered,
      agreementNumber: "agreement-1234",
      reportIfNotReady: true,
    });

    expect(event.data).toEqual({
      clientRef: "application-123",
      code: "code-1",
      status: "offered",
      agreementNumber: "agreement-1234",
      reportIfNotReady: true,
    });
  });
});
