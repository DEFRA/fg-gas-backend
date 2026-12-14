import { MongoClient } from "mongodb";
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

// Its own database, so the running service's poller cannot claim the fixtures.
// The setup files have already loaded config, hence the module reset.
const DATABASE = "fg-gas-backend-config-inbox-test";
vi.stubEnv("MONGO_DATABASE", DATABASE);
vi.resetModules();

const { Inbox, InboxStatus } =
  await import("../../../src/events/models/inbox.js");
const { InboxSubscriber } =
  await import("../../../src/events/subscribers/inbox.subscriber.js");
const { clearEventHandlers, registerEventHandler } =
  await import("../../../src/events/services/event-handlers.js");
const { CONFIG_VERSION_UPDATED_EVENT_TYPE } =
  await import("../../../src/grants/events/inbound-event-types.js");
const { handleConfigVersionMessage } =
  await import("../../../src/grants/handlers/handle-config-version-message.js");
const { saveConfigVersionInboxMessageUseCase } =
  await import("../../../src/grants/use-cases/save-config-version-inbox-message.use-case.js");
const { db: serviceDb } = await import("../../../src/common/mongo-client.js");
const { config } = await import("../../../src/common/config.js");
const { logger } = await import("../../../src/common/logger.js");
const { putGrantDefinition } = await import("../../helpers/grants.js");

// The bucket the compose stack seeds, and a version whose definitions are already in it.
const BUCKET = "config-broker-local";
const GRANT = "pigs-might-fly";
const VERSION = "1.0.0";

// Shaped as SqsSubscriber hands them over: attributes from SNS, metadata from the SQS
// message itself. The real SQS hop is deliberately not driven here - the containerised
// GAS is subscribed to the same queue and would consume the message first.
const attributes = (overrides = {}) => ({
  grant: { StringValue: GRANT, DataType: "String" },
  version: { StringValue: VERSION, DataType: "String" },
  status: { StringValue: "active", DataType: "String" },
  path: { StringValue: BUCKET, DataType: "String" },
  ...overrides,
});

const metadata = (messageId) => ({
  messageId,
  sentTimeStamp: "1758106800000",
});

let client;
let db;
let inbox;
let configVersions;

beforeAll(async () => {
  expect(serviceDb.databaseName).toBe(DATABASE);
  client = await MongoClient.connect(env.MONGO_URI);
  db = client.db(DATABASE);
  inbox = db.collection("inbox");
  configVersions = db.collection("config_versions");
  registerEventHandler(
    CONFIG_VERSION_UPDATED_EVENT_TYPE,
    handleConfigVersionMessage,
  );
});

beforeEach(async () => {
  await inbox.deleteMany({});
  await configVersions.deleteMany({});
});

afterAll(async () => {
  clearEventHandlers();
  await client?.close();
});

const saveEvent = (messageId, manifest, overrides) =>
  saveConfigVersionInboxMessageUseCase(
    manifest,
    attributes(overrides),
    metadata(messageId),
  );

const handleOne = async (filter = {}) => {
  const doc = await inbox.findOne(filter);

  await new InboxSubscriber().handleEvent(Inbox.fromDocument(doc));

  return inbox.findOne({ _id: doc._id });
};

