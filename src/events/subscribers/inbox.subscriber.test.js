import { setTimeout } from "node:timers/promises";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { config } from "../../common/config.js";
import { logger } from "../../common/logger.js";
import { dispatchEvent } from "../services/event-handlers.js";
import { Inbox } from "../models/inbox.js";
import {
  cleanupStaleLocks,
  freeFifoLock,
  getFifoLocks,
  setFifoLock,
} from "../repositories/fifo-lock.repository.js";
import {
  claimEvents,
  deadLetterEvent,
  findNextMessage,
  processExpiredEvents,
  update,
  updateDeadEvents,
} from "../repositories/inbox.repository.js";
import { markPermanentFailure } from "../retryable.js";

import { InboxSubscriber } from "./inbox.subscriber.js";

vi.mock("../repositories/inbox.repository.js");
vi.mock("../repositories/fifo-lock.repository.js");
vi.mock("../services/event-handlers.js");

// Fake timers don't reach node:timers/promises, so the poll loop sleeps in
// real time. Wrapped (real by default) so a test can hold the loop after one
// pass instead of racing the real interval.
vi.mock("node:timers/promises", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, setTimeout: vi.fn(actual.setTimeout) };
});

const createInbox = (doc) =>
  new Inbox({
    event: {
      time: new Date().toISOString(),
    },
    source: "CW",
    segregationRef: "mock-ref",
    ...doc,
  });

