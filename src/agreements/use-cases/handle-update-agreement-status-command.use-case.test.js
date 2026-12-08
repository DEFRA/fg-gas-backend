import Boom from "@hapi/boom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../../common/logger.js";
import { saveEvents } from "../../events/index.js";
import { writeAuditEvent } from "../../events/write-audit-event.js";
import { IncompleteAgreementRequirementsError } from "../models/incomplete-agreement-requirements.error.js";
import { InvalidAgreementTransitionError } from "../models/invalid-agreement-transition.error.js";
import { findVersionByIdempotencyKey } from "../repositories/agreement.repository.js";
import { commitAgreementAction } from "./execute-agreement-action.use-case.js";
import { handleUpdateAgreementStatusCommandUseCase } from "./handle-update-agreement-status-command.use-case.js";
import { loadCurrentAgreementContext } from "./load-current-agreement-context.js";

vi.mock("../../events/write-audit-event.js");
vi.mock("../../events/index.js", async (importOriginal) => ({
  ...(await importOriginal()),
  saveEvents: vi.fn(),
}));
vi.mock("../repositories/agreement.repository.js");
vi.mock("./execute-agreement-action.use-case.js", async (importOriginal) => ({
  ...(await importOriginal()),
  commitAgreementAction: vi.fn(),
}));
vi.mock("./load-current-agreement-context.js");
vi.mock("../../common/logger.js");

const command = {
  id: "withdrawal-command-id",
  data: {
    agreementNumber: "PMF123456789",
    code: "pigs-might-fly",
    status: "withdrawn",
  },
};

const agreement = {
  agreementNumber: command.data.agreementNumber,
  code: "pigs-might-fly",
  configVersion: "1.1.0",
  correlationId: "agreement-correlation-id",
  state: "offered",
};

const incomplete = (agreementNumber) =>
  new IncompleteAgreementRequirementsError({
    agreementNumber,
    incompleteIds: ["requirement:2", "requirement:5"],
  });

const offerCommand = {
  ...command,
  id: "offer-command-id",
  data: { ...command.data, status: "offered", reportIfNotReady: true },
};

const draft = { ...agreement, clientRef: "client-ref-1", state: "draft" };

const notReadyDraft = (refusal = incomplete(draft.agreementNumber)) => {
  const agreementDefinition = {
    resolveActionForStatus: vi
      .fn()
      .mockReturnValue({ transition: { action: "offer" } }),
    executeAction: vi.fn().mockRejectedValue(refusal),
  };
  loadCurrentAgreementContext.mockResolvedValue({
    agreement: draft,
    agreementDefinition,
  });

  return agreementDefinition;
};

