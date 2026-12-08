import { beforeEach, describe, expect, it, vi } from "vitest";
import { withTransaction } from "../../common/with-transaction.js";
import { writeAuditEvent } from "../../events/write-audit-event.js";
import { Agreement } from "../models/agreement.js";
import { RequirementTemplate } from "../models/requirement-definitions/requirement-template.js";
import { Requirement } from "../models/requirement.js";
import { findAgreementBySourceIdentity } from "../repositories/agreement.repository.js";
import { getAgreementRequirementsUseCase } from "./get-agreement-requirements.use-case.js";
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
  scope: { level: "agreement" },
  mandatory: false,
  includedByDefault: true,
  allowMultiple: false,
  parameters: {
    landName: { type: "text", required: true },
    width: { type: "number", required: true },
  },
  components: [{ component: "paragraph", text: "Keep {{landName}} tidy" }],
});

const hedgeCare = new RequirementTemplate({
  code: "HEDGE_CARE",
  referenceCode: "HC-1",
  category: "general",
  title: "Care for hedges",
  description: "Trim hedges outside nesting season",
  scope: { level: "action" },
  mandatory: false,
  includedByDefault: false,
  allowMultiple: false,
  parameters: {},
  components: [{ component: "paragraph", text: "Trim hedges in winter" }],
});

