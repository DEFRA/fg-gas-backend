import Boom from "@hapi/boom";
import { MongoServerError } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../../common/logger.js";
import { withTransaction } from "../../common/with-transaction.js";
import { writeAuditEvent } from "../../events/write-audit-event.js";
import { Agreement } from "../models/agreement.js";
import { ChangeReason } from "../models/requirement-definitions/change-reason.js";
import { RequirementTemplate } from "../models/requirement-definitions/requirement-template.js";
import { RequirementsDefinition } from "../models/requirement-definitions/requirements-definition.js";
import { Requirement } from "../models/requirement.js";
import { agreementNotEditable } from "../models/requirement-refusals.js";
import {
  findAgreementBySourceIdentity,
  insertAgreementVersion,
  replaceCurrentAgreement,
} from "../repositories/agreement.repository.js";
import { loadDefinitionForAgreement } from "./load-agreement-definition.js";
import {
  loadPinnedRequirementsDefinition,
  loadRequirementsDefinition,
} from "./load-requirements-definition.js";
import {
  MAX_OUTER_ATTEMPTS,
  addAgreementRequirementUseCase,
  editAgreementRequirementUseCase,
  removeAgreementRequirementUseCase,
  restoreAgreementRequirementUseCase,
  splitAgreementRequirementUseCase,
} from "./mutate-agreement-requirement.use-case.js";

vi.mock("../../common/logger.js");
vi.mock("../../common/with-transaction.js");
vi.mock("../../events/write-audit-event.js");
vi.mock("../repositories/agreement.repository.js");
vi.mock("./load-agreement-definition.js");
vi.mock("./load-requirements-definition.js");

const requirementOf = (overrides) =>
  Requirement.fromDocument({
    id: "requirement:1",
    revision: 1,
    templateCode: "KEEP_TIDY",
    templateConfigVersion: "1.0.0",
    subjectRefs: [],
    origin: "seeded",
    mandatory: false,
    allowMultiple: false,
    editable: true,
    included: true,
    status: "complete",
    parameterValues: { landName: "North field" },
    lastModifiedBy: null,
    lastModifiedAt: null,
    changeHistory: [],
    ...overrides,
  });

const template = new RequirementTemplate({
  code: "KEEP_TIDY",
  parameters: { landName: { type: "text", required: true } },
  components: [{ component: "paragraph", text: "Keep {{landName}} tidy" }],
});

const agreementWith = (requirements) =>
  new Agreement({
    agreementNumber: "TEST900000001",
    version: 3,
    code: "test-grant",
    clientRef: "client-1",
    configVersion: "1.0.0",
    correlationId: "correlation-1",
    identifiers: { sbi: "900000001" },
    application: {},
    startDate: "2026-08-01",
    endDate: "2027-07-31",
    parcels: [],
    actions: [
      { id: "action:1", code: "HEDGE", quantity: 1, unit: "m" },
      { id: "action:2", code: "HEDGE", quantity: 2, unit: "m" },
    ],
    items: [],
    totalAmountPence: 0,
    requirements,
    state: "draft",
    createdAt: "2026-07-17T10:00:00.000Z",
    updatedAt: "2026-07-17T10:00:00.000Z",
  });

const commandOf = (overrides) => ({
  code: "test-grant",
  clientRef: "client-1",
  requirementId: "requirement:1",
  revision: 1,
  actor: { id: "operator-1", name: "Test Operator" },
  authorise: vi.fn().mockResolvedValue(undefined),
  ...overrides,
});

const agreementDefinition = {
  assertRequirementsEditable: vi.fn(),
  assertRequirementsCompleteIn: vi.fn(),
};

const auditOf = (call = 0) => writeAuditEvent.mock.calls[call][0];

const notFound = (errorCode) => ({
  output: { statusCode: 404, payload: { errorCode } },
});

