import { ObjectId } from "mongodb";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../../common/config.js";
import { editUpdate } from "../event-edit.js";
import { purgeUpdate } from "../event-purge.js";
import { redriveUpdate } from "../event-redrive.js";
import { db } from "../../common/mongo-client.js";
import { Inbox, InboxStatus } from "../models/inbox.js";
import {
  claimEvents,
  deadLetterEvent,
  editPayloadById,
  findById,
  findEditableById,
  findByMessageId,
  findNextMessage,
  findProgressById,
  findStatusById,
  insertMany,
  insertOne,
  processExpiredEvents,
  purgeById,
  redriveById,
  update,
  countDeadLetters,
  updateDeadEvents,
  updateFailedEvents,
  updateResubmittedEvents,
} from "./inbox.repository.js";
import {
  claimExpiredUpdate,
  deadLetterUpdate,
  saveUpdate,
} from "../event-history.js";

vi.mock("../../common/mongo-client.js");

const MAX_TIME = { maxTimeMS: config.adminReadTimeoutMs };

const createMockInbox = (id, time) => {
  return Inbox.createMock({
    _id: id,
    event: {
      time,
    },
  });
};

describe("inbox.repository", () => {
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
          status: InboxStatus.PUBLISHED,
          claimedBy: null,
        },
        deadLetterUpdate(expect.any(String)),
      );
    });
  });

  it("should find next message excluding locked segregationRefs", async () => {
    const lockIds = ["ref-1", "ref-2"];
    const mockDoc = { _id: "1" };
    const findOne = vi.fn().mockResolvedValue(mockDoc);

    db.collection.mockReturnValue({ findOne });

    const result = await findNextMessage(lockIds);

    expect(findOne).toHaveBeenCalledWith(
      {
        status: { $eq: InboxStatus.PUBLISHED },
        claimedBy: { $eq: null },
        completionAttempts: { $lt: config.inbox.inboxMaxRetries },
        segregationRef: { $nin: lockIds },
      },
      { sort: { eventTime: 1 }, projection: { segregationRef: 1 } },
    );
    expect(result).toBe(mockDoc);
  });

  it("should claim events", async () => {
    const claimedBy = randomUUID();
    const mockDocuments = [
      createMockInbox("1", new Date(Date.now() - 2000).toISOString()),
      createMockInbox("2", new Date(Date.now() - 3000).toISOString()),
    ];

    const findOneAndUpdate = vi.fn();
    findOneAndUpdate
      .mockResolvedValueOnce(mockDocuments[0])
      .mockResolvedValueOnce(mockDocuments[1]);

    db.collection.mockReturnValue({
      findOneAndUpdate,
    });

    const results = await claimEvents(claimedBy);
    expect(results).toHaveLength(2);
    expect(results[0]).toBeInstanceOf(Inbox);
    expect(results[0]._id).toBe("1");
    expect(results[1]).toBeInstanceOf(Inbox);
    expect(results[1]._id).toBe("2");
  });

  it("claims in eventTime order, not the admin list's publicationDate", async () => {
    const findOneAndUpdate = vi.fn().mockResolvedValue(null);
    db.collection.mockReturnValue({ findOneAndUpdate });

    await claimEvents(randomUUID(), "ref-1");

    expect(findOneAndUpdate).toHaveBeenCalledWith(
      expect.any(Object),
      expect.any(Object),
      {
        sort: { eventTime: 1 },
        returnDocument: "after",
        projection: { history: 0, lastError: 0 },
      },
    );
  });

  it("should insert many", async () => {
    const insertMany = vi.fn().mockResolvedValueOnce({ modifiedCount: 1 });
    db.collection.mockReturnValue({ insertMany });

    const events = [Inbox.createMock(), Inbox.createMock()];

    const mockSession = vi.fn();
    await insertMany(events, mockSession);
    expect(insertMany).toHaveBeenCalledWith(events, mockSession);
  });

  it("should process expired events", async () => {
    const updateMany = vi.fn().mockResolvedValue({ modifiedCount: 1 });
    db.collection.mockReturnValue({
      updateMany,
    });

    expect(await processExpiredEvents()).toEqual({ modifiedCount: 1 });

    expect(updateMany).toHaveBeenCalledWith(
      {
        claimExpiresAt: {
          $lt: expect.any(Date),
        },
        status: {
          $nin: [InboxStatus.DEAD_LETTER, "COMPLETED", InboxStatus.PURGED],
        },
      },
      claimExpiredUpdate(InboxStatus.FAILED, expect.any(String)),
    );
  });

  it("should count dead letters by status", async () => {
    const countDocuments = vi.fn().mockResolvedValue(3);
    db.collection.mockReturnValue({ countDocuments });

    expect(await countDeadLetters()).toBe(3);

    expect(countDocuments).toHaveBeenCalledWith({ status: "DEAD_LETTER" });
  });

  it("should update dead events", async () => {
    const updateMany = vi.fn().mockResolvedValue({});
    db.collection.mockReturnValue({ updateMany });

    await updateDeadEvents();

    expect(updateMany).toHaveBeenCalledWith(
      {
        completionAttempts: { $gte: config.inbox.inboxMaxRetries },
        status: {
          $nin: [InboxStatus.DEAD_LETTER, "COMPLETED", InboxStatus.PURGED],
        },
      },
      deadLetterUpdate(expect.any(String)),
    );
  });

  it("should update resubmitted events", async () => {
    const updateMany = vi.fn().mockResolvedValue({});
    db.collection.mockReturnValue({ updateMany });

    await updateResubmittedEvents();

    expect(updateMany).toHaveBeenCalledWith(
      {
        status: InboxStatus.RESUBMITTED,
      },
      {
        $set: {
          status: InboxStatus.PUBLISHED,
          claimExpiresAt: null,
          claimedBy: null,
        },
      },
    );
  });

  it("should update failed events", async () => {
    const updateMany = vi.fn().mockResolvedValue({});
    db.collection.mockReturnValue({ updateMany });

    await updateFailedEvents();

    expect(updateMany).toHaveBeenCalledWith(
      {
        status: InboxStatus.FAILED,
      },
      {
        $set: {
          status: InboxStatus.RESUBMITTED,
          claimExpiresAt: null,
          claimedBy: null,
        },
      },
    );
  });

  it("should insertMany", async () => {
    const insertManySpy = vi.fn();
    db.collection.mockReturnValue({ insertMany: insertManySpy });
    const session = {};

    const events = [Inbox.createMock()];

    await insertMany(events, session);

    expect(insertManySpy.mock.calls[0][0][0]).toStrictEqual({
      ...events[0].toDocument(),
      publicationDate: expect.any(String),
    });
  });

  it("should findByMessageId", async () => {
    const id = randomUUID();
    const mockDoc = { _id: id };
    const findOneMock = vi.fn().mockResolvedValue(mockDoc);
    db.collection.mockReturnValue({ findOne: findOneMock });
    const doc = await findByMessageId(id);
    expect(findOneMock).toHaveBeenCalledWith({ messageId: id });
    expect(mockDoc).toEqual(doc);
  });

  it("should insertOne", async () => {
    const insertOneMock = vi.fn();
    db.collection.mockReturnValue({ insertOne: insertOneMock });
    const session = {};
    const doc = Inbox.createMock();
    await insertOne(doc, session);
    expect(insertOneMock.mock.calls[0][0]).toStrictEqual({
      ...doc.toDocument(),
      publicationDate: expect.any(String),
    });
  });

  it("should save an event only while its claim is held", async () => {
    const inbox = Inbox.createMock();
    const updateOneMock = vi.fn();
    db.collection.mockReturnValue({ updateOne: updateOneMock });
    inbox.markAsFailed(new Error("boom"));

    await update(inbox, "claim-token-1");

    expect(updateOneMock).toHaveBeenCalledWith(
      { _id: inbox._id, claimedBy: "claim-token-1" },
      saveUpdate(inbox.save),
    );
  });

  it("should refuse to save an event nobody handled", async () => {
    const updateOneMock = vi.fn();
    db.collection.mockReturnValue({ updateOne: updateOneMock });

    await expect(update(Inbox.createMock(), "claim-token-1")).rejects.toThrow(
      "no pending save",
    );
    expect(updateOneMock).not.toHaveBeenCalled();
  });
});

describe("inbox.repository detail and redrive", () => {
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
        status: { $in: [InboxStatus.DEAD_LETTER, InboxStatus.PURGED] },
      },
      redriveUpdate(InboxStatus.RESUBMITTED, {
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
        { _id: new ObjectId(ID), status: InboxStatus.DEAD_LETTER },
        purgeUpdate(InboxStatus.PURGED, {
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

describe("inbox.repository payload edits", () => {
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
        projection: { status: 1, event: 1, payloadRevision: 1 },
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
      status: { $in: [InboxStatus.DEAD_LETTER, InboxStatus.PURGED] },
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
        inboxColumns: Inbox.eventColumns(anEdit().event),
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

  // The poller claims in `eventTime` order.
  it("re-derives the type and eventTime columns from the new event", async () => {
    const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
    db.collection.mockReturnValue({ updateOne });

    await editPayloadById(ID, {
      ...anEdit(),
      event: { type: "a.new.type", time: "2026-09-20T08:00:00+01:00" },
    });

    expect(updateOne.mock.calls[0][1][0].$set).toMatchObject({
      type: { $literal: "a.new.type" },
      eventTime: { $literal: "2026-09-20T07:00:00.000Z" },
    });
  });
});