describe("inbox.subscriber", () => {
  beforeAll(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
  });

  afterAll(() => {
    vi.resetAllMocks();
    vi.useRealTimers();
  });

  it("should create an inbox subscriber", () => {
    const subs = new InboxSubscriber();
    expect(subs).toBeInstanceOf(InboxSubscriber);
    expect(subs.interval).toBe(config.inbox.inboxPollMs);
    expect(subs.running).toBeFalsy();
  });

  it("should poll on start()", async () => {
    findNextMessage.mockResolvedValue(createInbox({ segregationRef: "ref_1" }));
    claimEvents.mockResolvedValue([createInbox()]);
    getFifoLocks.mockResolvedValue([]);
    setFifoLock.mockResolvedValue(true);
    freeFifoLock.mockResolvedValue();
    vi.spyOn(InboxSubscriber.prototype, "processEvents").mockResolvedValue();
    const subscriber = new InboxSubscriber();
    subscriber.start();
    await vi.waitFor(() => {
      expect(claimEvents).toHaveBeenCalled();
    });
    expect(claimEvents).toHaveBeenCalled();
    expect(setFifoLock).toHaveBeenCalledWith(InboxSubscriber.ACTOR, "ref_1");
    expect(freeFifoLock).toHaveBeenCalledWith(InboxSubscriber.ACTOR, "ref_1");
    expect(subscriber.running).toBeTruthy();

    subscriber.stop();
  });

  it("should continue polling and process events after an error", async () => {
    const error = new Error("Temporary poll failure");
    vi.spyOn(logger, "error");
    vi.spyOn(logger, "info");

    const mockEvent = new Inbox({
      type: "io.onsite.agreement.status.foo",
      traceparent: "test-trace",
      event: {
        data: {
          clientRef: "client-ref",
          code: "test-code",
          status: "accepted",
        },
      },
      source: "CW",
      segregationRef: "ref-1",
    });

    findNextMessage.mockResolvedValue(createInbox({ segregationRef: "ref_1" }));
    claimEvents.mockResolvedValue([createInbox()]);
    getFifoLocks.mockResolvedValue([]);
    setFifoLock.mockResolvedValue(true);
    freeFifoLock.mockResolvedValue();

    claimEvents
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce([mockEvent])
      .mockResolvedValue([]);

    dispatchEvent.mockResolvedValue();

    const subscriber = new InboxSubscriber();
    subscriber.start();

    await vi.waitFor(() => {
      expect(logger.error).toHaveBeenCalledWith(error, "Error polling inbox");
    });

    await vi.advanceTimersByTimeAsync(subscriber.interval);

    await vi.waitFor(() => {
      expect(dispatchEvent).toHaveBeenCalledWith(mockEvent);
    });

    await vi.advanceTimersByTimeAsync(subscriber.interval);

    await vi.waitFor(() => {
      expect(claimEvents).toHaveBeenCalledTimes(3);
    });

    expect(subscriber.running).toBeTruthy();

    subscriber.stop();
  });

  it("should stop polling after stop()", async () => {
    findNextMessage.mockResolvedValue(createInbox({ segregationRef: "ref_1" }));
    claimEvents.mockResolvedValue([createInbox()]);
    getFifoLocks.mockResolvedValue([]);
    setFifoLock.mockResolvedValue(true);
    freeFifoLock.mockResolvedValue();
    claimEvents.mockResolvedValue([createInbox()]);
    const subscriber = new InboxSubscriber();
    subscriber.start();
    await vi.waitFor(() => {
      expect(claimEvents).toHaveBeenCalled();
    });
    expect(claimEvents).toHaveBeenCalledTimes(1);
    subscriber.stop();
    vi.advanceTimersByTime(500);
    expect(subscriber.running).toBeFalsy();
    expect(claimEvents).toHaveBeenCalledTimes(1);
  });

  it("logs a failure that escapes the polling loop", async () => {
    const error = new Error("poll failed");
    vi.spyOn(logger, "error");
    const subscriber = new InboxSubscriber();
    vi.spyOn(subscriber, "poll").mockRejectedValue(error);

    subscriber.start();

    await vi.waitFor(() => {
      expect(logger.error).toHaveBeenCalledWith(
        error,
        "Inbox subscriber stopped polling",
      );
    });
  });

  it("should release lock even when claimEvents throws an error", async () => {
    const error = new Error("claimEvents failed");
    vi.spyOn(logger, "error");

    findNextMessage.mockResolvedValue(createInbox({ segregationRef: "ref_1" }));
    getFifoLocks.mockResolvedValue([]);
    setFifoLock.mockResolvedValue(true);
    freeFifoLock.mockResolvedValue();
    claimEvents.mockRejectedValueOnce(error).mockResolvedValue([]);

    const subscriber = new InboxSubscriber();
    subscriber.start();

    await vi.waitFor(() => {
      expect(logger.error).toHaveBeenCalledWith(error, "Error polling inbox");
    });

    expect(setFifoLock).toHaveBeenCalledWith(InboxSubscriber.ACTOR, "ref_1");
    expect(freeFifoLock).toHaveBeenCalledWith(InboxSubscriber.ACTOR, "ref_1");

    subscriber.stop();
  });

  it("should release lock even when processEvents throws an error", async () => {
    const error = new Error("processEvents failed");
    vi.spyOn(logger, "error");

    findNextMessage.mockResolvedValue(createInbox({ segregationRef: "ref_1" }));
    getFifoLocks.mockResolvedValue([]);
    setFifoLock.mockResolvedValue(true);
    freeFifoLock.mockResolvedValue();
    claimEvents.mockResolvedValueOnce([createInbox()]).mockResolvedValue([]);
    vi.spyOn(InboxSubscriber.prototype, "processEvents").mockRejectedValueOnce(
      error,
    );

    const subscriber = new InboxSubscriber();
    subscriber.start();

    await vi.waitFor(() => {
      expect(logger.error).toHaveBeenCalledWith(error, "Error polling inbox");
    });

    expect(setFifoLock).toHaveBeenCalledWith(InboxSubscriber.ACTOR, "ref_1");
    expect(freeFifoLock).toHaveBeenCalledWith(InboxSubscriber.ACTOR, "ref_1");

    subscriber.stop();
  });

  it("should call cleanupStaleLocks during poll", async () => {
    findNextMessage.mockResolvedValue(null);
    getFifoLocks.mockResolvedValue([]);
    cleanupStaleLocks.mockResolvedValue({ modifiedCount: 0 });

    const subscriber = new InboxSubscriber();
    subscriber.start();

    await vi.waitFor(() => {
      expect(cleanupStaleLocks).toHaveBeenCalled();
    });

    subscriber.stop();
  });

  it("should log when stale locks are cleaned up", async () => {
    vi.spyOn(logger, "info");
    findNextMessage.mockResolvedValue(null);
    getFifoLocks.mockResolvedValue([]);
    cleanupStaleLocks.mockResolvedValue({ modifiedCount: 3 });

    const subscriber = new InboxSubscriber();
    subscriber.start();

    await vi.waitFor(() => {
      expect(logger.info).toHaveBeenCalledWith("Cleaned up 3 stale fifo locks");
    });

    subscriber.stop();
  });

  it("should sweep expired claims during poll", async () => {
    vi.spyOn(logger, "info");
    findNextMessage.mockResolvedValue(null);
    getFifoLocks.mockResolvedValue([]);
    processExpiredEvents.mockResolvedValue({ modifiedCount: 2 });

    const subscriber = new InboxSubscriber();
    subscriber.start();

    await vi.waitFor(() => {
      expect(logger.info).toHaveBeenCalledWith(
        "Updated 2 expired inbox events",
      );
    });

    subscriber.stop();
  });

  describe("available segregation Ref", () => {
    it("should DLQ any records with no segregationRef and try getNextAvailable again", async () => {
      findNextMessage
        .mockResolvedValueOnce({ segregationRef: null })
        .mockResolvedValueOnce({ segregationRef: "segregation_ref_1" });
      getFifoLocks.mockResolvedValue(["segregation_ref_2"]);
      setFifoLock.mockResolvedValue(true);
      freeFifoLock.mockResolvedValue();
      cleanupStaleLocks.mockResolvedValue({ modifiedCount: 1 });
      deadLetterEvent.mockResolvedValue({ modifiedCount: 1 });
      // Hold the loop after one pass, so a slow runner can't start a second.
      setTimeout.mockImplementation(() => new Promise(() => {}));

      const subscriber = new InboxSubscriber();
      subscriber.start();

      await vi.waitFor(() => {
        expect(claimEvents).toHaveBeenCalledWith(
          expect.any(String),
          "segregation_ref_1",
        );
      });

      expect(claimEvents).toHaveBeenCalledTimes(1);
      expect(findNextMessage).toHaveBeenCalledTimes(2);
      expect(deadLetterEvent).toHaveBeenCalledTimes(1);

      subscriber.stop();
    });

    it("should claim next available message", async () => {
      const events = [
        Inbox.createMock({
          _id: "1",
          event: { time: new Date(Date.now()).toISOString() },
          segregationRef: "ref-1",
        }),
        Inbox.createMock({
          _id: "2",
          event: { time: new Date(Date.now()).toISOString() },
          segregationRef: "ref-1",
        }),
        Inbox.createMock({
          _id: "3",
          event: { time: new Date(Date.now()).toISOString() },
          segregationRef: "ref-2",
        }),
      ];

      const spy1 = vi.spyOn(InboxSubscriber.prototype, "processEvents");
      spy1.mockResolvedValue();
      setFifoLock.mockResolvedValue(true);
      freeFifoLock.mockResolvedValue();
      getFifoLocks.mockResolvedValue([]);
      findNextMessage.mockResolvedValueOnce({ segregationRef: "ref-2" });

      claimEvents.mockResolvedValue([events[2]]);
      const subscriber = new InboxSubscriber();

      subscriber.start();
      await vi.waitFor(() => {
        expect(spy1).toBeCalled();
      });
      subscriber.stop();
      expect(spy1).toHaveBeenCalledTimes(1);
      expect(spy1.mock.calls[0][0][0]._id).toEqual("3");
    });

    it("should not proceed with processing if setFifoLock fails", async () => {
      const claimToken = "test-token";
      const segregationRef = "ref-x";
      setFifoLock.mockResolvedValue(false); // Simulate lock not acquired
      const processEventsSpy = vi.spyOn(
        InboxSubscriber.prototype,
        "processEvents",
      );
      const loggerInfoSpy = vi.spyOn(logger, "info");

      const subscriber = new InboxSubscriber();
      await subscriber.processWithLock(claimToken, segregationRef);

      expect(processEventsSpy).not.toHaveBeenCalled();
      expect(loggerInfoSpy).toHaveBeenCalledWith(
        `Inbox Unable to process lock for segregationRef ${segregationRef}`,
      );
    });
  });

  describe("processEvents", () => {
    it("should process events in correct order", async () => {
      const events = [
        Inbox.createMock({
          _id: "1",
          event: { time: new Date(Date.now()).toISOString() },
        }),
        Inbox.createMock({
          _id: "2",
          event: { time: new Date(Date.now()).toISOString() },
        }),
      ];

      claimEvents.mockResolvedValue(events);
      const subscriber = new InboxSubscriber();
      const spy1 = vi
        .spyOn(subscriber, "handleEvent")
        .mockImplementationOnce(async () => {
          return setTimeout(500);
        })
        .mockImplementationOnce(async () => setTimeout(500));
      await subscriber.processEvents(events);
      expect(spy1).toHaveBeenCalledTimes(2);

      expect(subscriber.handleEvent.mock.calls[0][0]).toEqual(events[0]);
      expect(subscriber.handleEvent.mock.calls[1][0]).toEqual(events[1]);
    });

    it("dispatches an inbox message and marks it complete", async () => {
      const message = {
        messageId: "message-1234",
        type: "io.onsite.agreement.status.foo",
        source: "AS",
        markAsComplete: vi.fn(),
      };
      dispatchEvent.mockResolvedValue();

      await new InboxSubscriber().processEvents([message]);

      expect(dispatchEvent).toHaveBeenCalledWith(message);
      expect(message.markAsComplete).toHaveBeenCalledOnce();
    });
  });
});

