import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  findConfigDefinition,
  findLatestUsableDefinition,
  updateDefinitionFetchStatus,
} from "../../common/config-broker/config-catalog.repository.js";
import { FetchStatus } from "../../common/fetch-status.js";
import { fetchConfigFile, S3FetchError } from "../../common/s3-client.js";
import { RequirementsDefinition } from "../models/requirement-definitions/requirements-definition.js";
import {
  findRequirementDefinition,
  insertRequirementDefinition,
} from "../repositories/requirement-definition.repository.js";
import {
  clearRequirementsDefinitionCaches,
  loadPinnedRequirementsDefinition,
  loadRequirementsDefinition,
} from "./load-requirements-definition.js";

vi.mock("../../common/config-broker/config-catalog.repository.js");
vi.mock("../../common/logger.js");
vi.mock("../../common/s3-client.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchConfigFile: vi.fn(),
}));
vi.mock("../repositories/requirement-definition.repository.js");

const validDefinition = {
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

const target = (version, overrides = {}) => ({
  grantCode: "test-code",
  version,
  s3Bucket: "bucket",
  s3Key: `test-code/${version}/gas/requirements.json`,
  fetchStatus: FetchStatus.Pending,
  ...overrides,
});

const loadExact = (configVersion = "1.0.1") =>
  loadRequirementsDefinition({
    code: "test-code",
    configVersion,
    resolution: "exact",
  });

describe("loadRequirementsDefinition", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearRequirementsDefinitionCaches();
    findRequirementDefinition.mockResolvedValue(null);
    fetchConfigFile.mockResolvedValue(validDefinition);
    insertRequirementDefinition.mockResolvedValue(true);
    updateDefinitionFetchStatus.mockResolvedValue({ modifiedCount: 1 });
  });

  it("is null when the config version publishes no requirements", async () => {
    findConfigDefinition.mockResolvedValue(null);

    await expect(loadExact()).resolves.toBeNull();
    expect(fetchConfigFile).not.toHaveBeenCalled();
  });

  it("loads the exact version from S3, stores it and records it as fetched", async () => {
    findConfigDefinition.mockResolvedValue(target("1.0.1"));

    const definition = await loadExact();

    expect(definition).toBeInstanceOf(RequirementsDefinition);
    expect(definition.configVersion).toBe("1.0.1");
    expect(findConfigDefinition).toHaveBeenCalledWith({
      grantCode: "test-code",
      version: "1.0.1",
      definitionType: "requirements",
    });
    expect(fetchConfigFile).toHaveBeenCalledWith(
      "bucket",
      "test-code/1.0.1/gas/requirements.json",
    );
    expect(insertRequirementDefinition).toHaveBeenCalledWith({
      code: "test-code",
      version: "1.0.1",
      definition: validDefinition,
    });
    expect(updateDefinitionFetchStatus).toHaveBeenCalledWith({
      grantCode: "test-code",
      version: "1.0.1",
      definitionType: "requirements",
      fetchStatus: FetchStatus.Fetched,
      fetchError: null,
    });
  });

  it("resolves the latest usable version sharing the major", async () => {
    findLatestUsableDefinition.mockResolvedValue(target("1.4.0"));

    const definition = await loadRequirementsDefinition({
      code: "test-code",
      configVersion: "1.0.1",
      resolution: "same-major",
    });

    expect(definition.configVersion).toBe("1.4.0");
    expect(findLatestUsableDefinition).toHaveBeenCalledWith({
      grantCode: "test-code",
      major: 1,
      definitionType: "requirements",
    });
    expect(findConfigDefinition).not.toHaveBeenCalled();
  });

  it("uses the stored file without fetching or storing it again", async () => {
    findConfigDefinition.mockResolvedValue(
      target("1.0.1", { fetchStatus: FetchStatus.Fetched }),
    );
    findRequirementDefinition.mockResolvedValue(validDefinition);

    const definition = await loadExact();

    expect(definition.configVersion).toBe("1.0.1");
    expect(findRequirementDefinition).toHaveBeenCalledWith(
      "test-code",
      "1.0.1",
    );
    expect(fetchConfigFile).not.toHaveBeenCalled();
    expect(insertRequirementDefinition).not.toHaveBeenCalled();
    expect(updateDefinitionFetchStatus).not.toHaveBeenCalled();
  });

  it("uses the version someone else stored first", async () => {
    findConfigDefinition.mockResolvedValue(target("1.0.1"));
    const storedFirst = {
      ...validDefinition,
      categories: [{ code: "GENERAL", label: "Stored first", order: 1 }],
    };
    findRequirementDefinition
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(storedFirst);
    insertRequirementDefinition.mockResolvedValue(false);

    const definition = await loadExact();

    expect(definition.categories[0].label).toBe("Stored first");
  });

  it("marks nothing in the catalog when its stored copy does not compile", async () => {
    findConfigDefinition.mockResolvedValue(target("1.0.1"));
    findRequirementDefinition.mockResolvedValue({
      ...validDefinition,
      code: "other",
    });

    await expect(loadExact()).rejects.toThrow('does not match "test-code"');
    expect(updateDefinitionFetchStatus).not.toHaveBeenCalled();
  });

  it("compiles a version once and answers it from the cache after", async () => {
    findConfigDefinition.mockResolvedValue(target("1.0.1"));

    const [first, second] = await Promise.all([loadExact(), loadExact()]);
    const third = await loadExact();

    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(fetchConfigFile).toHaveBeenCalledTimes(1);
  });

  it("refuses a version already recorded as permanently broken", async () => {
    findConfigDefinition.mockResolvedValue(
      target("1.0.1", { fetchStatus: FetchStatus.PermanentError }),
    );

    await expect(loadExact()).rejects.toMatchObject({
      output: { statusCode: 500 },
      message:
        'Requirements definition "test-code" version "1.0.1" is unavailable',
    });
    expect(fetchConfigFile).not.toHaveBeenCalled();
  });

  it("records an invalid file as a permanent error", async () => {
    findConfigDefinition.mockResolvedValue(target("1.0.1"));
    fetchConfigFile.mockResolvedValue({ ...validDefinition, code: "other" });

    await expect(loadExact()).rejects.toThrow('does not match "test-code"');
    expect(updateDefinitionFetchStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        fetchStatus: FetchStatus.PermanentError,
        fetchError: expect.stringContaining('does not match "test-code"'),
      }),
    );
    expect(insertRequirementDefinition).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a missing S3 file",
      new S3FetchError("missing", { statusCode: 404 }),
      FetchStatus.PermanentError,
    ],
    [
      "an unexpected failure",
      new Error("Mongo down"),
      FetchStatus.TransientError,
    ],
  ])("records %s with its fetch status", async (_case, error, fetchStatus) => {
    findConfigDefinition.mockResolvedValue(target("1.0.1"));
    fetchConfigFile.mockRejectedValue(error);

    await expect(loadExact()).rejects.toBe(error);
    expect(updateDefinitionFetchStatus).toHaveBeenCalledWith(
      expect.objectContaining({ fetchStatus }),
    );
  });

  it("does not cache a failed load", async () => {
    findConfigDefinition.mockResolvedValue(target("1.0.1"));
    fetchConfigFile
      .mockRejectedValueOnce(new Error("S3 down"))
      .mockResolvedValue(validDefinition);

    await expect(loadExact()).rejects.toThrow("S3 down");
    await expect(loadExact()).resolves.toBeInstanceOf(RequirementsDefinition);
  });

  it("still answers why a load failed when its status cannot be recorded", async () => {
    findConfigDefinition.mockResolvedValue(target("1.0.1"));
    const error = new Error("S3 down");
    fetchConfigFile.mockRejectedValue(error);
    updateDefinitionFetchStatus.mockRejectedValue(new Error("Mongo down"));

    await expect(loadExact()).rejects.toBe(error);
  });
});

