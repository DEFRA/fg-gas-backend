import { ObjectId } from "mongodb";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../../common/config.js";
import { logger } from "../../common/logger.js";
import { editUpdate } from "../event-edit.js";
import { purgeUpdate } from "../event-purge.js";
import { redriveUpdate } from "../event-redrive.js";
import { db } from "../../common/mongo-client.js";
import { Outbox, OutboxStatus } from "../models/outbox.js";
import {
  claimEvents,
  deadLetterEvent,
  editPayloadById,
  findById,
  findEditableById,
  findNextMessage,
  findProgressById,
  findStatusById,
  insertMany,
  purgeById,
  redriveById,
  update,
  countDeadLetters,
  updateDeadEvents,
  updateExpiredEvents,
  updateFailedEvents,
  updateResubmittedEvents,
} from "./outbox.repository.js";
import {
  claimExpiredUpdate,
  deadLetterUpdate,
  saveUpdate,
} from "../event-history.js";

vi.mock("../../common/mongo-client.js");

const MAX_TIME = { maxTimeMS: config.adminReadTimeoutMs };

describe("outbox.repository", () => {
  describe("deadLetterRecord", () => {
    it("should DLQ a given record", async () => {
      const mockUpdateOne = vi.fn().mockResolvedValueOnce({
        modifiedCount: 1,
      });
      db.collection.mockReturnValue({
        updateOne: mockUpdateOne,
      });

      const record = {
        _id: "12345",
      };

      await deadLetterEvent(record);

      expect(mockUpdateOne).toHaveBeenCalledWith(
        {
          _id: record._id,
          status: OutboxStatus.PUBLISHED,
          claimedBy: null,
        },
        deadLetterUpdate(expect.any(String)),
      );
    });
  });

  describe("findNextMessage", () => {
    it("should return a document when one is available", async () => {
      const mockDocument = {
        _id: "1234",
        status: OutboxStatus.PUBLISHED,
        segregationRef: "ref_1",
      };
      const findOne = vi.fn().mockResolvedValue(mockDocument);
      db.collection.mockReturnValue({
        findOne,
        aggregate: vi
          .fn()
          .mockReturnValue({ next: vi.fn().mockResolvedValue(null) }),
      });

      const result = await findNextMessage(["locked_ref"]);

      expect(result).toEqual(mockDocument);
      expect(findOne).toHaveBeenCalledWith(
        {
          status: OutboxStatus.PUBLISHED,
          claimedBy: null,
          completionAttempts: { $lt: config.outbox.outboxMaxRetries },
          segregationRef: { $nin: ["locked_ref"] },
          $or: [
            { deliverySequence: { $exists: false } },
            { segregationRef: { $in: [null, ""] } },
          ],
        },
        {
          sort: { publicationDate: 1 },
          projection: { segregationRef: 1, publicationDate: 1 },
        },
      );
    });

    it("should return null when no document is found", async () => {
      const findOne = vi.fn().mockResolvedValue(null);
      db.collection.mockReturnValue({
        findOne,
        aggregate: vi
          .fn()
          .mockReturnValue({ next: vi.fn().mockResolvedValue(null) }),
      });
      vi.spyOn(logger, "info");

      const result = await findNextMessage(["ref_1", "ref_2"]);

      expect(result).toBeNull();
    });
  });

  describe("insertMany", () => {
    it("should insert events", async () => {
      const mockInsertMany = vi.fn().mockResolvedValueOnce({
        modifiedCount: 1,
      });
      db.collection.mockReturnValue({
        insertMany: mockInsertMany,
      });

      const events = [
        new Outbox({
          target: "arn:some:arn:value",
          event: {
            clientRef: "1234-7778",
          },
          segregationRef: "seg-ref-1",
        }),
        new Outbox({
          target: "arn:some:other:value",
          event: {
            clientRef: "0987-1234",
          },
          segregationRef: "seg-ref-2",
        }),
      ];

      const mockSession = vi.fn();

      await insertMany(events, mockSession);

      expect(mockInsertMany).toHaveBeenCalledWith(
        events.map((event) => ({
          ...event.toDocument(),
          publicationDate: expect.any(Date),
        })),
        { session: mockSession },
      );
    });
  });

  describe("claimEvents", () => {
    it("should fetch any pending events", async () => {
      const claimedBy = randomUUID();
      const mockDocument = {
        _id: "1234",
        publicationDate: new Date(),
        target: "arn:an:arn:value",
        event: {
          clientRef: "1234-5668",
        },
        completionAttempts: 1,
        status: OutboxStatus.PUBLISHED,
        segregationRef: "seg-ref-1",
      };
      const findOneAndUpdateMock = vi.fn();
      findOneAndUpdateMock
        .mockResolvedValueOnce(mockDocument)
        .mockResolvedValueOnce(null);

      db.collection.mockReturnValue({ findOneAndUpdate: findOneAndUpdateMock });

      const results = await claimEvents(claimedBy);
      expect(results[0]).toBeInstanceOf(Outbox);
      expect(results).toHaveLength(1);
    });

    it("stops claiming unordered events when none are ready", async () => {
      const findOneAndUpdate = vi.fn().mockResolvedValue(null);
      db.collection.mockReturnValue({
        findOne: vi.fn().mockResolvedValue(null),
        findOneAndUpdate,
      });

      expect(await claimEvents("worker", "test-group")).toEqual([]);
      expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    });
  });

  describe("update", () => {
    it("saves an event only while its claim is held", async () => {
      const mockUpdate = vi.fn();
      db.collection.mockReturnValue({ updateOne: mockUpdate });
      const claimedBy = randomUUID();
      const event = Outbox.createMock({ _id: randomUUID() });
      event.markAsFailed(new Error("boom"));

      await update(event, claimedBy);

      expect(mockUpdate).toHaveBeenCalledWith(
        { _id: event._id, claimedBy },
        saveUpdate(event.save),
      );
    });

    it("refuses to save an event nobody delivered", async () => {
      const mockUpdate = vi.fn();
      db.collection.mockReturnValue({ updateOne: mockUpdate });

      await expect(update(Outbox.createMock(), randomUUID())).rejects.toThrow(
        "no pending save",
      );
      expect(mockUpdate).not.toHaveBeenCalled();
    });
  });

  describe("updateExpiredEvents", () => {
    it("should call updateMany", async () => {
      const updateMany = vi.fn().mockResolvedValue({});
      db.collection.mockReturnValue({
        updateMany,
      });

      await updateExpiredEvents();

      expect(updateMany).toHaveBeenCalledWith(
        {
          claimExpiresAt: {
            $lt: expect.any(Date),
          },
          status: {
            $nin: [OutboxStatus.DEAD_LETTER, "COMPLETED", OutboxStatus.PURGED],
          },
        },
        claimExpiredUpdate(OutboxStatus.FAILED, expect.any(String)),
      );
    });
  });

  describe("updateFailedEvents", () => {
    it("should call updateMany", async () => {
      const updateMany = vi.fn().mockResolvedValue({});
      db.collection.mockReturnValue({
        updateMany,
      });

      await updateFailedEvents();

      expect(updateMany).toHaveBeenCalledWith(
        {
          status: OutboxStatus.FAILED,
        },
        {
          $set: {
            status: OutboxStatus.RESUBMITTED,
            claimedBy: null,
            claimExpiresAt: null,
          },
        },
      );
    });
  });

  describe("updateResubmittedEvents", () => {
    it("should call updateMany", async () => {
      const updateMany = vi.fn().mockResolvedValue({});
      db.collection.mockReturnValue({
        updateMany,
      });
      await updateResubmittedEvents();

      expect(updateMany).toHaveBeenCalledWith(
        {
          status: { $in: [OutboxStatus.RESUBMITTED, OutboxStatus.STAGED] },
        },
        {
          $set: {
            status: OutboxStatus.PUBLISHED,
            claimExpiresAt: null,
            claimedBy: null,
          },
        },
      );
    });
  });

  it("should count dead letters by status", async () => {
    const countDocuments = vi.fn().mockResolvedValue(3);
    db.collection.mockReturnValue({ countDocuments });

    expect(await countDeadLetters()).toBe(3);

    expect(countDocuments).toHaveBeenCalledWith({ status: "DEAD_LETTER" });
  });

  describe("updateDeadEvents", () => {
    it("should call updateMany", async () => {
      const MAX_RETRIES = config.outbox.outboxMaxRetries;
      const updateMany = vi.fn().mockResolvedValue({});
      db.collection.mockReturnValue({
        updateMany,
      });
      const mockDate = new Date(20245, 10, 9);
      vi.setSystemTime(mockDate);
      await updateDeadEvents();
      expect(updateMany).toBeCalledWith(
        {
          completionAttempts: { $gte: MAX_RETRIES },
          status: {
            $nin: [OutboxStatus.DEAD_LETTER, "COMPLETED", OutboxStatus.PURGED],
          },
        },
        deadLetterUpdate(expect.any(String)),
      );
    });
  });
});