describe("InboxSubscriber failure reasons", () => {
  it("passes the caught exception to markAsFailed", async () => {
    const failure = new TypeError("cannot read currentStatus");
    dispatchEvent.mockRejectedValueOnce(failure);

    const message = {
      messageId: "message-1234",
      type: "u.nknown.event.id",
      source: "CW",
      traceparent: "1234-abcd",
      event: { data: { currentStatus: "APPROVE" } },
      markAsFailed: vi.fn(),
      isDeadLetter: () => false,
    };

    await new InboxSubscriber().handleEvent(message);

    expect(message.markAsFailed).toHaveBeenCalledWith(failure);
  });

  it("passes an unowned-message error to markAsFailed", async () => {
    const failure = new Error(
      'No inbox message handler registered for source "unknown"',
    );
    dispatchEvent.mockRejectedValueOnce(failure);
    const message = {
      messageId: "message-1234",
      type: "u.nknown.event.id",
      source: "unknown",
      markAsFailed: vi.fn(),
      isDeadLetter: () => false,
    };

    await new InboxSubscriber().handleEvent(message);

    expect(message.markAsFailed).toHaveBeenCalledWith(failure);
  });

  it("forwards the error through markEventFailed to the model", async () => {
    const failure = new Error("boom");
    const message = {
      messageId: "m-1",
      markAsFailed: vi.fn(),
      isDeadLetter: () => false,
    };

    await new InboxSubscriber().markEventFailed(message, failure);

    expect(message.markAsFailed).toHaveBeenCalledWith(failure);
  });
});

