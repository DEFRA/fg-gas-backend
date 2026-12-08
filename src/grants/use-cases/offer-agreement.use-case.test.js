import { describe, expect, it, vi } from "vitest";
import { auditActions, auditEntities } from "../../events/audit-constants.js";
import { writeAuditEvent } from "../../events/write-audit-event.js";
import {
  Agreement,
  AgreementHistoryEntry,
  AgreementStatus as Status,
} from "../models/agreement.js";
import {
  Application,
  ApplicationPhase,
  ApplicationStage,
  ApplicationStatus,
} from "../models/application.js";
import {
  findByClientRefAndCode,
  update,
} from "../repositories/application.repository.js";
import { saveEvents } from "../../events/index.js";
import { offerAgreementUseCase } from "./offer-agreement.use-case.js";

vi.mock("../services/apply-event-status-change.service.js");
vi.mock("../repositories/application.repository.js");
vi.mock("../../common/with-transaction.js");
vi.mock("../../events/index.js");
vi.mock("../../events/write-audit-event.js");

const draftApplication = (agreement) =>
  new Application({
    currentPhase: ApplicationPhase.PreAward,
    currentStage: ApplicationStage.Assessment,
    currentStatus: ApplicationStatus.Review,
    clientRef: "test-client-ref",
    code: "test-code",
    agreements: { "agreement-123": agreement },
    phases: [],
    replacementAllowed: false,
  });

describe("offer agreement use case", () => {
  it("offers a drafted agreement and tells Caseworking", async () => {
    const agreement = new Agreement({
      agreementRef: "agreement-123",
      latestStatus: Status.Draft,
      history: [
        new AgreementHistoryEntry({
          agreementStatus: Status.Draft,
          createdAt: "2024-01-01T12:00:00Z",
        }),
      ],
    });
    const session = {};
    const command = {
      clientRef: "test-client-ref",
      code: "test-code",
      source: "AS",
      eventData: {
        agreementNumber: "agreement-123",
        date: "2024-03-01T00:00:00Z",
      },
    };

    findByClientRefAndCode.mockResolvedValueOnce(draftApplication(agreement));
    writeAuditEvent.mockResolvedValue(undefined);

    await offerAgreementUseCase(command, session);

    expect(update).toHaveBeenCalledTimes(1);
    expect(agreement.latestStatus).toBe(Status.Offered);
    expect(agreement.history.at(-1)).toEqual(
      new AgreementHistoryEntry({
        agreementStatus: Status.Offered,
        createdAt: "2024-03-01T00:00:00Z",
      }),
    );
    expect(saveEvents).toHaveBeenCalledTimes(1);
    expect(saveEvents.mock.calls[0][0]).toHaveLength(1);
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        entities: [
          expect.objectContaining({
            entity: auditEntities.AGREEMENT,
            action: auditActions.OFFER_AGREEMENT,
            entityid: "agreement-123",
          }),
        ],
        details: {
          clientRef: "test-client-ref",
          code: "test-code",
          eventData: command.eventData,
        },
        segregationRef: "offer-agreement-agreement-123",
        status: "success",
      }),
      session,
    );
  });
});
