import { afterEach, describe, expect, it, vi } from "vitest";
import { config } from "../../common/config.js";
import { db } from "../../common/mongo-client.js";
import { FifoLock } from "../models/fifo-lock.js";
import {
  cleanupStaleLocks,
  freeFifoLock,
  getFifoLocks,
  setFifoLock,
} from "./fifo-lock.repository.js";

vi.mock("../../common/mongo-client.js");

const ACTOR = "INBOX";

describe("fifo-lock.repository", () => {
  afterEach(() => {
    vi.resetAllMocks();
    vi.useRealTimers();
  });
  it("should set a FifoLock", async () => {
    const mockDate = new Date(2026, 1, 1);
    vi.setSystemTime(mockDate);
    const updateOne = vi.fn();
    db.collection.mockReturnValue({
      updateOne,
    });
    updateOne.mockResolvedValue({ upsertedCount: 1, modifiedCount: 0 });
    const acquired = await setFifoLock(ACTOR, "1234");
    expect(acquired).toBe(true);
    expect(updateOne).toHaveBeenCalledWith(
      { locked: false, segregationRef: "1234", actor: ACTOR },
      {
        $set: {
          lockedAt: mockDate,
          locked: true,
        },
      },
      { upsert: true },
    );
  });

  it("acquires an existing free lock", async () => {
    db.collection.mockReturnValue({
      updateOne: vi
        .fn()
        .mockResolvedValue({ upsertedCount: 0, modifiedCount: 1 }),
    });
    expect(await setFifoLock(ACTOR, "1234")).toBe(true);
  });

  it("does not acquire when nothing was modified or upserted", async () => {
    db.collection.mockReturnValue({
      updateOne: vi
        .fn()
        .mockResolvedValue({ upsertedCount: 0, modifiedCount: 0 }),
    });
    expect(await setFifoLock(ACTOR, "1234")).toBe(false);
  });

  it("does not acquire when another worker holds the lock", async () => {
    const error = Object.assign(new Error("E11000 duplicate key error"), {
      code: 11000,
      keyPattern: { segregationRef: 1, actor: 1 },
      keyValue: { segregationRef: "1234", actor: ACTOR },
    });
    db.collection.mockReturnValue({
      updateOne: vi.fn().mockRejectedValue(error),
    });
    expect(await setFifoLock(ACTOR, "1234")).toBe(false);
  });

  it("rethrows a duplicate key error on another index", async () => {
    const error = Object.assign(new Error("E11000 duplicate key error"), {
      code: 11000,
      keyPattern: { _id: 1 },
    });
    db.collection.mockReturnValue({
      updateOne: vi.fn().mockRejectedValue(error),
    });
    await expect(setFifoLock(ACTOR, "1234")).rejects.toBe(error);
  });

  it("rethrows other errors", async () => {
    const error = Object.assign(new Error("not primary"), { code: 10107 });
    db.collection.mockReturnValue({
      updateOne: vi.fn().mockRejectedValue(error),
    });
    await expect(setFifoLock(ACTOR, "1234")).rejects.toBe(error);
  });

  it("should getFifoLocks", async () => {
    vi.spyOn(FifoLock, "fromDocument");
    const mockedDocuments = [
      FifoLock.createMock({
        _id: "1234",
        segregationRef: "client-id-1234",
        actor: "INBOX",
      }),
      FifoLock.createMock({
        _id: "1235",
        segregationRef: "client-id-5678",
        actor: "INBOX",
      }),
      FifoLock.createMock({
        _id: "1236",
        segregationRef: "client-id-7899",
        actor: "OUTBOX",
      }),
    ];
    const toArray = vi
      .fn()
      .mockResolvedValue([mockedDocuments[0], mockedDocuments[1]]);
    const find = vi.fn().mockReturnValue({ toArray });
    db.collection.mockReturnValue({
      find,
    });

    const results = await getFifoLocks(ACTOR);
    expect(results).toHaveLength(2);
    expect(find).toHaveBeenCalledWith({ actor: ACTOR, locked: true });
    expect(toArray).toHaveBeenCalledTimes(1);
    expect(FifoLock.fromDocument).toHaveBeenCalledTimes(2);
  });

  it("should free a FifoLock", async () => {
    const updateOne = vi.fn();
    db.collection.mockReturnValue({
      updateOne,
    });
    await freeFifoLock(ACTOR, "1234");
    expect(updateOne).toHaveBeenCalledWith(
      { segregationRef: "1234", actor: ACTOR },
      {
        $set: {
          lockedAt: null,
          locked: false,
        },
      },
    );
  });

  it("should cleanup stale locks older than TTL", async () => {
    const mockDate = new Date("2026-01-15T12:00:00.000Z");
    vi.setSystemTime(mockDate);

    const updateMany = vi.fn().mockResolvedValue({ modifiedCount: 2 });
    db.collection.mockReturnValue({
      updateMany,
    });

    const result = await cleanupStaleLocks();

    const expectedStaleThreshold = new Date(
      mockDate.getTime() - config.fifoLock.ttlMs,
    );

    expect(updateMany).toHaveBeenCalledWith(
      {
        locked: true,
        lockedAt: { $lt: expectedStaleThreshold },
      },
      {
        $set: {
          lockedAt: null,
          locked: false,
        },
      },
    );
    expect(result.modifiedCount).toBe(2);
  });

  it("should return zero modified count when no stale locks exist", async () => {
    const mockDate = new Date("2026-01-15T12:00:00.000Z");
    vi.setSystemTime(mockDate);

    const updateMany = vi.fn().mockResolvedValue({ modifiedCount: 0 });
    db.collection.mockReturnValue({
      updateMany,
    });

    const result = await cleanupStaleLocks();

    expect(result.modifiedCount).toBe(0);
  });
});