describe("mutating an agreement requirement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    agreementDefinition.assertRequirementsEditable.mockReset();
    withTransaction.mockImplementation((fn) => fn("session"));
    findAgreementBySourceIdentity.mockResolvedValue(
      agreementWith([requirementOf()]),
    );
    replaceCurrentAgreement.mockResolvedValue({ modifiedCount: 1 });
    insertAgreementVersion.mockResolvedValue(undefined);
    loadDefinitionForAgreement.mockResolvedValue(agreementDefinition);
    loadRequirementsDefinition.mockResolvedValue({
      findTemplate: () => template,
      reasonFor: () => new ChangeReason(),
    });
    loadPinnedRequirementsDefinition.mockResolvedValue({
      findTemplate: () => template,
    });
  });

  it("authorises the operator before reading the agreement", async () => {
    let allow;
    const authorise = vi.fn(
      () =>
        new Promise((resolve) => {
          allow = resolve;
        }),
    );

    const pending = removeAgreementRequirementUseCase(commandOf({ authorise }));
    await new Promise((resolve) => setImmediate(resolve));

    expect(findAgreementBySourceIdentity).not.toHaveBeenCalled();

    allow();
    await pending;

    expect(findAgreementBySourceIdentity).toHaveBeenCalledWith(
      { code: "test-grant", clientRef: "client-1" },
      "session",
    );
  });

  it("audits a refused operator as a failure, outside any transaction", async () => {
    const forbidden = Boom.forbidden("No access");

    await expect(
      removeAgreementRequirementUseCase(
        commandOf({ authorise: vi.fn().mockRejectedValue(forbidden) }),
      ),
    ).rejects.toBe(forbidden);

    expect(withTransaction).not.toHaveBeenCalled();
    expect(writeAuditEvent).toHaveBeenCalledTimes(1);
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failure",
        entities: [expect.objectContaining({ entityid: "client-1" })],
      }),
      null,
    );
  });

  it("still answers the refusal when its audit cannot be written", async () => {
    findAgreementBySourceIdentity.mockResolvedValue(null);
    writeAuditEvent.mockRejectedValue(new Error("SNS down"));

    await expect(
      removeAgreementRequirementUseCase(commandOf()),
    ).rejects.toMatchObject(notFound("AGREEMENT_NOT_FOUND"));
    expect(logger.error).toHaveBeenCalled();
  });

  it("refuses an application with no agreement", async () => {
    findAgreementBySourceIdentity.mockResolvedValue(null);

    await expect(
      removeAgreementRequirementUseCase(commandOf()),
    ).rejects.toMatchObject(notFound("AGREEMENT_NOT_FOUND"));
    expect(replaceCurrentAgreement).not.toHaveBeenCalled();
    expect(auditOf().status).toBe("failure");
  });

  it("passes the lifecycle's refusal through without retrying", async () => {
    agreementDefinition.assertRequirementsEditable.mockImplementation(
      (state) => {
        throw agreementNotEditable(state);
      },
    );

    await expect(
      removeAgreementRequirementUseCase(commandOf()),
    ).rejects.toMatchObject({
      output: { payload: { errorCode: "AGREEMENT_NOT_EDITABLE" } },
    });
    expect(agreementDefinition.assertRequirementsEditable).toHaveBeenCalledWith(
      "draft",
    );
    expect(withTransaction).toHaveBeenCalledTimes(1);
    expect(replaceCurrentAgreement).not.toHaveBeenCalled();
  });

  it("audits a model refusal against the agreement it was about, without the values", async () => {
    await expect(
      editAgreementRequirementUseCase(
        commandOf({ parameterValues: { landName: "{{South meadow}}" } }),
      ),
    ).rejects.toMatchObject({
      output: { payload: { errorCode: "INVALID_REQUIREMENT_PARAMETERS" } },
    });

    expect(auditOf()).toMatchObject({
      status: "failure",
      entities: [{ entityid: "TEST900000001" }],
      details: { agreementNumber: "TEST900000001" },
    });
    expect(JSON.stringify(auditOf())).not.toContain("South meadow");
  });

  it.each([
    [
      "another write moved the agreement on",
      () => replaceCurrentAgreement.mockResolvedValueOnce({ modifiedCount: 0 }),
    ],
    [
      "the version was already written",
      () =>
        insertAgreementVersion.mockRejectedValueOnce(
          new MongoServerError({ message: "duplicate key", code: 11000 }),
        ),
    ],
  ])("retries when %s", async (_case, loseRace) => {
    loseRace();

    const result = await removeAgreementRequirementUseCase(commandOf());

    expect(withTransaction).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ requirementId: "requirement:1" });
    expect(writeAuditEvent).toHaveBeenCalledTimes(1);
    expect(auditOf().status).toBe("success");
  });

  it("gives up with a conflict once the agreement keeps moving on", async () => {
    replaceCurrentAgreement.mockResolvedValue({ modifiedCount: 0 });

    await expect(
      removeAgreementRequirementUseCase(commandOf()),
    ).rejects.toMatchObject({
      output: {
        statusCode: 409,
        payload: { errorCode: "CONCURRENT_MODIFICATION" },
      },
    });
    expect(withTransaction).toHaveBeenCalledTimes(MAX_OUTER_ATTEMPTS);
    expect(auditOf().details.errorCode).toBe("CONCURRENT_MODIFICATION");
  });

  it("rethrows a write failure that is not a concurrent change", async () => {
    insertAgreementVersion.mockRejectedValue(new Error("network"));

    await expect(
      removeAgreementRequirementUseCase(commandOf()),
    ).rejects.toThrow("network");
    expect(withTransaction).toHaveBeenCalledTimes(1);
  });

  it("fences the next agreement version on the one read, writing it and its audit in one session", async () => {
    await removeAgreementRequirementUseCase(commandOf());

    expect(replaceCurrentAgreement).toHaveBeenCalledWith(
      expect.objectContaining({ version: 4 }),
      3,
      "session",
    );
    expect(insertAgreementVersion).toHaveBeenCalledWith(
      expect.objectContaining({ agreementNumber: "TEST900000001", version: 4 }),
      "session",
    );
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "success",
        details: expect.objectContaining({ agreementVersion: 4 }),
      }),
      "session",
    );
  });

  it("edits against the template the requirement was recorded from", async () => {
    const result = await editAgreementRequirementUseCase(
      commandOf({ parameterValues: { landName: "South meadow" } }),
    );

    expect(loadPinnedRequirementsDefinition).toHaveBeenCalledWith({
      code: "test-grant",
      configVersion: "1.0.0",
    });
    expect(result).toEqual({ requirementId: "requirement:1", changed: true });
  });

  it("fails loudly when the pinned template is gone", async () => {
    loadPinnedRequirementsDefinition.mockResolvedValue({
      findTemplate: () => null,
    });

    await expect(
      editAgreementRequirementUseCase(
        commandOf({ parameterValues: { landName: "South meadow" } }),
      ),
    ).rejects.toMatchObject({ output: { statusCode: 500 } });
  });

  describe("an edit begun at an earlier revision", () => {
    beforeEach(() => {
      findAgreementBySourceIdentity.mockResolvedValue(
        agreementWith([
          requirementOf({
            revision: 2,
            parameterValues: { landName: "East field" },
            changeHistory: [
              {
                revision: 2,
                action: "edited",
                actor: { id: "operator-2", name: "Other Operator" },
                timestamp: "2026-07-18T10:00:00.000Z",
                values: {
                  before: { landName: "North field" },
                  after: { landName: "East field" },
                },
              },
            ],
          }),
        ]),
      );
    });

    it("keeps the values saved since that it left alone, from the requirement's own history", async () => {
      const result = await editAgreementRequirementUseCase(
        commandOf({
          parameterValues: { landName: "North field" },
          note: "Checked",
        }),
      );

      expect(result).toEqual({ requirementId: "requirement:1", changed: true });
      expect(
        replaceCurrentAgreement.mock.calls[0][0].findRequirement(
          "requirement:1",
        ).parameterValues,
      ).toEqual({ landName: "East field" });
    });

    it("refuses a change that merges to other values than the latest", async () => {
      await expect(
        editAgreementRequirementUseCase(
          commandOf({ parameterValues: { landName: "South meadow" } }),
        ),
      ).rejects.toMatchObject({ output: { statusCode: 412 } });
      expect(replaceCurrentAgreement).not.toHaveBeenCalled();
    });
  });

  it("answers an edit that changes nothing without writing a version, still auditing it", async () => {
    const result = await editAgreementRequirementUseCase(
      commandOf({ parameterValues: { landName: "North field" } }),
    );

    expect(result).toEqual({ requirementId: "requirement:1", changed: false });
    expect(replaceCurrentAgreement).not.toHaveBeenCalled();
    expect(insertAgreementVersion).not.toHaveBeenCalled();
    expect(auditOf()).toMatchObject({
      status: "success",
      details: { agreementVersion: 3, changed: false },
    });
  });

  const addCommand = commandOf({
    requirementId: undefined,
    templateCode: "HEDGE_CARE",
    subjectRefs: [],
    parameterValues: {},
  });

  it("adds against the latest definition sharing the agreement's major", async () => {
    loadRequirementsDefinition.mockResolvedValue(
      new RequirementsDefinition({
        code: "test-grant",
        schemaVersion: 1,
        configVersion: "1.1.0",
        categories: [{ code: "GENERAL", label: "General", order: 1 }],
        templates: [
          {
            code: "HEDGE_CARE",
            category: "GENERAL",
            title: "Care for hedges",
            order: 1,
            scope: { level: "agreement" },
            mandatory: false,
            includedByDefault: false,
            components: [{ component: "paragraph", text: "Trim hedges." }],
          },
        ],
      }),
    );

    await expect(addAgreementRequirementUseCase(addCommand)).resolves.toEqual({
      requirementId: "requirement:2",
    });
    expect(loadRequirementsDefinition).toHaveBeenCalledWith({
      code: "test-grant",
      configVersion: "1.0.0",
      resolution: "same-major",
    });
    expect(auditOf().entities[0].action).toBe("ADD_AGREEMENT_REQUIREMENT");
  });

  it("asks for each change's reason as the grant's latest definition configures it", async () => {
    loadRequirementsDefinition.mockResolvedValue({
      reasonFor: (kind) =>
        new ChangeReason(
          kind === "remove"
            ? { label: "Explain this change", mandatory: true }
            : undefined,
        ),
    });

    await expect(
      removeAgreementRequirementUseCase(commandOf()),
    ).rejects.toMatchObject({
      output: {
        statusCode: 422,
        payload: {
          errorCode: "INVALID_REQUIREMENT_NOTE",
          fieldErrors: [{ field: "note", problem: "required" }],
        },
      },
    });
    expect(loadRequirementsDefinition).toHaveBeenCalledWith({
      code: "test-grant",
      configVersion: "1.0.0",
      resolution: "same-major",
    });
    expect(replaceCurrentAgreement).not.toHaveBeenCalled();
  });

  it("refuses to add a requirement when the grant configures none", async () => {
    loadRequirementsDefinition.mockResolvedValue(null);

    await expect(
      addAgreementRequirementUseCase(addCommand),
    ).rejects.toMatchObject(notFound("REQUIREMENTS_NOT_CONFIGURED"));
    expect(auditOf().status).toBe("failure");
  });

  it.each([
    {
      useCase: restoreAgreementRequirementUseCase,
      requirement: requirementOf({ included: false }),
      command: {},
      answer: { requirementId: "requirement:1" },
      action: "RESTORE_AGREEMENT_REQUIREMENT",
    },
    {
      useCase: splitAgreementRequirementUseCase,
      requirement: requirementOf({ subjectRefs: ["action:1", "action:2"] }),
      command: {
        subjectRefs: ["action:2"],
        parameterValues: { landName: "South meadow" },
      },
      answer: {
        requirementId: "requirement:1",
        splitRequirementId: "requirement:2",
      },
      action: "SPLIT_AGREEMENT_REQUIREMENT",
    },
    {
      useCase: removeAgreementRequirementUseCase,
      requirement: requirementOf({ subjectRefs: ["action:1", "action:2"] }),
      command: { subjectRefs: ["action:2"] },
      answer: {
        requirementId: "requirement:1",
        removedRequirementId: "requirement:2",
      },
      action: "REMOVE_AGREEMENT_REQUIREMENT",
    },
  ])(
    "answers $action with the requirements it changed",
    async ({ useCase, requirement, command, answer, action }) => {
      findAgreementBySourceIdentity.mockResolvedValue(
        agreementWith([requirement]),
      );

      await expect(useCase(commandOf(command))).resolves.toEqual(answer);
      expect(replaceCurrentAgreement).toHaveBeenCalledTimes(1);
      expect(auditOf().entities[0].action).toBe(action);
    },
  );
});
