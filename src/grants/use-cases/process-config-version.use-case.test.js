import Boom from "@hapi/boom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../../common/logger.js";
import { S3FetchError } from "../../common/s3-client.js";
import { Grant } from "../models/grant.js";
import { processConfigVersionUseCase } from "./process-config-version.use-case.js";

const { mockConfig } = vi.hoisted(() => {
  const mockConfig = {
    configBroker: {
      variant: "",
    },
  };
  return { mockConfig };
});
vi.mock("../../common/config.js", () => ({
  config: mockConfig,
}));

vi.mock("../../common/logger.js");

const grantDefinition = { code: "woodland" };
const mockFetchConfigFile = vi.fn();
vi.mock("../../common/s3-client.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchConfigFile: (...args) => mockFetchConfigFile(...args),
}));

const mockUpsert = vi.fn();
vi.mock("../repositories/config-version.repository.js", () => ({
  upsert: (...args) => mockUpsert(...args),
}));

const mockValidateConfigDefinitions = vi.fn();
const mockValidateGrantDefinition = vi.fn();
vi.mock("./validate-config-definitions.js", () => ({
  validateConfigDefinitions: (...args) =>
    mockValidateConfigDefinitions(...args),
}));
vi.mock("./validate-grant-definition.js", () => ({
  validateGrantDefinition: (...args) => mockValidateGrantDefinition(...args),
}));

const buildGrant = ({ definition, version }) =>
  new Grant({
    metadata: { description: "test", startDate: "2026-01-01" },
    actions: [],
    phases: [],
    ...definition,
    version,
  });

