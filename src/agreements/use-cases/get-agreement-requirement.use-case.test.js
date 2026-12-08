import { beforeEach, describe, expect, it, vi } from "vitest";
import { withTransaction } from "../../common/with-transaction.js";
import { writeAuditEvent } from "../../events/write-audit-event.js";
import { Agreement } from "../models/agreement.js";
import { RequirementTemplate } from "../models/requirement-definitions/requirement-template.js";
import { Requirement } from "../models/requirement.js";
import { findAgreementBySourceIdentity } from "../repositories/agreement.repository.js";
import { getAgreementRequirementUseCase } from "./get-agreement-requirement.use-case.js";
import { loadDefinitionForAgreement } from "./load-agreement-definition.js";
import {
  loadPinnedRequirementsDefinition,
  loadRequirementsDefinition,
} from "./load-requirements-definition.js";

vi.mock("../../common/logger.js");
vi.mock("../../common/with-transaction.js");
vi.mock("../../events/write-audit-event.js");
vi.mock("../repositories/agreement.repository.js");
vi.mock("./load-agreement-definition.js");
vi.mock("./load-requirements-definition.js");

const categories = [{ code: "general", label: "General", order: 1 }];

const keepTidy = new RequirementTemplate({
  code: "KEEP_TIDY",
  category: "general",
  title: "Keep the land tidy",
  order: 1,
  parameters: {
    landName: { type: "text", required: true },
    width: { type: "number", required: true },
  },
  components: [{ component: "paragraph", text: "Keep {{landName}} tidy" }],
});

const subjects = [
  {
    ref: "action:1",
    kind: "action",
    code: "HEDGE",
    description: null,
    label: "HEDGE (action:1)",
    location: null,
  },
];

const reasonCommentsAt = (configVersion) => ({
  edit: {
    label: `Explain at ${configVersion}`,
    helpText: null,
    mandatory: true,
  },
  add: null,
  split: null,
  remove: null,
  restore: null,
});

const definitionAt = (configVersion) => ({
  configVersion,
  categories,
  findTemplate: (code) => (code === keepTidy.code ? keepTidy : null),
  categoryOf: () => categories[0],
  labelSubjects: vi.fn().mockResolvedValue(subjects),
  subjectNoun: () => null,
  reasonComments: reasonCommentsAt(configVersion),
});

const requirement = Requirement.fromDocument({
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
  status: "incomplete",
  parameterValues: { landName: "North field" },
  lastModifiedBy: null,
  lastModifiedAt: null,
  changeHistory: [],
});

const agreement = new Agreement({
  agreementNumber: "TEST900000001",
  code: "test-grant",
  clientRef: "client-1",
  configVersion: "1.2.0",
  version: 2,
  state: "draft",
  actions: [{ id: "action:1", code: "HEDGE" }],
  items: [],
  requirements: [requirement],
});

const args = {
  code: "test-grant",
  clientRef: "client-1",
  configVersion: "1.3.0",
  caller: "grant-ui",
  authorise: vi.fn(),
};

const agreementDefinition = { isRequirementsEditable: vi.fn() };

describe("getAgreementRequirementUseCase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    withTransaction.mockImplementation((fn) => fn("session"));
    findAgreementBySourceIdentity.mockResolvedValue(agreement);
    loadDefinitionForAgreement.mockResolvedValue(agreementDefinition);
    agreementDefinition.isRequirementsEditable.mockReturnValue(true);
    loadRequirementsDefinition.mockImplementation(async ({ configVersion }) =>
      definitionAt(configVersion),
    );
    loadPinnedRequirementsDefinition.mockImplementation(
      async ({ configVersion }) => definitionAt(configVersion),
    );
  });

  it("answers the requirement beside the template it was recorded from", async () => {
    const result = await getAgreementRequirementUseCase({
      ...args,
      requirementId: "requirement:1",
    });

    expect(loadPinnedRequirementsDefinition).toHaveBeenLastCalledWith({
      code: "test-grant",
      configVersion: "1.0.0",
    });
    expect(result).toEqual({
      agreement: expect.objectContaining({ agreementNumber: "TEST900000001" }),
      subjects,
      requirement: expect.objectContaining({
        id: "requirement:1",
        categoryLabel: "General",
        title: "Keep the land tidy",
        text: null,
        missingParameterKeys: ["width"],
      }),
      templateDefinition: {
        parameters: keepTidy.parameters,
        components: keepTidy.components,
      },
      reasonComments: reasonCommentsAt("1.2.0"),
    });
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ requirementId: "requirement:1" }),
      }),
      "session",
    );
  });

  it("refuses an application with no agreement", async () => {
    findAgreementBySourceIdentity.mockResolvedValue(null);

    await expect(
      getAgreementRequirementUseCase({
        ...args,
        requirementId: "requirement:1",
      }),
    ).rejects.toMatchObject({
      output: {
        statusCode: 404,
        payload: { errorCode: "AGREEMENT_NOT_FOUND" },
      },
    });
  });

  it("refuses a requirement the agreement does not have", async () => {
    await expect(
      getAgreementRequirementUseCase({
        ...args,
        requirementId: "requirement:9",
      }),
    ).rejects.toMatchObject({
      output: {
        statusCode: 404,
        payload: { errorCode: "REQUIREMENT_NOT_FOUND" },
      },
    });
  });

  it("refuses an operator who may not view, and audits the refusal", async () => {
    const denied = new Error("denied");
    args.authorise.mockRejectedValueOnce(denied);

    await expect(
      getAgreementRequirementUseCase({
        ...args,
        requirementId: "requirement:1",
      }),
    ).rejects.toBe(denied);
    expect(findAgreementBySourceIdentity).not.toHaveBeenCalled();
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failure" }),
    );
  });
});
