import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearDefinitionChecks,
  registerDefinitionCheck,
} from "../../common/config-broker/definition-checks.js";
import { validateConfigDefinitions } from "./validate-config-definitions.js";

const {
  mockFetchConfigFile,
  mockCheckAgreement,
  mockCompilePayment,
  mockCompileRequirements,
} = vi.hoisted(() => ({
  mockFetchConfigFile: vi.fn(),
  mockCheckAgreement: vi.fn(),
  mockCompilePayment: vi.fn(),
  mockCompileRequirements: vi.fn(),
}));

vi.mock("../../common/logger.js");

vi.mock("../../common/s3-client.js", () => ({
  fetchConfigFile: (...args) => mockFetchConfigFile(...args),
}));

vi.mock("../../agreements/use-cases/compile-agreement-definition.js", () => ({
  checkAgreementDefinition: (...args) => mockCheckAgreement(...args),
}));

const grantDefinition = {
  code: "woodland",
  metadata: { description: "Woodland", startDate: "2023-01-01T00:00:00Z" },
  actions: [],
  amendablePositions: [],
  phases: [
    {
      code: "PRE_AWARD",
      stages: [
        {
          code: "ASSESSMENT",
          statuses: [{ code: "APPLICATION_RECEIVED", validFrom: [] }],
        },
      ],
      questions: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
      },
    },
  ],
};

const validate = (s3Keys) =>
  validateConfigDefinitions({
    grantCode: "woodland",
    version: "1.2.0",
    s3Bucket: "configs-bucket",
    s3Keys,
  });

beforeEach(() => {
  vi.clearAllMocks();
  clearDefinitionChecks();
  registerDefinitionCheck("payment", ({ definition, grantCode }) =>
    mockCompilePayment(definition, grantCode),
  );
  registerDefinitionCheck("requirements", ({ definition, version }) =>
    mockCompileRequirements(definition, version),
  );
  mockFetchConfigFile.mockResolvedValue(grantDefinition);
});

describe("validateConfigDefinitions", () => {
  it("fetches each definition the manifest carries besides the grant", async () => {
    await validate({
      agreement: "woodland/1.2.0/gas/agreement.json",
      payment: "woodland/1.2.0/gas/payment.json",
    });

    expect(mockFetchConfigFile.mock.calls).toEqual([
      ["configs-bucket", "woodland/1.2.0/gas/agreement.json"],
      ["configs-bucket", "woodland/1.2.0/gas/payment.json"],
    ]);
  });

  it("asks each context to check its own definition", async () => {
    await validate({
      agreement: "woodland/1.2.0/gas/agreement.json",
      payment: "woodland/1.2.0/gas/payment.json",
    });

    expect(mockCheckAgreement).toHaveBeenCalledWith(
      grantDefinition,
      "woodland",
      "1.2.0",
    );
    expect(mockCompilePayment).toHaveBeenCalledWith(
      grantDefinition,
      "woodland",
    );
  });

  it("asks Agreements to check the requirements definition", async () => {
    await validate({
      requirements: "woodland/1.2.0/gas/requirements.json",
    });

    expect(mockFetchConfigFile).toHaveBeenCalledWith(
      "configs-bucket",
      "woodland/1.2.0/gas/requirements.json",
    );
    expect(mockCompileRequirements).toHaveBeenCalledWith(
      grantDefinition,
      "1.2.0",
    );
  });

  it("skips the definitions the manifest does not carry", async () => {
    await validate({});

    expect(mockFetchConfigFile).not.toHaveBeenCalled();
    expect(mockCheckAgreement).not.toHaveBeenCalled();
    expect(mockCompilePayment).not.toHaveBeenCalled();
    expect(mockCompileRequirements).not.toHaveBeenCalled();
  });

  it("rejects when the agreement definition cannot be used", async () => {
    const failure = new Error("bad agreement definition");
    mockCheckAgreement.mockImplementation(() => {
      throw failure;
    });

    await expect(
      validate({
        agreement: "woodland/1.2.0/gas/agreement.json",
      }),
    ).rejects.toBe(failure);
  });

  it("rejects when the payment definition cannot be used", async () => {
    const failure = new Error("bad payment definition");
    mockCompilePayment.mockImplementation(() => {
      throw failure;
    });

    await expect(
      validate({
        payment: "woodland/1.2.0/gas/payment.json",
      }),
    ).rejects.toBe(failure);
  });

  // The error type is how the caller later tells a bad definition from a bad S3.
  it("lets a fetch failure through unchanged", async () => {
    const failure = new Error("S3 is unavailable");
    mockFetchConfigFile.mockRejectedValue(failure);

    await expect(
      validate({ agreement: "woodland/1.2.0/gas/agreement.json" }),
    ).rejects.toBe(failure);
  });

  it("stops at the first definition it cannot use", async () => {
    mockCheckAgreement.mockImplementation(() => {
      throw new Error("bad agreement definition");
    });

    await expect(
      validate({
        agreement: "woodland/1.2.0/gas/agreement.json",
        payment: "woodland/1.2.0/gas/payment.json",
      }),
    ).rejects.toThrow();

    expect(mockCompilePayment).not.toHaveBeenCalled();
  });
});
