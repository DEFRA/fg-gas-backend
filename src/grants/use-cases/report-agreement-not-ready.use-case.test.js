import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestApplication } from "../../../test/helpers/applications.js";
import { config } from "../../common/config.js";
import { saveEvents } from "../../events/index.js";
import { Agreement } from "../models/agreement.js";
import { findByClientRefAndCode } from "../repositories/application.repository.js";
import { reportAgreementNotReadyUseCase } from "./report-agreement-not-ready.use-case.js";

vi.mock("../repositories/application.repository.js");
vi.mock("../../events/index.js");

const applicationWith = (status) => {
  const application = createTestApplication({
    code: "test-grant",
    currentPhase: "PRE_AWARD",
    currentStage: "TAILOR_AGREEMENT",
    currentStatus: "AGREEMENT_NOT_READY",
  });
  application.addAgreement(
    Agreement.new({
      agreementRef: "AGREEMENT-1",
      date: "2026-12-01T10:00:00.000Z",
      status,
    }),
  );

  return application;
};

describe("reportAgreementNotReadyUseCase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["another agreement", "draft", "AGREEMENT-2"],
    ["an agreement no longer a draft", "offered", "AGREEMENT-1"],
  ])(
    "refuses a not-ready report of %s",
    async (_name, status, agreementNumber) => {
      findByClientRefAndCode.mockResolvedValue(applicationWith(status));

      await expect(
        reportAgreementNotReadyUseCase(
          {
            clientRef: "application-1",
            code: "test-grant",
            eventData: { agreementNumber },
          },
          {},
        ),
      ).rejects.toMatchObject({
        output: { statusCode: 409 },
        message: `Agreement "${agreementNumber}" is not the draft agreement of application "application-1"`,
      });
      expect(saveEvents).not.toHaveBeenCalled();
    },
  );

  it("tells Case Working the application's status, with the draft agreement", async () => {
    const application = createTestApplication({
      code: "test-grant",
      currentPhase: "PRE_AWARD",
      currentStage: "TAILOR_AGREEMENT",
      currentStatus: "AGREEMENT_NOT_READY",
    });
    application.addAgreement(
      Agreement.new({
        agreementRef: "AGREEMENT-1",
        date: "2026-12-01T10:00:00.000Z",
        status: "draft",
      }),
    );
    findByClientRefAndCode.mockResolvedValue(application);
    const session = {};

    await reportAgreementNotReadyUseCase(
      {
        clientRef: "application-1",
        code: "test-grant",
        eventData: { agreementNumber: "AGREEMENT-1" },
      },
      session,
    );

    expect(findByClientRefAndCode).toHaveBeenCalledWith(
      { clientRef: "application-1", code: "test-grant" },
      session,
    );
    expect(saveEvents).toHaveBeenCalledWith(
      [
        {
          target: config.sns.updateCaseStatusTopicArn,
          event: expect.objectContaining({
            data: expect.objectContaining({
              caseRef: "application-1",
              workflowCode: "test-grant",
              newStatus: "PRE_AWARD:TAILOR_AGREEMENT:AGREEMENT_NOT_READY",
              supplementaryData: expect.objectContaining({
                targetNode: "agreements",
                data: expect.objectContaining({
                  agreementRef: "AGREEMENT-1",
                  agreementStatus: "DRAFT",
                }),
              }),
            }),
          }),
        },
      ],
      session,
    );
  });
});
