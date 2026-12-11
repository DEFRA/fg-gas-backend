import { beforeEach, describe, expect, it, vi } from "vitest";
import { insertRequirementDefinition } from "../repositories/requirement-definition.repository.js";
import { storeRequirementsDefinition } from "./store-requirements-definition.js";

vi.mock("../repositories/requirement-definition.repository.js");

const published = {
  code: "test-code",
  schemaVersion: 1,
  categories: [{ code: "GENERAL", label: "General", order: 1 }],
  templates: [
    {
      code: "KEEP_RECORDS",
      category: "GENERAL",
      title: "Keep records",
      order: 1,
      scope: { level: "agreement" },
      mandatory: true,
      includedByDefault: true,
      components: [{ component: "paragraph", text: "Keep records." }],
    },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe("storeRequirementsDefinition", () => {
  it("stores the definition as published, under the grant and version", async () => {
    const session = { id: "transaction" };

    await storeRequirementsDefinition(
      { grantCode: "test-code", version: "1.2.0", definition: published },
      session,
    );

    expect(insertRequirementDefinition).toHaveBeenCalledWith(
      { code: "test-code", version: "1.2.0", definition: published },
      session,
    );
  });

  it("refuses a definition arrival would refuse and stores nothing", async () => {
    await expect(
      storeRequirementsDefinition({
        grantCode: "test-code",
        version: "1.2.0",
        definition: { ...published, configVersion: "1.0.0" },
      }),
    ).rejects.toMatchObject({ isBoom: true });

    expect(insertRequirementDefinition).not.toHaveBeenCalled();
  });

  it("lets a storage failure through", async () => {
    const failure = new Error("down");
    insertRequirementDefinition.mockRejectedValue(failure);

    await expect(
      storeRequirementsDefinition({
        grantCode: "test-code",
        version: "1.2.0",
        definition: published,
      }),
    ).rejects.toBe(failure);
  });
});
