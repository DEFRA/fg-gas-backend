import { describe, expect, it, vi } from "vitest";
import { RequirementTemplate } from "../models/requirement-definitions/requirement-template.js";
import { Requirement } from "../models/requirement.js";
import { loadPinnedRequirementsDefinition } from "../use-cases/load-requirements-definition.js";
import {
  pinnedDefinition,
  wordAgreement,
  wordRequirements,
} from "./word-requirements.js";

vi.mock("../use-cases/load-requirements-definition.js");

const fencing = new RequirementTemplate({
  code: "ACT_FENCE",
  referenceCode: "F1",
  category: "GENERAL",
  title: "Maintain fencing",
  order: 3,
  components: [
    { component: "paragraph", text: "Maintain {{metres}} metres of fencing." },
  ],
  parameters: { metres: { type: "number", required: true } },
});

const definition = {
  findTemplate: (code) => (code === fencing.code ? fencing : null),
  categoryOf: () => ({ code: "GENERAL", label: "General", order: 2 }),
};

const requirement = (overrides) =>
  Requirement.fromDocument({
    id: "requirement:2",
    revision: 1,
    templateCode: "ACT_FENCE",
    templateConfigVersion: "1.0.0",
    subjectRefs: ["action:1"],
    origin: "seeded",
    mandatory: false,
    allowMultiple: false,
    editable: true,
    included: true,
    status: "complete",
    parameterValues: { metres: 20 },
    lastModifiedBy: null,
    lastModifiedAt: null,
    changeHistory: [],
    ...overrides,
  });

describe("wording requirements", () => {
  it("answers a requirement as it reads, in the order a stored one held its fields", async () => {
    vi.mocked(loadPinnedRequirementsDefinition).mockResolvedValue(definition);

    const [{ worded }] = await wordRequirements("test-grant", [
      requirement({ splitFromId: "requirement:1" }),
    ]);

    expect(JSON.stringify(worded)).toBe(
      JSON.stringify({
        id: "requirement:2",
        revision: 1,
        templateCode: "ACT_FENCE",
        templateConfigVersion: "1.0.0",
        referenceCode: "F1",
        categoryCode: "GENERAL",
        categoryLabel: "General",
        categoryOrder: 2,
        order: 3,
        title: "Maintain fencing",
        subjectRefs: ["action:1"],
        origin: "seeded",
        mandatory: false,
        allowMultiple: false,
        editable: true,
        included: true,
        status: "complete",
        parameterValues: { metres: 20 },
        text: "Maintain 20 metres of fencing.",
        components: [
          { component: "paragraph", text: "Maintain 20 metres of fencing." },
        ],
        lastModifiedBy: null,
        lastModifiedAt: null,
        changeHistory: [],
        splitFromId: "requirement:1",
      }),
    );
  });

  it("gives an incomplete requirement no wording", async () => {
    vi.mocked(loadPinnedRequirementsDefinition).mockResolvedValue(definition);

    const [{ worded }] = await wordRequirements("test-grant", [
      requirement({ status: "incomplete", parameterValues: {} }),
    ]);

    expect(worded).toMatchObject({ text: null, components: null });
    expect(worded).not.toHaveProperty("splitFromId");
  });

  it("never shows a complete requirement whose values do not word", async () => {
    vi.mocked(loadPinnedRequirementsDefinition).mockResolvedValue(definition);

    await expect(
      wordRequirements("test-grant", [requirement({ parameterValues: {} })]),
    ).rejects.toMatchObject({ output: { statusCode: 500 } });
  });

  it("loads each pinned definition once", async () => {
    vi.mocked(loadPinnedRequirementsDefinition)
      .mockClear()
      .mockResolvedValue(definition);

    await wordRequirements("test-grant", [
      requirement(),
      requirement({ id: "requirement:3" }),
      requirement({ id: "requirement:4", templateConfigVersion: "1.1.0" }),
    ]);

    expect(loadPinnedRequirementsDefinition.mock.calls).toEqual([
      [{ code: "test-grant", configVersion: "1.0.0" }],
      [{ code: "test-grant", configVersion: "1.1.0" }],
    ]);
  });

  it("fails loudly when the pinned definition has no such template", async () => {
    vi.mocked(loadPinnedRequirementsDefinition).mockResolvedValue({
      findTemplate: () => null,
    });

    await expect(
      pinnedDefinition("test-grant", requirement()),
    ).rejects.toMatchObject({ output: { statusCode: 500 } });
  });

  it("reads an agreement without requirements as it is", async () => {
    const agreement = { agreementNumber: "TST123", requirements: [] };

    await expect(wordAgreement(agreement)).resolves.toBe(agreement);
  });
});
