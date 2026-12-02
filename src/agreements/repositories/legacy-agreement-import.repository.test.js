import { describe, expect, it, vi } from "vitest";
import { db } from "../../common/mongo-client.js";
import {
  agreementsCollection,
  versionsCollection,
} from "./agreement.repository.js";
import {
  findStoredAgreement,
  insertImportedAgreement,
} from "./legacy-agreement-import.repository.js";

vi.mock("../../common/mongo-client.js");

describe("legacy Agreement import repository", () => {
  it("reads the current Agreement and its versions in order", async () => {
    const findOne = vi.fn().mockResolvedValue({ _id: "FPTT1" });
    const toArray = vi.fn().mockResolvedValue([{ version: 1 }]);
    const sort = vi.fn().mockReturnValue({ toArray });
    const find = vi.fn().mockReturnValue({ sort });
    db.collection.mockImplementation((name) =>
      name === agreementsCollection ? { findOne } : { find },
    );

    const result = await findStoredAgreement("FPTT1", "session");

    expect(result).toEqual({
      current: { _id: "FPTT1" },
      versions: [{ version: 1 }],
    });
    expect(findOne).toHaveBeenCalledWith(
      { _id: "FPTT1" },
      { session: "session" },
    );
    expect(find).toHaveBeenCalledWith(
      { agreementNumber: "FPTT1" },
      { session: "session", projection: { _id: 0 } },
    );
    expect(sort).toHaveBeenCalledWith({ version: 1 });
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