describe("outbox.repository detail and redrive", () => {
  const ID = "665f1c2e9a1b2c3d4e5f6a7b";

  it("reads the whole document by id, projecting the claim token away", async () => {
    const doc = { _id: new ObjectId(ID), event: { id: "evt-1" } };
    const findOne = vi.fn().mockResolvedValue(doc);
    db.collection.mockReturnValue({ findOne });

    expect(await findById(ID)).toBe(doc);
    expect(findOne).toHaveBeenCalledWith(
      { _id: new ObjectId(ID) },
      { projection: { claimedBy: 0 }, ...MAX_TIME, readPreference: "primary" },
    );
  });

  it("returns null when there is no such row", async () => {
    db.collection.mockReturnValue({
      findOne: vi.fn().mockResolvedValue(null),
    });

    expect(await findById(ID)).toBeNull();
  });

  it("reads only the status for the 404-vs-409 decision", async () => {
    const findOne = vi.fn().mockResolvedValue({ status: "COMPLETED" });
    db.collection.mockReturnValue({ findOne });

    expect(await findStatusById(ID)).toBe("COMPLETED");
    expect(findOne).toHaveBeenCalledWith(
      { _id: new ObjectId(ID) },
      { projection: { status: 1 } },
    );
  });

  it("reads a row's progress without its payload", async () => {
    const progress = { status: "FAILED", completionAttempts: 2 };
    const findOne = vi.fn().mockResolvedValue(progress);
    db.collection.mockReturnValue({ findOne });

    expect(await findProgressById(ID)).toBe(progress);
    expect(findOne).toHaveBeenCalledWith(
      { _id: new ObjectId(ID) },
      {
        projection: { _id: 0, status: 1, completionAttempts: 1 },
        ...MAX_TIME,
        readPreference: "primary",
      },
    );
  });

  it("returns a null status for an unknown id", async () => {
    db.collection.mockReturnValue({
      findOne: vi.fn().mockResolvedValue(null),
    });

    expect(await findStatusById(ID)).toBeNull();
  });

  it("redrives with a single conditional update fenced on the redrivable statuses", async () => {
    const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
    db.collection.mockReturnValue({ updateOne });

    expect(await redriveById(ID, { by: null })).toBe(true);
    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(updateOne).toHaveBeenCalledWith(
      {
        _id: new ObjectId(ID),
        status: { $in: [OutboxStatus.DEAD_LETTER, OutboxStatus.PURGED] },
        $or: [
          { status: OutboxStatus.DEAD_LETTER },
          { deliverySequence: { $exists: false } },
        ],
      },
      redriveUpdate(OutboxStatus.RESUBMITTED, {
        at: expect.any(String),
        by: null,
      }),
      {},
    );
  });

  it("answers false when the conditional update matched nothing", async () => {
    db.collection.mockReturnValue({
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 0 }),
    });

    expect(await redriveById(ID, { by: null })).toBe(false);
  });

  describe("purgeById", () => {
    const PURGED_AT = new Date("2026-09-21T09:00:00.000Z");
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(PURGED_AT);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("purges with a single conditional update fenced on DEAD_LETTER", async () => {
      const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
      db.collection.mockReturnValue({ updateOne });

      expect(
        await purgeById(ID, {
          by: "donatas",
          reasonCode: "BROKEN_PAYLOAD",
          note: "the payload lost its clientRef",
        }),
      ).toBe(true);
      expect(updateOne).toHaveBeenCalledTimes(1);
      expect(updateOne).toHaveBeenCalledWith(
        { _id: new ObjectId(ID), status: OutboxStatus.DEAD_LETTER },
        purgeUpdate(OutboxStatus.PURGED, {
          at: PURGED_AT.toISOString(),
          by: "donatas",
          reasonCode: "BROKEN_PAYLOAD",
          note: "the payload lost its clientRef",
          retentionDays: config.events.retentionDays,
        }),
        {},
      );
    });

    // The purge and its audit event commit together, so the update joins the
    // use case's transaction.
    it("issues the update on the session it is given", async () => {
      const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
      db.collection.mockReturnValue({ updateOne });
      const session = {};

      await purgeById(ID, { reasonCode: "SENT_IN_ERROR", session });

      expect(updateOne.mock.calls[0][2]).toEqual({ session });
    });

    it("answers false when the conditional update matched nothing", async () => {
      db.collection.mockReturnValue({
        updateOne: vi.fn().mockResolvedValue({ matchedCount: 0 }),
      });

      expect(await purgeById(ID, { reasonCode: "OTHER", note: "n" })).toBe(
        false,
      );
    });
  });
});

