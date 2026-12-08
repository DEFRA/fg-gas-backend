import Boom from "@hapi/boom";
import { MongoServerError } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../../common/logger.js";
import { saveEvents } from "../../events/index.js";
import { writeAuditEvent } from "../../events/write-audit-event.js";
import { withTransaction } from "../../common/with-transaction.js";
import { Agreement } from "../models/agreement.js";
import { AgreementLifecycle } from "../models/agreement-lifecycle.js";
import {
  findAgreementByNumber,
  findVersionByIdempotencyKey,
  insertAgreementVersion,
  replaceCurrentAgreement,
} from "../repositories/agreement.repository.js";
import { buildAgreementPageModel } from "../services/build-agreement-page-model.js";
import { executeAgreementActionUseCase } from "./execute-agreement-action.use-case.js";
import { loadCurrentAgreementActionContext } from "./load-current-agreement-action-context.js";
import { loadApplicantAgreementContext } from "./load-current-agreement-context.js";
import { loadAgreementForAction } from "./load-current-agreement.js";

vi.mock("../../common/logger.js");
vi.mock("../../events/index.js");
vi.mock("../../events/write-audit-event.js");
vi.mock("../../common/with-transaction.js");
vi.mock("../repositories/agreement.repository.js");
vi.mock("../services/build-agreement-page-model.js");
vi.mock("./load-current-agreement-action-context.js");
vi.mock("./load-current-agreement-context.js");
vi.mock("./load-current-agreement.js");

const options = {
  actionName: "accept",
  agreementNumber: "PMF900000001",
  values: { confirm: "confirmed" },
  ifMatch: '"PMF900000001:1:1.0.1"',
  idempotencyKey: "9ea924aa-45e9-43a7-888e-c25054ea658c",
  access: {
    source: "defra",
    code: "pigs-might-fly",
    sbi: "900000013",
  },
};
const offeredAgreementValues = {
  application: { whitePigsCount: 5 },
  startDate: "2026-08-01",
  endDate: "2027-07-31",
  parcels: [],
  actions: [
    {
      id: "action:1",
      code: "largeWhite",
      quantity: 5,
      unit: "head",
      totalAmountPence: 5000,
    },
  ],
  items: [],
  totalAmountPence: 5000,
  paymentSchedule: {
    instalments: [
      {
        id: "instalment:1",
        dueDate: "2026-11-06",
        totalAmountPence: 5000,
        lineItems: [{ actionId: "action:1", amountPence: 5000 }],
      },
    ],
  },
};
const agreement = new Agreement({
  agreementNumber: options.agreementNumber,
  version: 1,
  code: "pigs-might-fly",
  clientRef: "client",
  configVersion: "1.0.1",
  correlationId: "correlation",
  identifiers: { sbi: "900000013" },
  ...offeredAgreementValues,
  state: "offered",
  createdAt: "2026-07-17T10:00:00.000Z",
  updatedAt: "2026-07-17T10:00:00.000Z",
});
const action = {
  transition: { target: "accepted" },
  validate: vi.fn().mockReturnValue({ valid: true }),
};
const agreementDefinition = {
  executeAction: vi.fn(),
};

const transitionAgreement = (
  values = undefined,
  actionName = "accept",
  lifecycle = new AgreementLifecycle(),
) =>
  agreement.transition({
    lifecycle,
    actionName,
    transitionedAt: "2026-08-20T10:00:00.000Z",
    values,
  });
const session = {};

