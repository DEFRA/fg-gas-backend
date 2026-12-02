import { describe, expect, it, vi } from "vitest";
import { db } from "../../common/mongo-client.js";
import {
  agreementsCollection,
  versionsCollection,
} from "./agreement.repository.js";
import {
  findAgreementNumberBySourceIdentity,
  findStoredAgreement,
  insertImportedAgreement,
} from "./legacy-agreement-import.repository.js";

vi.mock("../../common/mongo-client.js");

const primary = { session: "session", readPreference: "primary" };

describe("legacy Agreement import repository", () => {
  it("reads the current Agreement and then its versions from the primary", async () => {
    const calls = [];
    const findOne = vi.fn(async () => {
      calls.push("findOne");
      return { _id: "FPTT1" };
    });
    const toArray = vi.fn(async () => {
      calls.push("find");
      return [{ version: 1 }];
    });
    const sort = vi.fn().mockReturnValue({ toArray });
    const find = vi.fn(() => {
      expect(calls).toEqual(["findOne"]);
      return { sort };
    });
    db.collection.mockImplementation((name) =>
      name === agreementsCollection ? { findOne } : { find },
    );

    const result = await findStoredAgreement("FPTT1", "session");

    expect(result).toEqual({
      current: { _id: "FPTT1" },
      versions: [{ version: 1 }],
    });
    expect(calls).toEqual(["findOne", "find"]);
    expect(findOne).toHaveBeenCalledWith({ _id: "FPTT1" }, primary);
    expect(find).toHaveBeenCalledWith(
      { agreementNumber: "FPTT1" },
      { ...primary, projection: { _id: 0 } },
    );
    expect(sort).toHaveBeenCalledWith({ version: 1 });
  });

  it("finds the Agreement Number holding a source identity", async () => {
    const findOne = vi
      .fn()
      .mockResolvedValueOnce({ _id: "FPTT2" })
      .mockResolvedValueOnce(null);
    db.collection.mockReturnValue({ findOne });
    const identity = { code: "frps-private-beta", clientRef: "ref-1" };

    await expect(
      findAgreementNumberBySourceIdentity(identity, "session"),
    ).resolves.toBe("FPTT2");
    await expect(
      findAgreementNumberBySourceIdentity(identity, "session"),
    ).resolves.toBeNull();
    expect(findOne).toHaveBeenCalledWith(identity, {
      ...primary,
      projection: { _id: 1 },
    });
  });

  it("inserts the current Agreement and its versions in the session", async () => {
    const insertOne = vi.fn();
    const insertMany = vi.fn();
    db.collection.mockImplementation((name) =>
      name === versionsCollection ? { insertMany } : { insertOne },
    );
    const current = { _id: "FPTT1" };
    const versions = [{ version: 1 }];

    await insertImportedAgreement({ current, versions }, "session");

    expect(insertOne).toHaveBeenCalledWith(current, { session: "session" });
    expect(insertMany).toHaveBeenCalledWith(versions, { session: "session" });
  });
});