describe("InboxSubscriber writes only while it holds the claim", () => {
  const claimed = (subscriber, fn) =>
    subscriber.asyncLocalStorage.run("claim-token-1", fn);

  const aMessage = () => ({
    messageId: "m-1",
    markAsComplete: vi.fn(),
    markAsFailed: vi.fn(),
    isDeadLetter: () => false,
  });

  it.each([
    ["complete", (s, m) => s.markEventComplete(m)],
    ["failed", (s, m) => s.markEventFailed(m, new Error("boom"))],
  ])("carries the claim token when marking an event %s", async (_, mark) => {
    update.mockResolvedValue({ matchedCount: 1 });
    const subscriber = new InboxSubscriber();
    const message = aMessage();

    await claimed(subscriber, () => mark(subscriber, message));

    expect(update).toHaveBeenCalledWith(message, "claim-token-1");
  });

  it.each([
    ["complete", (s, m) => s.markEventComplete(m)],
    ["failed", (s, m) => s.markEventFailed(m, new Error("boom"))],
  ])(
    "warns instead of throwing when the claim was lost marking an event %s",
    async (_, mark) => {
      update.mockResolvedValue({ matchedCount: 0 });
      const warn = vi.spyOn(logger, "warn");
      const info = vi.spyOn(logger, "info");
      const subscriber = new InboxSubscriber();

      await claimed(subscriber, () => mark(subscriber, aMessage()));

      expect(warn).toHaveBeenCalledWith(
        "Inbox event m-1 was reclaimed before its handler finished",
      );
      expect(info).not.toHaveBeenCalledWith(
        expect.stringContaining("Marked inbox event"),
      );
    },
  );

  it("runs claimed events inside the claim's own store", async () => {
    const subscriber = new InboxSubscriber();
    claimEvents.mockResolvedValue([Inbox.createMock()]);
    setFifoLock.mockResolvedValue(true);
    let seen = null;
    vi.spyOn(subscriber, "processEvents").mockImplementation(async () => {
      seen = subscriber.asyncLocalStorage.getStore();
    });

    await subscriber.processWithLock("claim-token-2", "ref-1");

    expect(seen).toBe("claim-token-2");
  });
});