describe("outbox.repository payload edits", () => {
  const ID = "665f1c2e9a1b2c3d4e5f6a7b";
  const EDITED_AT = new Date("2026-09-23T14:08:00.000Z");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(EDITED_AT);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const anEdit = (overrides = {}) => ({
    revision: 0,
    event: { id: "evt-1", time: "2026-06-16T10:00:00.000Z", data: { a: 2 } },
    by: "donatas",
    note: "a was wrong",
    ...overrides,
  });

  it("reads what an edit decides on, in the transaction", async () => {
    const doc = { status: "DEAD_LETTER", event: { id: "evt-1" } };
    const findOne = vi.fn().mockResolvedValue(doc);
    db.collection.mockReturnValue({ findOne });
    const session = {};

    expect(await findEditableById(ID, session)).toBe(doc);
    expect(findOne).toHaveBeenCalledWith(
      { _id: new ObjectId(ID) },
      {
        projection: {
          status: 1,
          event: 1,
          payloadRevision: 1,
          deliverySequence: 1,
        },
        session,
      },
    );
  });

  it("fences the write on a redrivable status and no revision for revision 0", async () => {
    const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
    db.collection.mockReturnValue({ updateOne });

    expect(await editPayloadById(ID, anEdit())).toBe(true);
    expect(updateOne.mock.calls[0][0]).toEqual({
      _id: new ObjectId(ID),
      status: { $in: [OutboxStatus.DEAD_LETTER, OutboxStatus.PURGED] },
      $or: [
        { status: OutboxStatus.DEAD_LETTER },
        { deliverySequence: { $exists: false } },
      ],
      payloadRevision: { $exists: false },
    });
  });

  it("fences on the stored counter after the first edit", async () => {
    const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
    db.collection.mockReturnValue({ updateOne });

    await editPayloadById(ID, anEdit({ revision: 2 }));

    expect(updateOne.mock.calls[0][0].payloadRevision).toBe(2);
    expect(updateOne.mock.calls[0][1][0].$set.payloadRevision).toBe(3);
  });

  it("records the edit and leaves the status alone", async () => {
    const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
    db.collection.mockReturnValue({ updateOne });

    await editPayloadById(ID, anEdit());

    expect(updateOne.mock.calls[0][1]).toEqual(
      editUpdate({
        at: EDITED_AT.toISOString(),
        event: anEdit().event,
        by: "donatas",
        note: "a was wrong",
        revision: 0,
      }),
    );
  });

  it("issues the write on the session it is given", async () => {
    const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
    db.collection.mockReturnValue({ updateOne });
    const session = {};

    await editPayloadById(ID, anEdit({ session }));

    expect(updateOne.mock.calls[0][2]).toEqual({ session });
  });

  it("answers false when the fence matched nothing", async () => {
    db.collection.mockReturnValue({
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 0 }),
    });

    expect(await editPayloadById(ID, anEdit())).toBe(false);
  });

  it("sets no inbox columns on an outbox row", async () => {
    const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
    db.collection.mockReturnValue({ updateOne });

    await editPayloadById(ID, anEdit());

    expect(updateOne.mock.calls[0][1][0].$set).not.toHaveProperty("eventTime");
    expect(updateOne.mock.calls[0][1][0].$set).not.toHaveProperty("type");
  });
});