describe("config broker inbox flow", () => {
  const manifest = [
    `${GRANT}/${VERSION}/gas/gas.json`,
    `${GRANT}/${VERSION}/metadata.json`,
  ];

  // Scenario 1: the event is written to the Inbox and is NOT applied.
  it("saves the broker message to the inbox without applying it", async () => {
    await saveEvent("msg-1", manifest);

    const doc = await inbox.findOne({});
    expect(doc).toMatchObject({
      source: "CB",
      type: "config-version.updated",
      messageId: "msg-1",
      status: InboxStatus.PUBLISHED,
      segregationRef: GRANT,
      eventTime: "2025-09-17T11:00:00.000Z",
    });
    expect(doc.event.data).toMatchObject({
      grantCode: GRANT,
      version: VERSION,
      status: "active",
      s3Bucket: BUCKET,
      manifest,
    });

    await expect(configVersions.countDocuments({})).resolves.toBe(0);
  });

  it("does not save the same broker message twice", async () => {
    await saveEvent("msg-1", manifest);
    await saveEvent("msg-1", manifest);

    await expect(inbox.countDocuments({})).resolves.toBe(1);
  });

  // Scenario 2: the worker picks it up, applies it, and completes the record.
  it("applies the config version when the inbox worker picks it up", async () => {
    await saveEvent("msg-2", manifest);

    const doc = await handleOne();

    expect(doc.status).toBe("COMPLETED");
    await expect(
      configVersions.findOne({ grantCode: GRANT, version: VERSION }),
    ).resolves.toMatchObject({
      status: "active",
      s3Bucket: BUCKET,
      definitions: { grant: { s3Key: `${GRANT}/${VERSION}/gas/gas.json` } },
    });
  });

  // A broker update can legitimately contain no GAS definition.
  it.each(["", "next"])(
    "completes a manifest missing the grant definition with variant %j and applies nothing",
    async (variant) => {
      const previousVariant = config.configBroker.variant;
      config.configBroker.variant = variant;
      try {
        await saveEvent("msg-3", [`${GRANT}/${VERSION}/metadata.json`]);

        const doc = await handleOne();

        expect(doc.status).toBe("COMPLETED");
        expect(doc.completionAttempts).toBe(0);
        await expect(configVersions.countDocuments({})).resolves.toBe(0);
      } finally {
        config.configBroker.variant = previousVariant;
      }
    },
  );

  it("completes a variant notification using its default grant when the variant file is absent", async () => {
    const previousVariant = config.configBroker.variant;
    config.configBroker.variant = "next";
    try {
      await saveEvent("msg-default-fallback", manifest);

      const doc = await handleOne();

      expect(doc.status).toBe("COMPLETED");
      expect(doc.completionAttempts).toBe(0);
      await expect(
        configVersions.findOne({ grantCode: GRANT, version: VERSION }),
      ).resolves.toMatchObject({
        definitions: { grant: { s3Key: `${GRANT}/${VERSION}/gas/gas.json` } },
      });
    } finally {
      config.configBroker.variant = previousVariant;
    }
  });

  it("gives up on a message with no bucket", async () => {
    await saveEvent("msg-4", manifest, { path: undefined });

    const doc = await handleOne();

    expect(doc.status).toBe(InboxStatus.DEAD_LETTER);
    expect(doc.lastError.message).toContain("has no bucket");
    await expect(configVersions.countDocuments({})).resolves.toBe(0);
  });

  // The broker publishes a release under its folder name and again under each name in its
  // alias list, all pointing at the same files. Only the one the definition's code names
  // is recorded.
  it("records the event for the definition's code and skips the one for another code", async () => {
    const warn = vi.spyOn(logger, "warn");
    const release = [...manifest, `${GRANT}/${VERSION}/gas/agreement.json`];

    await saveEvent("msg-folder", release, {
      grant: { StringValue: "pigs-folder", DataType: "String" },
    });
    await saveEvent("msg-grant", release);

    const skipped = await handleOne({ messageId: "msg-folder" });
    const recorded = await handleOne({ messageId: "msg-grant" });

    expect(skipped.status).toBe("COMPLETED");
    expect(skipped.completionAttempts).toBe(0);
    expect(recorded.status).toBe("COMPLETED");
    expect(warn).toHaveBeenCalledWith(
      `Skipping config version: pigs-folder@${VERSION} (definition is for ${GRANT})`,
    );
    await expect(
      configVersions
        .find({}, { projection: { _id: 0, grantCode: 1 } })
        .toArray(),
    ).resolves.toEqual([{ grantCode: GRANT }]);
  });

  it("gives up on a release whose definition fails another check", async () => {
    await saveEvent(
      "msg-bad-agreement",
      [
        "woodland/1.39.1/gas/gas.json",
        `${GRANT}/${VERSION}/gas/agreement.json`,
      ],
      {
        grant: { StringValue: "woodland", DataType: "String" },
        version: { StringValue: "1.39.1", DataType: "String" },
      },
    );

    const doc = await handleOne();

    expect(doc.status).toBe(InboxStatus.DEAD_LETTER);
    expect(doc.lastError.message).toContain('does not match "woodland"');
    await expect(configVersions.countDocuments({})).resolves.toBe(0);
  });

  it("gives up on a release whose grant definition has no code", async () => {
    const { code, ...withoutCode } = JSON.parse(
      readFileSync(
        new URL(
          `../../../compose/seed/${GRANT}/${VERSION}/gas/gas.json`,
          import.meta.url,
        ),
      ),
    );
    const key = `${GRANT}/9.0.0/gas/gas.json`;
    await putGrantDefinition(key, withoutCode);
    await saveEvent("msg-no-code", [key], {
      version: { StringValue: "9.0.0", DataType: "String" },
    });

    const doc = await handleOne();

    expect(code).toBe(GRANT);
    expect(doc.status).toBe(InboxStatus.DEAD_LETTER);
    expect(doc.lastError.message).toContain('"code" is required');
    await expect(configVersions.countDocuments({})).resolves.toBe(0);
  });
});