describe("processConfigVersionUseCase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpsert.mockResolvedValue({ upsertedCount: 1 });
    mockValidateConfigDefinitions.mockResolvedValue(undefined);
    mockFetchConfigFile.mockResolvedValue(grantDefinition);
    mockValidateGrantDefinition.mockImplementation(buildGrant);
    mockConfig.configBroker.variant = "";
  });

  it("should upsert a config version with correct fields", async () => {
    await processConfigVersionUseCase({
      grantCode: "woodland",
      version: "1.2.3",
      status: "active",
      s3Bucket: "configs-bucket",
      manifest: ["woodland/1.2.3/gas/gas.json", "woodland/1.2.3/metadata.json"],
    });

    expect(mockUpsert).toHaveBeenCalledTimes(1);
    const arg = mockUpsert.mock.calls[0][0];
    expect(arg.grantCode).toBe("woodland");
    expect(arg.version).toBe("1.2.3");
    expect(arg.major).toBe(1);
    expect(arg.minor).toBe(2);
    expect(arg.patch).toBe(3);
    expect(arg.status).toBe("active");
    expect(arg.s3Key).toBe("woodland/1.2.3/gas/gas.json");
    expect(arg.s3Bucket).toBe("configs-bucket");
    expect(arg.fetchStatus).toBe("pending");
    expect(mockUpsert).toHaveBeenCalledWith(arg, {});
  });

  it("should record an optional Agreement definition", async () => {
    await processConfigVersionUseCase({
      grantCode: "woodland",
      version: "1.2.3",
      status: "active",
      s3Bucket: "configs-bucket",
      manifest: [
        "woodland/1.2.3/gas/gas.json",
        "woodland/1.2.3/gas/agreement.json",
      ],
    });

    expect(mockUpsert.mock.calls[0][1]).toEqual({
      agreementS3Key: "woodland/1.2.3/gas/agreement.json",
    });
  });

  it("should record an optional Payment definition", async () => {
    await processConfigVersionUseCase({
      grantCode: "woodland",
      version: "1.2.3",
      status: "active",
      s3Bucket: "configs-bucket",
      manifest: [
        "woodland/1.2.3/gas/gas.json",
        "woodland/1.2.3/gas/payment.json",
      ],
    });

    expect(mockUpsert.mock.calls[0][1]).toEqual({
      paymentS3Key: "woodland/1.2.3/gas/payment.json",
    });
  });

  it("should record Agreement and Payment definitions independently", async () => {
    await processConfigVersionUseCase({
      grantCode: "woodland",
      version: "1.2.3",
      status: "active",
      s3Bucket: "configs-bucket",
      manifest: [
        "woodland/1.2.3/gas/gas.json",
        "woodland/1.2.3/gas/agreement.json",
        "woodland/1.2.3/gas/payment.json",
      ],
    });

    expect(mockUpsert).toHaveBeenCalledTimes(1);
    expect(mockUpsert.mock.calls[0][1]).toEqual({
      agreementS3Key: "woodland/1.2.3/gas/agreement.json",
      paymentS3Key: "woodland/1.2.3/gas/payment.json",
    });
  });

  it("should throw when status is missing", async () => {
    await expect(
      processConfigVersionUseCase({
        grantCode: "woodland",
        version: "1.0.0",
        s3Bucket: "configs-bucket",
        manifest: ["woodland/1.0.0/gas/gas.json"],
      }),
    ).rejects.toThrow("invalid status");
  });

  it("should throw when status is not a recognised value", async () => {
    await expect(
      processConfigVersionUseCase({
        grantCode: "woodland",
        version: "1.0.0",
        status: "published",
        s3Bucket: "configs-bucket",
        manifest: ["woodland/1.0.0/gas/gas.json"],
      }),
    ).rejects.toThrow("invalid status");
  });

  it("should throw when grantCode is missing", async () => {
    await expect(
      processConfigVersionUseCase({
        version: "1.0.0",
        status: "active",
        s3Bucket: "configs-bucket",
        manifest: ["woodland/1.0.0/gas/gas.json"],
      }),
    ).rejects.toThrow("missing required fields");
  });

  it("should throw when version is missing", async () => {
    await expect(
      processConfigVersionUseCase({
        grantCode: "woodland",
        status: "active",
        s3Bucket: "configs-bucket",
        manifest: ["woodland/1.0.0/gas/gas.json"],
      }),
    ).rejects.toThrow("missing required fields");
  });

  it("should throw when manifest is missing", async () => {
    await expect(
      processConfigVersionUseCase({
        grantCode: "woodland",
        version: "1.0.0",
        status: "active",
        s3Bucket: "configs-bucket",
      }),
    ).rejects.toThrow("manifest");
  });

  it("should throw when manifest is empty", async () => {
    await expect(
      processConfigVersionUseCase({
        grantCode: "woodland",
        version: "1.0.0",
        status: "active",
        s3Bucket: "configs-bucket",
        manifest: [],
      }),
    ).rejects.toThrow("manifest");
  });

  it("should throw for invalid semver version", async () => {
    await expect(
      processConfigVersionUseCase({
        grantCode: "woodland",
        version: "not-a-version",
        status: "active",
        s3Bucket: "configs-bucket",
        manifest: ["woodland/1.0.0/gas/gas.json"],
      }),
    ).rejects.toThrow("Invalid semver version");
  });

  it("should throw for semver with pre-release suffix", async () => {
    await expect(
      processConfigVersionUseCase({
        grantCode: "woodland",
        version: "1.0.0-rc1",
        status: "active",
        s3Bucket: "configs-bucket",
        manifest: ["woodland/1.0.0/gas/gas.json"],
      }),
    ).rejects.toThrow("Invalid semver version");
  });

  it("should handle draft status", async () => {
    await processConfigVersionUseCase({
      grantCode: "woodland",
      version: "2.0.0",
      status: "draft",
      s3Bucket: "configs-bucket",
      manifest: ["woodland/2.0.0/gas/gas.json"],
    });

    const arg = mockUpsert.mock.calls[0][0];
    expect(arg.status).toBe("draft");
  });

  describe("variant behaviour", () => {
    it("records the variant definitions when a variant is configured", async () => {
      mockConfig.configBroker.variant = "next";

      await processConfigVersionUseCase({
        grantCode: "woodland",
        version: "1.0.0",
        status: "active",
        s3Bucket: "configs-bucket",
        manifest: [
          "woodland/1.0.0/gas/gas.json",
          "woodland/1.0.0/gas/gas.next.json",
          "woodland/1.0.0/gas/agreement.json",
          "woodland/1.0.0/gas/agreement.next.json",
          "woodland/1.0.0/gas/payment.json",
          "woodland/1.0.0/gas/payment.next.json",
        ],
      });

      const cv = mockUpsert.mock.calls[0][0];
      expect(cv.s3Key).toBe("woodland/1.0.0/gas/gas.next.json");
      expect(mockUpsert.mock.calls[0][1]).toEqual({
        agreementS3Key: "woodland/1.0.0/gas/agreement.next.json",
        paymentS3Key: "woodland/1.0.0/gas/payment.next.json",
      });
    });

    it("falls back to unsuffixed optional definitions when their variants are absent", async () => {
      mockConfig.configBroker.variant = "next";
      await processConfigVersionUseCase({
        grantCode: "woodland",
        version: "1.2.3",
        status: "active",
        s3Bucket: "configs-bucket",
        manifest: [
          "woodland/1.2.3/gas/gas.next.json",
          "woodland/1.2.3/gas/agreement.json",
          "woodland/1.2.3/gas/payment.json",
        ],
      });
      expect(mockFetchConfigFile).toHaveBeenCalledWith(
        "configs-bucket",
        "woodland/1.2.3/gas/gas.next.json",
      );
      expect(mockValidateConfigDefinitions.mock.calls[0][0].s3Keys).toEqual({
        agreement: "woodland/1.2.3/gas/agreement.json",
        payment: "woodland/1.2.3/gas/payment.json",
        requirements: null,
      });
      expect(mockUpsert).toHaveBeenCalledWith(expect.anything(), {
        agreementS3Key: "woodland/1.2.3/gas/agreement.json",
        paymentS3Key: "woodland/1.2.3/gas/payment.json",
      });
    });

    it("falls back to standard definitions when no selected variants exist", async () => {
      mockConfig.configBroker.variant = "next";
      await processConfigVersionUseCase({
        grantCode: "woodland",
        version: "1.2.3",
        status: "active",
        s3Bucket: "configs-bucket",
        manifest: [
          "woodland/1.2.3/gas/gas.json",
          "woodland/1.2.3/gas/agreement.json",
          "woodland/1.2.3/gas/payment.json",
        ],
      });

      expect(mockValidateConfigDefinitions.mock.calls[0][0].s3Keys).toEqual({
        agreement: "woodland/1.2.3/gas/agreement.json",
        payment: "woodland/1.2.3/gas/payment.json",
        requirements: null,
      });
      expect(mockUpsert.mock.calls[0][0].s3Key).toBe(
        "woodland/1.2.3/gas/gas.json",
      );
      expect(mockUpsert.mock.calls[0][1]).toEqual({
        agreementS3Key: "woodland/1.2.3/gas/agreement.json",
        paymentS3Key: "woodland/1.2.3/gas/payment.json",
      });
    });

    it("does not fall back when the selected definition fails validation", async () => {
      mockConfig.configBroker.variant = "next";
      mockValidateConfigDefinitions.mockRejectedValueOnce(
        Boom.badData("invalid selected variant"),
      );

      await expect(
        processConfigVersionUseCase({
          grantCode: "woodland",
          version: "1.2.3",
          status: "active",
          s3Bucket: "configs-bucket",
          manifest: [
            "woodland/1.2.3/gas/gas.json",
            "woodland/1.2.3/gas/gas.next.json",
          ],
        }),
      ).rejects.toThrow("invalid selected variant");

      expect(mockValidateConfigDefinitions).toHaveBeenCalledTimes(1);
      expect(mockFetchConfigFile).toHaveBeenCalledWith(
        "configs-bucket",
        "woodland/1.2.3/gas/gas.next.json",
      );
      expect(mockUpsert).not.toHaveBeenCalled();
    });

    it("records the unsuffixed definition when no variant is configured", async () => {
      mockConfig.configBroker.variant = "";

      await processConfigVersionUseCase({
        grantCode: "woodland",
        version: "1.0.0",
        status: "active",
        s3Bucket: "configs-bucket",
        manifest: ["woodland/1.0.0/gas/gas.json"],
      });

      const cv = mockUpsert.mock.calls[0][0];
      expect(cv.s3Key).toBe("woodland/1.0.0/gas/gas.json");
    });
  });

  describe("s3 bucket", () => {
    const withBucket = (s3Bucket) =>
      processConfigVersionUseCase({
        grantCode: "woodland",
        version: "1.2.3",
        status: "active",
        manifest: ["woodland/1.2.3/gas/gas.json"],
        s3Bucket,
      });

    it("uses the bucket the Config Broker uploaded to", async () => {
      await withBucket("configs-bucket");

      expect(mockUpsert.mock.calls[0][0].s3Bucket).toBe("configs-bucket");
    });

    // There is no configured bucket to fall back to: without one, guessing where the
    // definition lives is the only option, so the version is refused instead.
    it.each([
      ["missing", undefined],
      ["empty", ""],
    ])("refuses a version whose bucket is %s", async (_, s3Bucket) => {
      await expect(withBucket(s3Bucket)).rejects.toThrow("has no bucket");

      expect(mockUpsert).not.toHaveBeenCalled();
    });
  });

  describe("checking the definitions", () => {
    const process = (manifest) =>
      processConfigVersionUseCase({
        grantCode: "woodland",
        version: "1.2.3",
        status: "active",
        s3Bucket: "configs-bucket",
        manifest,
      });

    it("checks every definition the manifest carries", async () => {
      await process([
        "woodland/1.2.3/gas/gas.json",
        "woodland/1.2.3/gas/agreement.json",
        "woodland/1.2.3/gas/payment.json",
        "woodland/1.2.3/gas/requirements.json",
      ]);

      expect(mockFetchConfigFile).toHaveBeenCalledOnce();
      expect(mockFetchConfigFile).toHaveBeenCalledWith(
        "configs-bucket",
        "woodland/1.2.3/gas/gas.json",
      );
      expect(mockValidateGrantDefinition).toHaveBeenCalledWith({
        definition: grantDefinition,
        grantCode: "woodland",
        version: "1.2.3",
      });
      expect(mockValidateConfigDefinitions).toHaveBeenCalledWith({
        grantCode: "woodland",
        version: "1.2.3",
        s3Bucket: "configs-bucket",
        s3Keys: {
          agreement: "woodland/1.2.3/gas/agreement.json",
          payment: "woodland/1.2.3/gas/payment.json",
          requirements: "woodland/1.2.3/gas/requirements.json",
        },
      });
    });

    it("passes no key for a definition the manifest does not carry", async () => {
      await process(["woodland/1.2.3/gas/gas.json"]);

      expect(mockValidateConfigDefinitions.mock.calls[0][0].s3Keys).toEqual({
        agreement: null,
        payment: null,
        requirements: null,
      });
    });

    // The whole point of the check: a version we cannot use is never recorded.
    it("does not record the version when a definition cannot be used", async () => {
      mockValidateConfigDefinitions.mockRejectedValueOnce(
        new Error("bad agreement definition"),
      );

      await expect(process(["woodland/1.2.3/gas/gas.json"])).rejects.toThrow(
        "bad agreement definition",
      );

      expect(mockUpsert).not.toHaveBeenCalled();
    });
  });

  describe("manifests without a GAS definition", () => {
    it.each([
      ["metadata only", "", ["woodland/1.2.3/metadata.json"]],
      ["workflow only", "", ["woodland/1.2.3/cw/workflow.json"]],
      ["agreement only", "", ["woodland/1.2.3/gas/agreement.json"]],
      ["another variant only", "", ["woodland/1.2.3/gas/gas.next.json"]],
      [
        "another variant without an unsuffixed definition",
        "next",
        ["woodland/1.2.3/gas/gas.preview.json"],
      ],
    ])("warns and skips a manifest with %s", async (_, variant, manifest) => {
      mockConfig.configBroker.variant = variant;

      await expect(
        processConfigVersionUseCase({
          grantCode: "woodland",
          version: "1.2.3",
          status: "active",
          s3Bucket: "configs-bucket",
          manifest,
        }),
      ).resolves.toBeUndefined();

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("Skipping config version: woodland@1.2.3"),
      );
      expect(mockValidateConfigDefinitions).not.toHaveBeenCalled();
      expect(mockUpsert).not.toHaveBeenCalled();
    });
  });

  describe("a definition for another code", () => {
    const processFolderRelease = () =>
      processConfigVersionUseCase({
        grantCode: "farm-payments",
        version: "1.2.3",
        status: "active",
        s3Bucket: "configs-bucket",
        manifest: [
          "farm-payments/1.2.3/gas/gas.json",
          "farm-payments/1.2.3/gas/agreement.json",
        ],
      });

    it("warns and skips the version", async () => {
      mockFetchConfigFile.mockResolvedValue({ code: "frps-private-beta" });

      await expect(processFolderRelease()).resolves.toBeUndefined();

      expect(logger.warn).toHaveBeenCalledWith(
        "Skipping config version: farm-payments@1.2.3 (definition is for frps-private-beta)",
      );
      expect(mockFetchConfigFile).toHaveBeenCalledOnce();
      expect(mockValidateConfigDefinitions).not.toHaveBeenCalled();
      expect(mockUpsert).not.toHaveBeenCalled();
    });

    // Only a grant definition that builds has a code to compare.
    it("gives up on a grant definition with no code before comparing codes", async () => {
      mockFetchConfigFile.mockResolvedValue({});
      mockValidateGrantDefinition.mockImplementation(() => {
        throw Boom.badImplementation('"code" is required');
      });

      const thrown = await processFolderRelease().catch((error) => error);

      expect(thrown.retryable).toBe(false);
      expect(logger.warn).not.toHaveBeenCalled();
      expect(mockUpsert).not.toHaveBeenCalled();
    });
  });

  describe("failures that retrying cannot fix", () => {
    const process = () =>
      processConfigVersionUseCase({
        grantCode: "woodland",
        version: "1.2.3",
        status: "active",
        s3Bucket: "configs-bucket",
        manifest: ["woodland/1.2.3/gas/gas.json"],
      });

    const rejectionFrom = async (error) => {
      mockValidateConfigDefinitions.mockRejectedValueOnce(error);

      return process().catch((thrown) => thrown);
    };

    it("gives up on a definition that will not build", async () => {
      const thrown = await rejectionFrom(
        Boom.badImplementation("definition is invalid"),
      );

      expect(thrown.retryable).toBe(false);
    });

    it("gives up on a message it cannot read", async () => {
      const thrown = await processConfigVersionUseCase({
        grantCode: "woodland",
        version: "1.2.3",
        status: "active",
        manifest: ["woodland/1.2.3/gas/gas.json"],
      }).catch((error) => error);

      expect(thrown.retryable).toBe(false);
    });

    it("gives up on a definition that is missing from S3", async () => {
      const thrown = await rejectionFrom(
        new S3FetchError("not found", { statusCode: 404, code: "NoSuchKey" }),
      );

      expect(thrown.retryable).toBe(false);
    });

    it("keeps retrying when S3 is unavailable", async () => {
      const thrown = await rejectionFrom(
        new S3FetchError("service unavailable", { statusCode: 503 }),
      );

      expect(thrown.retryable).toBeUndefined();
    });

    it("keeps retrying when the database fails", async () => {
      mockUpsert.mockRejectedValueOnce(new Error("mongo is down"));

      const thrown = await process().catch((error) => error);

      expect(thrown.retryable).toBeUndefined();
    });
  });
});
