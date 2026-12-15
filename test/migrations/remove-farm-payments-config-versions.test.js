import { MongoClient } from "mongodb";
import { env } from "node:process";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { up } from "../../migrations/20261214120000-remove-farm-payments-config-versions.js";

vi.mock("../../src/common/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// A database of its own, so the service's own versions are never touched.
const DATABASE = "remove-farm-payments-config-versions";

let client;
let db;
let configVersions;
let applications;

beforeAll(async () => {
  client = await MongoClient.connect(env.MONGO_URI);
  db = client.db(DATABASE);
  configVersions = db.collection("config_versions");
  applications = db.collection("applications");
});

beforeEach(async () => {
  await configVersions.deleteMany({});
  await applications.deleteMany({});
});

afterAll(async () => {
  await db.dropDatabase();
  await client?.close();
});

const aVersion = (grantCode, version) => ({
  grantCode,
  version,
  status: "active",
  definitions: {
    grant: { s3Key: `farm-payments/${version}/gas/gas.json` },
  },
});

const versionsLeft = async () =>
  (await configVersions.find().toArray())
    .map(({ grantCode, version }) => `${grantCode}@${version}`)
    .sort((a, b) => a.localeCompare(b));

describe("20261214120000-remove-farm-payments-config-versions", () => {
  it("removes every farm-payments version and keeps every other", async () => {
    await configVersions.insertMany([
      aVersion("farm-payments", "1.2.5"),
      aVersion("farm-payments", "1.2.6"),
      aVersion("frps-private-beta", "1.2.5"),
      aVersion("frps-private-beta", "1.2.6"),
      aVersion("woodland", "1.0.0"),
    ]);

    await up(db);

    await expect(versionsLeft()).resolves.toEqual([
      "frps-private-beta@1.2.5",
      "frps-private-beta@1.2.6",
      "woodland@1.0.0",
    ]);
  });

  it("changes nothing when run again", async () => {
    await configVersions.insertOne(aVersion("frps-private-beta", "1.2.6"));

    await up(db);
    await up(db);

    await expect(versionsLeft()).resolves.toEqual(["frps-private-beta@1.2.6"]);
  });

  it("keeps every version while an application has grant code farm-payments", async () => {
    await configVersions.insertMany([
      aVersion("farm-payments", "1.2.6"),
      aVersion("frps-private-beta", "1.2.6"),
    ]);
    await applications.insertMany([
      { code: "farm-payments", clientRef: "fp-1" },
      { code: "farm-payments", clientRef: "fp-2" },
      { code: "frps-private-beta", clientRef: "frps-1" },
    ]);

    await expect(up(db)).rejects.toThrow(
      "2 applications have grant code farm-payments, so its config versions were kept",
    );

    await expect(versionsLeft()).resolves.toEqual([
      "farm-payments@1.2.6",
      "frps-private-beta@1.2.6",
    ]);
  });
});
