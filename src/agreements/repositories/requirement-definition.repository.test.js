import { MongoServerError } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../common/mongo-client.js";
import {
  findRequirementDefinition,
  findStoredVersions,
  insertRequirementDefinition,
} from "./requirement-definition.repository.js";

vi.mock("../../common/mongo-client.js");

const duplicate = () =>
  new MongoServerError({ message: "Duplicate key", code: 11000 });

const stored = { code: "example-grant", version: "1.0.0", definition: {} };

describe("requirement definition repository", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    [{ definition: { code: "example-grant" } }, { code: "example-grant" }],
    [null, null],
  ])("reads a stored definition from the primary", async (document, found) => {
    const findOne = vi.fn().mockResolvedValue(document);
    db.collection.mockReturnValue({ findOne });

    await expect(
      findRequirementDefinition("example-grant", "1.0.0"),
    ).resolves.toEqual(found);
    expect(db.collection).toHaveBeenCalledWith(
      "agreements__requirement_definitions",
    );
    expect(findOne).toHaveBeenCalledWith(
      { code: "example-grant", version: "1.0.0" },
      { readPreference: "primary" },
    );
  });

  it("stores a definition", async () => {
    const insertOne = vi.fn();
    db.collection.mockReturnValue({ insertOne });
    const session = {};

    await expect(insertRequirementDefinition(stored, session)).resolves.toBe(
      true,
    );

    expect(insertOne).toHaveBeenCalledWith(stored, { session });
  });

  it("leaves a version someone else stored first as it is", async () => {
    db.collection.mockReturnValue({
      insertOne: vi.fn().mockRejectedValue(duplicate()),
    });

    await expect(insertRequirementDefinition(stored)).resolves.toBe(false);
  });

  it.each([
    ["a duplicate inside a transaction", duplicate(), {}],
    ["any other failure", new Error("Mongo unavailable"), undefined],
  ])("passes on %s", async (_name, error, session) => {
    db.collection.mockReturnValue({
      insertOne: vi.fn().mockRejectedValue(error),
    });

    await expect(insertRequirementDefinition(stored, session)).rejects.toBe(
      error,
    );
  });

  it("answers which of the given versions are stored", async () => {
    const toArray = vi.fn().mockResolvedValue([{ version: "1.0.0" }]);
    const find = vi.fn().mockReturnValue({ toArray });
    db.collection.mockReturnValue({ find });
    const session = {};

    await expect(
      findStoredVersions("example-grant", ["1.0.0", "1.1.0"], session),
    ).resolves.toEqual(["1.0.0"]);
    expect(find).toHaveBeenCalledWith(
      { code: "example-grant", version: { $in: ["1.0.0", "1.1.0"] } },
      expect.objectContaining({
        projection: { _id: 0, version: 1 },
        session,
      }),
    );
  });
});
