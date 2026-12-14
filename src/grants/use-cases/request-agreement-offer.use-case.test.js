import { beforeEach, describe, expect, it, vi } from "vitest";
import { auditActions, auditEntities } from "../../events/audit-constants.js";
import { config } from "../../common/config.js";
import {
  canHandleInternalCommand,
  internalCommandTarget,
} from "../../common/internal-command-handlers.js";
import { writeAuditEvent } from "../../events/write-audit-event.js";
import {
  Agreement,
  AgreementHistoryEntry,
  AgreementServiceStatus,
  AgreementStatus,
} from "../models/agreement.js";
import { Application } from "../models/application.js";
import { findByClientRefAndCode } from "../repositories/application.repository.js";
import { saveEvents } from "../../events/index.js";
import { requestAgreementOfferUseCase } from "./request-agreement-offer.use-case.js";

vi.mock("../../common/internal-command-handlers.js", async () => {
  const actual = await vi.importActual(
    "../../common/internal-command-handlers.js",
  );
  return { ...actual, canHandleInternalCommand: vi.fn() };
});
vi.mock("../repositories/application.repository.js");
vi.mock("../../events/index.js");
vi.mock("../../events/write-audit-event.js");

const applicationWith = (latestStatus) =>
  new Application({
    currentPhase: "PRE_AWARD",
    currentStage: "REVIEW_OFFER",
    currentStatus: "AGREEMENT_DRAFTED",
    clientRef: "test-client-ref",
    code: "test-code",
    agreements: {
      "agreement-123": new Agreement({
        agreementRef: "agreement-123",
        latestStatus,
        updatedAt: "2024-01-01T12:00:00Z",
        history: [
          new AgreementHistoryEntry({
            agreementStatus: latestStatus,
            createdAt: "2024-01-01T12:00:00Z",
          }),
        ],
      }),
    },
    phases: [],
    replacementAllowed: false,
  });

const command = { clientRef: "test-client-ref", code: "test-code" };

describe("requestAgreementOfferUseCase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canHandleInternalCommand.mockResolvedValue(false);
  });

  it("asks Agreements to offer the drafted agreement, reported as not ready while its requirements are incomplete", async () => {
    findByClientRefAndCode.mockResolvedValue(
      applicationWith(AgreementStatus.Draft),
    );

    await requestAgreementOfferUseCase(command, {});

    expect(saveEvents).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          event: expect.objectContaining({
            data: expect.objectContaining({
              clientRef: "test-client-ref",
              code: "test-code",
              status: AgreementServiceStatus.Offered,
              agreementNumber: "agreement-123",
              reportIfNotReady: true,
            }),
          }),
          target: config.sns.updateAgreementStatusTopicArn,
        }),
      ],
      {},
    );
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        entities: [
          expect.objectContaining({
            entity: auditEntities.AGREEMENT,
            action: auditActions.REQUEST_AGREEMENT_OFFER,
            entityid: "agreement-123",
          }),
        ],
        details: {
          clientRef: "test-client-ref",
          code: "test-code",
          agreementNumber: "agreement-123",
        },
        segregationRef: "request-agreement-offer-agreement-123",
        status: "success",
      }),
      {},
    );
  });

  it("routes a GAS-managed agreement's offer to the internal handler", async () => {
    canHandleInternalCommand.mockResolvedValue(true);
    findByClientRefAndCode.mockResolvedValue(
      applicationWith(AgreementStatus.Draft),
    );

    await requestAgreementOfferUseCase(command, {});

    expect(saveEvents.mock.calls[0][0][0].target).toBe(internalCommandTarget);
  });

  it.each([
    [
      "the agreement is already offered",
      applicationWith(AgreementStatus.Offered),
    ],
    ["the application is not found", null],
  ])(
    "refuses, so the transition does not happen, when %s",
    async (_name, application) => {
      findByClientRefAndCode.mockResolvedValue(application);

      await expect(
        requestAgreementOfferUseCase(command, {}),
      ).rejects.toMatchObject({
        output: { statusCode: 409 },
        message:
          'Application "test-client-ref" has no draft agreement to offer',
      });

      expect(saveEvents).not.toHaveBeenCalled();
      expect(writeAuditEvent).not.toHaveBeenCalled();
    },
  );
});