const subjects = [
  {
    ref: "action:1",
    kind: "action",
    code: "HEDGE",
    description: null,
    label: "HEDGE (action:1)",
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

const definitionAt = (
  configVersion,
  {
    categories: inCategories = categories,
    templates = [keepTidy, hedgeCare],
  } = {},
) => ({
  configVersion,
  categories: inCategories,
  templates,
  findTemplate: (code) =>
    templates.find((template) => template.code === code) ?? null,
  categoryOf: (template) =>
    inCategories.find(({ code }) => code === template.category),
  eligibleSubjects: async () => [{ id: "action:1" }],
  labelSubjects: vi.fn().mockResolvedValue(subjects),
  reasonComments: reasonCommentsAt(configVersion),
  subjectNoun: () => ({ one: "action", other: "actions" }),
  sharedSubjectNoun: () => null,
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

describe("getAgreementRequirementsUseCase", () => {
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

  it("answers an empty workspace for an application with no agreement yet", async () => {
    findAgreementBySourceIdentity.mockResolvedValue(null);

    await expect(getAgreementRequirementsUseCase(args)).resolves.toEqual({
      agreement: null,
      categories,
      subjectNoun: null,
      subjects: [],
      requirements: [],
      addableTemplates: [],
      notAddableTemplates: [],
      reasonComments: reasonCommentsAt("1.3.0"),
    });
    expect(loadRequirementsDefinition).toHaveBeenCalledWith({
      code: "test-grant",
      configVersion: "1.3.0",
      resolution: "same-major",
    });
  });

  it("refuses a grant that configures no requirements", async () => {
    loadRequirementsDefinition.mockResolvedValue(null);

    await expect(getAgreementRequirementsUseCase(args)).rejects.toMatchObject({
      output: {
        statusCode: 404,
        payload: { errorCode: "REQUIREMENTS_NOT_CONFIGURED" },
      },
    });
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failure" }),
    );
  });

  it("answers the agreement's requirements, subjects and what may be added", async () => {
    const result = await getAgreementRequirementsUseCase(args);

    expect(loadRequirementsDefinition).toHaveBeenCalledWith({
      code: "test-grant",
      configVersion: "1.2.0",
      resolution: "same-major",
    });
    expect(result).toEqual({
      agreement: {
        agreementNumber: "TEST900000001",
        state: "draft",
        requirementsEditable: true,
      },
      categories,
      subjectNoun: null,
      subjects,
      requirements: [expect.objectContaining({ id: "requirement:1" })],
      addableTemplates: [
        {
          code: "HEDGE_CARE",
          referenceCode: "HC-1",
          title: "Care for hedges",
          description: "Trim hedges outside nesting season",
          scopeLevel: "action",
          eligibleSubjectRefs: ["action:1"],
          subjectNoun: { one: "action", other: "actions" },
          parameters: {},
          components: [
            { component: "paragraph", text: "Trim hedges in winter" },
          ],
          text: "Trim hedges in winter",
        },
      ],
      notAddableTemplates: [],
      reasonComments: reasonCommentsAt("1.2.0"),
    });
    expect(agreementDefinition.isRequirementsEditable).toHaveBeenCalledWith(
      "draft",
    );
  });

  it("reads each requirement against the template it was recorded from", async () => {
    const { requirements } = await getAgreementRequirementsUseCase(args);

    expect(loadPinnedRequirementsDefinition).toHaveBeenCalledWith({
      code: "test-grant",
      configVersion: "1.0.0",
    });
    expect(requirements[0]).toMatchObject({
      missingParameterCount: 1,
      valueTexts: [{ key: "landName", text: "North field" }],
      subjectNoun: { one: "action", other: "actions" },
    });
  });

  it("lists requirements pinned to different versions as each version words and orders them", async () => {
    const template = (code, category, order) =>
      new RequirementTemplate({
        code,
        category,
        title: `Title of ${code}`,
        order,
        scope: { level: "agreement" },
        mandatory: false,
        includedByDefault: true,
        allowMultiple: true,
        parameters: {},
        components: [{ component: "paragraph", text: `Wording of ${code}` }],
      });
    const older = definitionAt("1.0.0", {
      categories: [
        { code: "general", label: "General", order: 1 },
        { code: "hedges", label: "Hedgerows", order: 2 },
      ],
      templates: [
        template("OLD_GENERAL", "general", 2),
        template("HEDGE", "hedges", 1),
      ],
    });
    const newer = definitionAt("1.1.0", {
      categories: [
        { code: "land", label: "Land", order: 1 },
        { code: "general", label: "General duties", order: 2 },
      ],
      templates: [
        template("LAND", "land", 1),
        template("NEW_GENERAL", "general", 1),
      ],
    });
    const pinned = { "1.0.0": older, "1.1.0": newer };
    loadPinnedRequirementsDefinition.mockImplementation(
      async ({ configVersion }) => pinned[configVersion],
    );
    loadRequirementsDefinition.mockResolvedValue(newer);
    const pinnedTo = (number, templateCode, templateConfigVersion) =>
      Requirement.fromDocument({
        ...requirement.toDocument(),
        id: `requirement:${number}`,
        templateCode,
        templateConfigVersion,
        status: "complete",
        parameterValues: {},
      });
    findAgreementBySourceIdentity.mockResolvedValue(
      new Agreement({
        ...agreement,
        requirements: [
          pinnedTo(1, "HEDGE", "1.0.0"),
          pinnedTo(2, "LAND", "1.1.0"),
          pinnedTo(3, "OLD_GENERAL", "1.0.0"),
          pinnedTo(4, "NEW_GENERAL", "1.1.0"),
        ],
      }),
    );

    const result = await getAgreementRequirementsUseCase(args);

    expect(result.categories).toEqual([
      { code: "land", label: "Land", order: 1 },
      { code: "general", label: "General duties", order: 2 },
      { code: "hedges", label: "Hedgerows", order: 3 },
    ]);
    expect(
      result.requirements.map(({ id, categoryLabel, title, text }) => [
        id,
        categoryLabel,
        title,
        text,
      ]),
    ).toEqual([
      ["requirement:2", "Land", "Title of LAND", "Wording of LAND"],
      [
        "requirement:3",
        "General",
        "Title of OLD_GENERAL",
        "Wording of OLD_GENERAL",
      ],
      ["requirement:1", "Hedgerows", "Title of HEDGE", "Wording of HEDGE"],
      [
        "requirement:4",
        "General duties",
        "Title of NEW_GENERAL",
        "Wording of NEW_GENERAL",
      ],
    ]);
  });

  it("offers nothing to add once the agreement's state does not allow edits", async () => {
    agreementDefinition.isRequirementsEditable.mockReturnValue(false);

    const result = await getAgreementRequirementsUseCase(args);

    expect(result.agreement.requirementsEditable).toBe(false);
    expect(result.addableTemplates).toEqual([]);
  });

  it("audits what was viewed once it is read", async () => {
    await getAgreementRequirementsUseCase(args);

    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "success",
        entities: [
          {
            entity: "AGREEMENT",
            action: "VIEW_AGREEMENT_REQUIREMENTS",
            entityid: "TEST900000001",
          },
        ],
      }),
      "session",
    );
  });

  it("refuses an operator who may not view, and audits the refusal", async () => {
    const denied = new Error("denied");
    args.authorise.mockRejectedValueOnce(denied);

    await expect(getAgreementRequirementsUseCase(args)).rejects.toBe(denied);
    expect(findAgreementBySourceIdentity).not.toHaveBeenCalled();
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failure" }),
    );
  });
});
