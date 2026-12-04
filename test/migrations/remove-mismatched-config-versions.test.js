import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { MongoClient, ObjectId } from "mongodb";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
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
import { up } from "../../migrations/20261204120000-remove-mismatched-config-versions.js";
import { config } from "../../src/common/config.js";
import { logger } from "../../src/common/logger.js";

// A database of its own, so the service's own versions are never touched.
const DATABASE = "remove-mismatched-config-versions";
const BUCKET = "config-broker-local";

const s3Client = new S3Client({
  region: config.region,
  endpoint: config.awsEndpointUrl,
  forcePathStyle: true,
});

const seedDefinition = JSON.parse(
  readFileSync(
    new URL(
      "../../compose/seed/pigs-might-fly/1.0.0/gas/gas.json",
      import.meta.url,
    ),
  ),
);

let client;
let db;
let folder;
let grantCode;

beforeAll(async () => {
  client = await MongoClient.connect(env.MONGO_URI);
  db = client.db(DATABASE);
});

afterAll(async () => {
  await db.dropDatabase();
  await client?.close();
});

// The farm-payments folder holds the frps-private-beta definition, and the
// broker publishes it under both codes.
beforeEach(async () => {
  const suffix = randomUUID().slice(0, 8);
  folder = `farm-payments-${suffix}`;
  grantCode = `frps-private-beta-${suffix}`;
  await Promise.all(
    [
      "config_versions",
      "grants",
      "applications",
      "agreements__agreements",
      "agreements__versions",
      "entitlements",
    ].map((name) => db.collection(name).deleteMany({})),
  );
});

const gasKey = (version) => `${folder}/${version}/gas/gas.json`;

const putFile = (key, body) =>
  s3Client.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: key,
      Body: typeof body === "string" ? body : JSON.stringify(body),
      ContentType: "application/json",
    }),
  );

const aVersion = (code, version, s3Key) => ({
  _id: new ObjectId(),
  grantCode: code,
  version,
  status: "active",
  s3Bucket: s3Key && BUCKET,
  definitions: {
    grant: { s3Key, fetchStatus: "pending", fetchAttempts: 0 },
  },
});

const publish = async (version) => {
  await putFile(gasKey(version), { ...seedDefinition, code: grantCode });

  return [
    aVersion(folder, version, gasKey(version)),
    aVersion(grantCode, version, gasKey(version)),
  ];
};

const versionsLeft = async () =>
  (await db.collection("config_versions").find().toArray())
    .map(({ grantCode: code, version }) => `${code}@${version}`)
    .sort((a, b) => a.localeCompare(b));

describe("20261204120000-remove-mismatched-config-versions", () => {
  it("removes the versions whose definition is for another code, and keeps the definition's own", async () => {
    const info = vi.spyOn(logger, "info");
    await db
      .collection("config_versions")
      .insertMany([...(await publish("1.3.0")), ...(await publish("1.2.6"))]);

    await up(db);

    await expect(versionsLeft()).resolves.toEqual([
      `${grantCode}@1.2.6`,
      `${grantCode}@1.3.0`,
    ]);
    expect(info).toHaveBeenCalledWith(
      `Removed 2 config versions whose definition is for another code: ${folder}@1.2.6, ${folder}@1.3.0`,
    );
  });

  it("keeps a version whose grant is stored under its own code without reading its definition", async () => {
    const warn = vi.spyOn(logger, "warn");
    await db
      .collection("config_versions")
      .insertOne(aVersion(grantCode, "2.0.0", gasKey("2.0.0")));
    await db
      .collection("grants")
      .insertOne({ code: grantCode, version: "2.0.0" });

    await up(db);

    await expect(versionsLeft()).resolves.toEqual([`${grantCode}@2.0.0`]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps a version with no definition file", async () => {
    await db
      .collection("config_versions")
      .insertOne(aVersion(folder, "0.0.0", null));

    await up(db);

    await expect(versionsLeft()).resolves.toEqual([`${folder}@0.0.0`]);
  });

  it.each([
    ["cannot be read", async () => {}],
    ["will not build", (key) => putFile(key, { code: "farm-payments" })],
  ])(
    "keeps and counts the versions whose definition %s",
    async (_, arrange) => {
      const warn = vi.spyOn(logger, "warn");
      await arrange(gasKey("3.0.0"));
      await db
        .collection("config_versions")
        .insertOne(aVersion(folder, "3.0.0", gasKey("3.0.0")));

      await up(db);

      await expect(versionsLeft()).resolves.toEqual([`${folder}@3.0.0`]);
      expect(warn).toHaveBeenCalledWith(
        "1 config versions were left as stored: their definition could not be read or built",
      );
    },
  );

  it.each([
    [
      "an application",
      "applications",
      (code) => ({ code, currentConfigVersion: "1.2.6" }),
    ],
    [
      "an agreement",
      "agreements__agreements",
      (code) => ({ code, configVersion: "1.2.6" }),
    ],
    [
      "an agreement version",
      "agreements__versions",
      (code) => ({ snapshot: { code, configVersion: "1.2.6" } }),
    ],
    [
      "an entitlement",
      "entitlements",
      (code) => ({ code, configVersion: "1.2.6" }),
    ],
  ])(
    "keeps and names a mismatched version %s is on",
    async (_, collection, record) => {
      const warn = vi.spyOn(logger, "warn");
      await db.collection("config_versions").insertMany(await publish("1.2.6"));
      await db.collection(collection).insertOne(record(folder));

      await up(db);

      await expect(versionsLeft()).resolves.toEqual([
        `${folder}@1.2.6`,
        `${grantCode}@1.2.6`,
      ]);
      expect(warn).toHaveBeenCalledWith(
        `1 config versions whose definition is for another code were left as stored, as records are on them: ${folder}@1.2.6`,
      );
    },
  );

  it("changes nothing when run again", async () => {
    const info = vi.spyOn(logger, "info");
    await db.collection("config_versions").insertMany(await publish("1.2.6"));
    await up(db);

    await up(db);

    await expect(versionsLeft()).resolves.toEqual([`${grantCode}@1.2.6`]);
    expect(info).toHaveBeenLastCalledWith(
      "Removed 0 config versions whose definition is for another code: none",
    );
  });
});