describe("handleUpdateAgreementStatusCommandUseCase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findVersionByIdempotencyKey.mockResolvedValue(null);
  });

  it("executes a non-Payment action using the command id", async () => {
    const action = { transition: { action: "withdraw" } };
    const next = {
      agreement: { ...agreement, state: "withdrawn" },
      commitOperations: [],
    };
    const agreementDefinition = {
      resolveActionForStatus: vi.fn().mockReturnValue(action),
      executeAction: vi.fn().mockResolvedValue(next),
    };
    loadCurrentAgreementContext.mockResolvedValue({
      agreement,
      agreementDefinition,
    });

    await handleUpdateAgreementStatusCommandUseCase(command);

    expect(agreementDefinition.resolveActionForStatus).toHaveBeenCalledWith({
      state: "offered",
      status: "withdrawn",
    });
    expect(agreementDefinition.executeAction).toHaveBeenCalledWith({
      agreement,
      actionName: "withdraw",
      values: {},
      execution: {
        correlationId: agreement.correlationId,
        executedAt: expect.any(String),
      },
    });
    expect(commitAgreementAction).toHaveBeenCalledWith({
      actionName: "withdraw",
      current: agreement,
      idempotencyKey: command.id,
      next,
    });
  });

  it("commits an acceptance Payment request without resolving Payments", async () => {
    const acceptCommand = {
      ...command,
      id: "acceptance-command-id",
      data: { ...command.data, status: "accepted" },
    };
    const next = {
      agreement: {
        ...agreement,
        configVersion: "1.2.0",
        state: "accepted",
      },
      commitOperations: [{ type: "create-agreement-payment" }],
    };
    const agreementDefinition = {
      resolveActionForStatus: vi.fn().mockReturnValue({
        transition: { action: "accept" },
      }),
      executeAction: vi.fn().mockResolvedValue(next),
    };
    loadCurrentAgreementContext.mockResolvedValue({
      agreement,
      agreementDefinition,
    });
    await handleUpdateAgreementStatusCommandUseCase(acceptCommand);

    expect(commitAgreementAction).toHaveBeenCalledWith({
      actionName: "accept",
      current: agreement,
      idempotencyKey: acceptCommand.id,
      next,
    });
  });

  it("completes a replay before resolving the terminal state", async () => {
    const completed = { snapshot: { ...agreement, state: "withdrawn" } };
    findVersionByIdempotencyKey.mockResolvedValue(completed);

    await expect(
      handleUpdateAgreementStatusCommandUseCase(command),
    ).resolves.toEqual(completed.snapshot);

    expect(loadCurrentAgreementContext).not.toHaveBeenCalled();
    expect(commitAgreementAction).not.toHaveBeenCalled();
    expect(writeAuditEvent).not.toHaveBeenCalled();
  });

  it("acknowledges an invalid transition without writing", async () => {
    const agreementDefinition = {
      resolveActionForStatus: vi.fn(() => {
        throw new InvalidAgreementTransitionError({
          from: "accepted",
          action: "transition to withdrawn",
          availableActions: [],
        });
      }),
    };
    loadCurrentAgreementContext.mockResolvedValue({
      agreement: { ...agreement, state: "accepted" },
      agreementDefinition,
    });

    await expect(
      handleUpdateAgreementStatusCommandUseCase(command),
    ).resolves.toBeUndefined();

    expect(commitAgreementAction).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failure",
        details: expect.objectContaining({
          state: "accepted",
          attemptedState: "withdrawn",
        }),
      }),
      null,
    );
  });

  it("holds an offer back while requirements are incomplete, without retry", async () => {
    notReadyDraft();

    await expect(
      handleUpdateAgreementStatusCommandUseCase(offerCommand),
    ).resolves.toBeUndefined();

    expect(commitAgreementAction).not.toHaveBeenCalled();
    expect(saveEvents).toHaveBeenCalledWith([
      expect.objectContaining({
        event: expect.objectContaining({
          type: "io.onsite.agreement.status.updated",
          data: expect.objectContaining({
            agreementNumber: draft.agreementNumber,
            clientRef: "client-ref-1",
            code: "pigs-might-fly",
            status: "draft",
          }),
        }),
      }),
    ]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        agreementNumber: draft.agreementNumber,
        clientRef: "client-ref-1",
        incompleteIds: ["requirement:2", "requirement:5"],
      }),
      expect.stringContaining("requirement:2, requirement:5"),
    );
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failure",
        details: expect.objectContaining({
          state: "draft",
          attemptedState: "offered",
          incompleteIds: ["requirement:2", "requirement:5"],
        }),
      }),
      null,
    );
  });

  it.each([
    ["withdrawn", {}],
    ["cancelled", {}],
    ["offered", {}],
    ["offered", { reportIfNotReady: false }],
  ])(
    "fails, never holding back, a command for %s that does not ask to wait for the requirements",
    async (status, intent) => {
      const refusal = incomplete(draft.agreementNumber);
      notReadyDraft(refusal);

      await expect(
        handleUpdateAgreementStatusCommandUseCase({
          ...command,
          data: { ...command.data, status, ...intent },
        }),
      ).rejects.toBe(refusal);

      expect(saveEvents).not.toHaveBeenCalled();
    },
  );

  it("acknowledges a lost concurrent transition without retry", async () => {
    const action = { transition: { action: "withdraw" } };
    const agreementDefinition = {
      resolveActionForStatus: vi.fn().mockReturnValue(action),
      executeAction: vi.fn().mockResolvedValue({
        agreement,
        commitOperations: [],
      }),
    };
    loadCurrentAgreementContext.mockResolvedValue({
      agreement,
      agreementDefinition,
    });
    const concurrencyLoss = Boom.preconditionFailed(
      "Agreement version is stale",
    );
    concurrencyLoss.data = { agreementActionConcurrencyLoss: true };
    commitAgreementAction.mockRejectedValue(concurrencyLoss);

    await expect(
      handleUpdateAgreementStatusCommandUseCase(command),
    ).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalled();
    expect(writeAuditEvent).not.toHaveBeenCalled();
  });

  it("rethrows infrastructure failures for retry", async () => {
    const error = new Error("Mongo unavailable");
    loadCurrentAgreementContext.mockRejectedValue(error);

    await expect(
      handleUpdateAgreementStatusCommandUseCase(command),
    ).rejects.toBe(error);
  });
});