describe("executeAgreementActionUseCase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findAgreementByNumber.mockResolvedValue(agreement);
    loadAgreementForAction.mockResolvedValue(agreement);
    findVersionByIdempotencyKey.mockResolvedValue(null);
    loadCurrentAgreementActionContext.mockResolvedValue({
      action,
      agreement,
      agreementDefinition,
      etag: '"PMF900000001:1:1.0.1"',
    });
    loadApplicantAgreementContext.mockResolvedValue({
      agreement,
      etag: '"PMF900000001:1:1.0.1"',
    });
    agreementDefinition.executeAction.mockResolvedValue({
      agreement: transitionAgreement(),
      commitOperations: [],
    });
    replaceCurrentAgreement.mockResolvedValue({ modifiedCount: 1 });
    withTransaction.mockImplementation((callback) => callback(session));
    action.validate.mockReturnValue({ valid: true });
  });

  it("atomically replaces current Agreement, records Version and publications", async () => {
    await expect(executeAgreementActionUseCase(options)).resolves.toEqual({
      location: "/agreements/current",
    });
    expect(replaceCurrentAgreement).toHaveBeenCalledWith(
      expect.objectContaining({
        state: "accepted",
        version: 2,
        acceptedAt: expect.any(String),
      }),
      1,
      session,
    );
    expect(insertAgreementVersion).toHaveBeenCalledWith(
      expect.objectContaining({
        agreementNumber: options.agreementNumber,
        version: 2,
        actionExecution: {
          name: "accept",
          idempotencyKey: options.idempotencyKey,
        },
      }),
      session,
    );
    expect(saveEvents).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          event: expect.objectContaining({
            data: expect.objectContaining({
              agreementNumber: options.agreementNumber,
              version: 2,
              status: "accepted",
            }),
          }),
        }),
        expect.objectContaining({
          segregationRef: options.agreementNumber,
          event: expect.objectContaining({
            correlationId: agreement.correlationId,
            datetime: "2026-08-20T10:00:00.000Z",
            eventData: expect.objectContaining({
              eventType: "AGREEMENT_STATUS_CHANGED",
              agreementId: options.agreementNumber,
              agreementStatus: "accepted",
            }),
          }),
        }),
      ]),
      session,
    );
  });

  it("does not publish lifecycle for a data-only Agreement update", async () => {
    agreementDefinition.executeAction.mockResolvedValue({
      agreement: transitionAgreement(
        undefined,
        "amend",
        new AgreementLifecycle({
          create: { target: "offered" },
          states: { offered: { on: { amend: { target: "offered" } } } },
        }),
      ),
      commitOperations: [],
    });

    await executeAgreementActionUseCase(options);

    expect(saveEvents).toHaveBeenCalledWith([], session);
  });

  it("preserves every offered value in current state and its Version", async () => {
    await executeAgreementActionUseCase(options);

    const [accepted] = replaceCurrentAgreement.mock.calls[0];
    const [version] = insertAgreementVersion.mock.calls[0];

    expect(accepted).toMatchObject(offeredAgreementValues);
    expect(version.snapshot).toMatchObject(offeredAgreementValues);
    expect(version.snapshot).toEqual(accepted);
  });

  it("commits the complete Agreement values materialised by transition Processes", async () => {
    const agreementValues = {
      ...offeredAgreementValues,
      startDate: "2026-09-01",
      endDate: "2029-08-31",
    };
    agreementDefinition.executeAction.mockResolvedValue({
      agreement: transitionAgreement(agreementValues),
      commitOperations: [],
    });

    await executeAgreementActionUseCase(options);

    const [accepted] = replaceCurrentAgreement.mock.calls[0];
    const [version] = insertAgreementVersion.mock.calls[0];
    expect(accepted).toMatchObject(agreementValues);
    expect(version.snapshot).toEqual(accepted);
  });

  it("returns a completed idempotent action before running Processes", async () => {
    findVersionByIdempotencyKey.mockResolvedValue({
      actionExecution: { name: "accept" },
    });

    await expect(executeAgreementActionUseCase(options)).resolves.toEqual({
      location: "/agreements/current",
    });
    expect(agreementDefinition.executeAction).not.toHaveBeenCalled();
    expect(writeAuditEvent).not.toHaveBeenCalled();
  });

  it("rejects an idempotency key reused for another action without auditing", async () => {
    findVersionByIdempotencyKey.mockResolvedValue({
      actionExecution: { name: "withdraw" },
    });

    await expect(executeAgreementActionUseCase(options)).rejects.toMatchObject({
      output: { statusCode: 409 },
    });
    expect(writeAuditEvent).not.toHaveBeenCalled();
  });

  it("rejects stale ETags", async () => {
    await expect(
      executeAgreementActionUseCase({ ...options, ifMatch: '"stale"' }),
    ).rejects.toMatchObject({
      output: {
        statusCode: 412,
        headers: {
          location: "/agreements/current",
          etag: '"PMF900000001:1:1.0.1"',
        },
      },
    });
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failure",
        details: expect.objectContaining({
          state: "offered",
          version: 1,
          attemptedState: "accepted",
        }),
      }),
      null,
    );
  });

  it("logs audit write failures with Agreement and action context", async () => {
    writeAuditEvent.mockRejectedValueOnce(new Error("audit unavailable"));

    await expect(
      executeAgreementActionUseCase({ ...options, ifMatch: '"stale"' }),
    ).rejects.toMatchObject({ output: { statusCode: 412 } });

    expect(logger.error).toHaveBeenCalledWith(
      "Failed to record audit for Agreement PMF900000001 action accept: audit unavailable",
    );
  });

  it("rejects acceptance when a newer compatible config became active", async () => {
    loadCurrentAgreementActionContext.mockResolvedValue({
      action,
      agreement,
      agreementDefinition,
      etag: '"PMF900000001:1:1.0.2"',
    });

    await expect(executeAgreementActionUseCase(options)).rejects.toMatchObject({
      output: {
        statusCode: 412,
        headers: { etag: '"PMF900000001:1:1.0.2"' },
      },
    });
    expect(agreementDefinition.executeAction).not.toHaveBeenCalled();
  });

  it("rejects more than one Payment commit operation before writing", async () => {
    agreementDefinition.executeAction.mockResolvedValue({
      agreement: transitionAgreement(),
      commitOperations: [
        { type: "create-agreement-payment" },
        { type: "create-agreement-payment" },
      ],
    });

    await expect(executeAgreementActionUseCase(options)).rejects.toMatchObject({
      output: {
        statusCode: 500,
        payload: {
          message: "An internal server error occurred",
        },
      },
      message: "Agreement Action cannot create more than one Payment",
    });
    expect(withTransaction).not.toHaveBeenCalled();
    expect(replaceCurrentAgreement).not.toHaveBeenCalled();
    expect(insertAgreementVersion).not.toHaveBeenCalled();
    expect(saveEvents).not.toHaveBeenCalled();
  });

  it("writes nothing when transition candidate resolution fails", async () => {
    agreementDefinition.executeAction.mockRejectedValue(
      new Error("invalid transition candidate"),
    );

    await expect(executeAgreementActionUseCase(options)).rejects.toThrow(
      "invalid transition candidate",
    );
    expect(withTransaction).not.toHaveBeenCalled();
    expect(replaceCurrentAgreement).not.toHaveBeenCalled();
    expect(insertAgreementVersion).not.toHaveBeenCalled();
    expect(saveEvents).not.toHaveBeenCalled();
  });

  it("returns field errors applied to the configured validation page", async () => {
    action.validate.mockReturnValue({
      valid: false,
      page: "review",
      errors: [
        {
          name: "declaration",
          href: "#declaration",
          message: "Agree to the declaration",
        },
      ],
    });
    buildAgreementPageModel.mockResolvedValue({
      agreement: { agreementNumber: options.agreementNumber, version: 1 },
      page: { name: "review", title: "Review" },
      components: [
        {
          component: "checkboxes",
          name: "declaration",
          items: [{ value: "agreed", text: "I agree" }, { divider: "or" }],
        },
      ],
      actions: [],
    });

    await expect(
      executeAgreementActionUseCase({ ...options, values: {} }),
    ).resolves.toEqual({
      agreement: { agreementNumber: options.agreementNumber, version: 1 },
      page: { name: "review", title: "Review" },
      components: [
        {
          component: "checkboxes",
          name: "declaration",
          errorMessage: { text: "Agree to the declaration" },
          items: [
            { value: "agreed", text: "I agree", checked: false },
            { divider: "or" },
          ],
        },
      ],
      actions: [],
      values: {},
      errors: [{ href: "#declaration", text: "Agree to the declaration" }],
      etag: '"PMF900000001:1:1.0.1"',
    });
    expect(agreementDefinition.executeAction).not.toHaveBeenCalled();
    expect(withTransaction).not.toHaveBeenCalled();
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failure",
        details: expect.objectContaining({
          state: "offered",
          version: 1,
          attemptedState: "accepted",
        }),
      }),
      null,
    );
  });

  it("preserves array-valued checkbox selections by configured value", async () => {
    action.validate.mockReturnValue({
      valid: false,
      page: "preferences",
      errors: [
        {
          name: "contactMethods",
          href: "#contact-methods",
          message: "Choose the required contact method",
        },
      ],
    });
    buildAgreementPageModel.mockResolvedValue({
      agreement: { agreementNumber: options.agreementNumber, version: 1 },
      page: { name: "preferences", title: "Preferences" },
      components: [
        {
          component: "checkboxes",
          name: "contactMethods",
          items: [
            { value: "email", text: "Email" },
            { value: "post", text: "Post" },
            { value: "sms", text: "Text message" },
          ],
        },
      ],
      actions: [],
    });

    const result = await executeAgreementActionUseCase({
      ...options,
      values: { contactMethods: ["email", "sms"] },
    });

    expect(result.components[0].items).toEqual([
      { value: "email", text: "Email", checked: true },
      { value: "post", text: "Post", checked: false },
      { value: "sms", text: "Text message", checked: true },
    ]);
  });

  it("applies submitted values to matching form components", async () => {
    action.validate.mockReturnValue({
      valid: false,
      page: "details",
      errors: [
        {
          name: "reference",
          href: "#reference",
          message: "Enter a valid reference",
        },
      ],
    });
    buildAgreementPageModel.mockResolvedValue({
      agreement: { agreementNumber: options.agreementNumber, version: 1 },
      page: { name: "details", title: "Details" },
      components: [
        { component: "text-input", name: "reference" },
        { component: "text-input", name: "unsubmitted" },
      ],
      actions: [],
    });

    const result = await executeAgreementActionUseCase({
      ...options,
      values: { reference: "submitted-reference" },
    });

    expect(result.components).toEqual([
      {
        component: "text-input",
        name: "reference",
        value: "submitted-reference",
        errorMessage: { text: "Enter a valid reference" },
      },
      { component: "text-input", name: "unsubmitted" },
    ]);
  });

  it("applies submitted state and errors within the resolved component tree", async () => {
    action.validate.mockReturnValue({
      valid: false,
      page: "review",
      errors: [
        {
          name: "terms",
          href: "#terms",
          message: "Accept the terms",
        },
      ],
    });
    buildAgreementPageModel.mockResolvedValue({
      agreement: { agreementNumber: options.agreementNumber, version: 1 },
      page: { name: "review", title: "Review" },
      components: [
        {
          component: "fieldset",
          metadata: { name: "terms", value: "configured-metadata" },
          attributes: { value: "configured-attribute" },
          content: [
            {
              component: "checkboxes",
              name: "terms",
              items: [{ value: "accepted", text: "Accept" }],
            },
          ],
        },
      ],
      actions: [],
    });

    const result = await executeAgreementActionUseCase({
      ...options,
      values: {
        terms: "accepted",
        undefined: "submitted-undefined",
      },
    });

    expect(result.components[0].metadata).toEqual({
      name: "terms",
      value: "configured-metadata",
    });
    expect(result.components[0].attributes).toEqual({
      value: "configured-attribute",
    });
    expect(result.components[0].content[0]).toEqual({
      component: "checkboxes",
      name: "terms",
      errorMessage: { text: "Accept the terms" },
      items: [{ value: "accepted", text: "Accept", checked: true }],
    });
  });

  it("returns an idempotent result when the same action completes concurrently", async () => {
    findVersionByIdempotencyKey
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ actionExecution: { name: "accept" } });
    replaceCurrentAgreement.mockResolvedValue({ modifiedCount: 0 });

    await expect(executeAgreementActionUseCase(options)).resolves.toEqual({
      location: "/agreements/current",
    });
    expect(findAgreementByNumber).not.toHaveBeenCalled();
  });

  it("returns an idempotent result after a concurrent version conflict", async () => {
    findVersionByIdempotencyKey
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ actionExecution: { name: "accept" } });
    withTransaction.mockRejectedValue(
      new MongoServerError({
        message: "Duplicate key",
        code: 11000,
        keyPattern: { agreementNumber: 1, version: 1 },
      }),
    );

    await expect(executeAgreementActionUseCase(options)).resolves.toEqual({
      location: "/agreements/current",
    });
  });

  it("rejects a concurrent stale replacement", async () => {
    replaceCurrentAgreement.mockResolvedValue({ modifiedCount: 0 });

    await expect(executeAgreementActionUseCase(options)).rejects.toMatchObject({
      output: { statusCode: 412 },
    });
    expect(insertAgreementVersion).not.toHaveBeenCalled();
    expect(writeAuditEvent).not.toHaveBeenCalled();
  });

  it("returns not found when the Agreement disappears during conflict resolution", async () => {
    replaceCurrentAgreement.mockResolvedValue({ modifiedCount: 0 });
    findAgreementByNumber.mockResolvedValue(null);

    await expect(executeAgreementActionUseCase(options)).rejects.toMatchObject({
      output: {
        statusCode: 404,
        payload: { message: "Agreement not found" },
      },
    });
  });

  it("answers a lost race as stale, with the ETag the applicant may use", async () => {
    replaceCurrentAgreement.mockResolvedValue({ modifiedCount: 0 });

    await expect(executeAgreementActionUseCase(options)).rejects.toMatchObject({
      output: {
        statusCode: 412,
        headers: { etag: '"PMF900000001:1:1.0.1"' },
      },
    });
    expect(loadApplicantAgreementContext).toHaveBeenCalledWith({ agreement });
  });

  it("answers a lost race as not found when the applicant may no longer see the agreement", async () => {
    replaceCurrentAgreement.mockResolvedValue({ modifiedCount: 0 });
    loadApplicantAgreementContext.mockRejectedValue(
      Boom.notFound("Agreement not found"),
    );

    await expect(executeAgreementActionUseCase(options)).rejects.toMatchObject({
      output: {
        statusCode: 404,
        payload: { message: "Agreement not found" },
      },
    });
  });

  it("answers a lost race as stale without an ETag when it cannot be rebuilt", async () => {
    replaceCurrentAgreement.mockResolvedValue({ modifiedCount: 0 });
    loadApplicantAgreementContext.mockRejectedValue(new Error("no definition"));

    const error = await executeAgreementActionUseCase(options).catch(
      (thrown) => thrown,
    );

    expect(error.output.statusCode).toBe(412);
    expect(error.output.headers).not.toHaveProperty("etag");
  });
});