describe("InboxSubscriber dead letter logs", () => {
  it("warns with the count when the sweep moves rows", async () => {
    updateDeadEvents.mockResolvedValue({ modifiedCount: 2 });
    const warn = vi.spyOn(logger, "warn");

    await new InboxSubscriber().processDeadEvents();

    expect(warn.mock.calls).toEqual([
      ["2 events in inbox became dead letters"],
    ]);
  });

  it("logs nothing when the sweep moves no rows", async () => {
    updateDeadEvents.mockResolvedValue({ modifiedCount: 0 });
    const warn = vi.spyOn(logger, "warn");

    await new InboxSubscriber().processDeadEvents();

    expect(warn).not.toHaveBeenCalled();
  });

  it("warns about a row dead-lettered for having no segregationRef", async () => {
    getFifoLocks.mockResolvedValue([]);
    findNextMessage
      .mockResolvedValueOnce({ _id: "row-1", segregationRef: null })
      .mockResolvedValueOnce(null);
    deadLetterEvent.mockResolvedValue({ modifiedCount: 1 });
    const warn = vi.spyOn(logger, "warn");

    await new InboxSubscriber().getNextAvailable();

    expect(warn.mock.calls).toEqual([
      ["Event row-1 in inbox became a dead letter: missing segregation ref"],
    ]);
  });

  // A lagging secondary hands the same row back, and the repeat write is a no-op.
  it("does not warn about a row an earlier write already dead-lettered", async () => {
    getFifoLocks.mockResolvedValue([]);
    findNextMessage
      .mockResolvedValueOnce({ _id: "row-1", segregationRef: null })
      .mockResolvedValueOnce(null);
    deadLetterEvent.mockResolvedValue({ modifiedCount: 0 });
    const warn = vi.spyOn(logger, "warn");

    await new InboxSubscriber().getNextAvailable();

    expect(warn).not.toHaveBeenCalled();
  });

  it("warns about a non-retryable failure", async () => {
    update.mockResolvedValue({ matchedCount: 1 });
    const warn = vi.spyOn(logger, "warn");

    await new InboxSubscriber().markEventFailed(
      createInbox({ _id: "row-1" }),
      markPermanentFailure(new Error("bad message")),
    );

    expect(warn.mock.calls).toEqual([
      ["Event row-1 in inbox became a dead letter: non-retryable failure"],
    ]);
  });

  it("does not report a dead letter when the claim was lost", async () => {
    update.mockResolvedValue({ matchedCount: 0 });
    const warn = vi.spyOn(logger, "warn");

    await new InboxSubscriber().markEventFailed(
      createInbox({ _id: "row-1" }),
      markPermanentFailure(new Error("bad message")),
    );

    expect(warn).not.toHaveBeenCalledWith(
      expect.stringContaining("became a dead letter"),
    );
  });

  it("does not report a dead letter as failed for retry", async () => {
    update.mockResolvedValue({ matchedCount: 1 });
    const info = vi.spyOn(logger, "info");

    await new InboxSubscriber().markEventFailed(
      createInbox({ _id: "row-1" }),
      markPermanentFailure(new Error("bad message")),
    );

    expect(info).not.toHaveBeenCalledWith(
      expect.stringContaining("Marked inbox event"),
    );
  });

  it("logs a retryable failure as failed for retry, without a warning", async () => {
    update.mockResolvedValue({ matchedCount: 1 });
    const warn = vi.spyOn(logger, "warn");
    const info = vi.spyOn(logger, "info");

    await new InboxSubscriber().markEventFailed(
      createInbox({ _id: "row-1", messageId: "m-1" }),
      new Error("network"),
    );

    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(
      "Marked inbox event m-1 as failed, to be retried",
    );
  });
});