describe("loadPinnedRequirementsDefinition", () => {
  const loadPinned = () =>
    loadPinnedRequirementsDefinition({
      code: "test-code",
      configVersion: "1.0.1",
    });

  beforeEach(() => {
    vi.clearAllMocks();
    clearRequirementsDefinitionCaches();
    findRequirementDefinition.mockResolvedValue(null);
    fetchConfigFile.mockResolvedValue(validDefinition);
    insertRequirementDefinition.mockResolvedValue(true);
    updateDefinitionFetchStatus.mockResolvedValue({ modifiedCount: 1 });
  });

  it("reads the stored copy without the catalog, once", async () => {
    findRequirementDefinition.mockResolvedValue(validDefinition);

    const [first, second] = await Promise.all([loadPinned(), loadPinned()]);

    expect(first.configVersion).toBe("1.0.1");
    expect(second).toBe(first);
    await expect(loadPinned()).resolves.toBe(first);
    expect(findRequirementDefinition).toHaveBeenCalledTimes(1);
    expect(findConfigDefinition).not.toHaveBeenCalled();
  });

  it("loads a version never stored from the catalog and S3", async () => {
    findConfigDefinition.mockResolvedValue(target("1.0.1"));

    await expect(loadPinned()).resolves.toBeInstanceOf(RequirementsDefinition);
    expect(fetchConfigFile).toHaveBeenCalledTimes(1);
    expect(insertRequirementDefinition).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the catalog has no such version", null],
    [
      "the catalog records it as permanently broken",
      target("1.0.1", { fetchStatus: FetchStatus.PermanentError }),
    ],
  ])("refuses a version never stored when %s", async (_case, found) => {
    findConfigDefinition.mockResolvedValue(found);

    await expect(loadPinned()).rejects.toMatchObject({
      output: { statusCode: 500 },
      message:
        'Requirements definition "test-code" version "1.0.1" is unavailable',
    });
    expect(fetchConfigFile).not.toHaveBeenCalled();
  });
});
