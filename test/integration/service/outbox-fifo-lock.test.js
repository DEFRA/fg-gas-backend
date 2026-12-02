import { MongoClient } from "mongodb";
import { env } from "node:process";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// FGP-1663: competing OUTBOX workers on the same segregation reference.
// Its own database, so the running service's poller cannot claim the fixtures.
// The setup files have already loaded config, hence the module reset.
const DATABASE = "fg-gas-backend-outbox-fifo-lock-test";
vi.stubEnv("MONGO_DATABASE", DATABASE);
vi.resetModules();

const { Outbox, OutboxStatus } =
  await import("../../../src/events/models/outbox.js");
const { freeFifoLock, setFifoLock } =
  await import("../../../src/events/repositories/fifo-lock.repository.js");
const { config } = await import("../../../src/common/config.js");
const { logger } = await import("../../../src/common/logger.js");
const { OutboxSubscriber } =
  await import("../../../src/events/subscribers/outbox.subscriber.js");
const { db: serviceDb, mongoClient } =
  await import("../../../src/common/mongo-client.js");

const ACTOR = OutboxSubscriber.ACTOR;
const REF = "ref_1";

let client;
let db;
let outbox, fifo;

beforeAll(async () => {
  expect(serviceDb.databaseName).toBe(DATABASE);
  client = await MongoClient.connect(env.MONGO_URI);
  db = client.db(DATABASE);
  outbox = db.collection("outbox");
  fifo = db.collection("fifo_locks");
  // The index that turns a held lock into E11000, as created by
  // migrations/20260123122700-add-fifo-lock-collection.js.
  await fifo.createIndex({ segregationRef: 1, actor: 1 }, { unique: true });
});

beforeEach(async () => {
  await fifo.deleteMany({});
  await outbox.deleteMany({});
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db?.dropDatabase();
  await client?.close();
  await mongoClient.close();
  vi.unstubAllEnvs();
});

const lockDoc = () => fifo.findOne({ segregationRef: REF, actor: ACTOR });

const insertPendingEvents = async (ids) => {
  const start = Date.now() - 10_000;
  await outbox.insertMany(
    // Stored as written, then dated apart: toDocument() stamps the current time.
    ids.map((id, i) => ({
      ...Outbox.createMock({ _id: id, segregationRef: REF }).toDocument(),
      publicationDate: new Date(start + i * 1000),
    })),
  );
};

// Records what a subscriber would deliver, in order, without sending it.
const recordDeliveries = () => {
  const delivered = [];
  vi.spyOn(OutboxSubscriber.prototype, "processEvents").mockImplementation(
    async (events) => {
      delivered.push(...events.map((e) => e._id));
    },
  );
  return delivered;
};

describe("OUTBOX FIFO lock contention", () => {
  it("lets exactly one of two competing claimants acquire the lock", async () => {
    const results = await Promise.all([
      setFifoLock(ACTOR, REF),
      setFifoLock(ACTOR, REF),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(
      await fifo.countDocuments({ segregationRef: REF, actor: ACTOR }),
    ).toBe(1);
    expect((await lockDoc()).locked).toBe(true);
  });

  it("does not acquire, throw or release when another worker holds the lock", async () => {
    expect(await setFifoLock(ACTOR, REF)).toBe(true);
    const held = await lockDoc();

    await expect(setFifoLock(ACTOR, REF)).resolves.toBe(false);

    expect(await lockDoc()).toEqual(held);
  });

  it("leaves the holder's lock and pending events alone when the loser skips the reference", async () => {
    await insertPendingEvents(["1", "2"]);
    expect(await setFifoLock(ACTOR, REF)).toBe(true);
    const held = await lockDoc();
    const delivered = recordDeliveries();

    await new OutboxSubscriber().processWithLock("loser-token", REF);

    expect(delivered).toEqual([]);
    expect(await lockDoc()).toEqual(held);
    const events = await outbox.find({ segregationRef: REF }).toArray();
    expect(events.map((e) => e.status)).toEqual([
      OutboxStatus.PUBLISHED,
      OutboxStatus.PUBLISHED,
    ]);
    expect(events.every((e) => e.claimedBy === null)).toBe(true);
  });

  it("processes pending events in order once the holder releases the lock", async () => {
    await insertPendingEvents(["1", "2"]);
    expect(await setFifoLock(ACTOR, REF)).toBe(true);
    const delivered = recordDeliveries();
    const subscriber = new OutboxSubscriber();

    await subscriber.processWithLock("loser-token", REF);
    expect(delivered).toEqual([]);

    await freeFifoLock(ACTOR, REF);
    await subscriber.processWithLock("later-token", REF);

    expect(delivered).toEqual(["1", "2"]);
    expect((await lockDoc()).locked).toBe(false);
  });

  it("reclaims a lock left by a crashed holder once it is stale", async () => {
    await fifo.insertOne({
      segregationRef: REF,
      actor: ACTOR,
      locked: true,
      lockedAt: new Date(Date.now() - config.fifoLock.ttlMs - 1000),
    });
    await insertPendingEvents(["1"]);
    const delivered = recordDeliveries();
    const subscriber = new OutboxSubscriber();

    await subscriber.processWithLock("token-before-cleanup", REF);
    expect(delivered).toEqual([]);

    await subscriber.cleanupStaleLocks(ACTOR);
    await subscriber.processWithLock("token-after-cleanup", REF);

    expect(delivered).toEqual(["1"]);
  });

  it("keeps polling, with housekeeping, and logs no polling error under contention", async () => {
    await insertPendingEvents(["1"]);
    // Held by another worker but not yet visible to this one's lock list, so
    // the poller picks the reference and loses the race to acquire it.
    await fifo.insertOne({
      segregationRef: REF,
      actor: ACTOR,
      locked: true,
      lockedAt: new Date(),
    });
    vi.spyOn(OutboxSubscriber.prototype, "getNextAvailable").mockResolvedValue(
      REF,
    );
    const housekeeping = vi.spyOn(
      OutboxSubscriber.prototype,
      "cleanupStaleLocks",
    );
    const processWithLock = vi.spyOn(
      OutboxSubscriber.prototype,
      "processWithLock",
    );
    vi.spyOn(logger, "error");
    const delivered = recordDeliveries();

    const subscriber = new OutboxSubscriber();
    subscriber.start();
    try {
      await vi.waitFor(() => expect(housekeeping).toHaveBeenCalledTimes(2), {
        timeout: 5000,
        interval: 20,
      });
    } finally {
      subscriber.stop();
    }

    expect(processWithLock).toHaveBeenCalledWith(expect.any(String), REF);
    expect(logger.error).not.toHaveBeenCalledWith(
      expect.anything(),
      "Error polling outbox",
    );
    expect(delivered).toEqual([]);
    expect((await lockDoc()).locked).toBe(true);
  });
});
