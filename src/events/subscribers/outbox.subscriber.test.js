import { AsyncLocalStorage } from "node:async_hooks";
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
import {
  dispatchCommand,
  internalCommandTarget,
} from "../../common/internal-command-handlers.js";
import { logger } from "../../common/logger.js";
import { publish } from "../../common/sns-client.js";
import { dispatchEvent } from "../services/event-handlers.js";
import { Outbox } from "../models/outbox.js";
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
  update,
  updateDeadEvents,
  updateExpiredEvents,
  updateFailedEvents,
  updateResubmittedEvents,
} from "../repositories/outbox.repository.js";
import { OutboxSubscriber } from "./outbox.subscriber.js";

vi.mock("../../common/internal-command-handlers.js");
vi.mock("../../common/sns-client.js");
vi.mock("../services/event-handlers.js");

vi.mock("../repositories/fifo-lock.repository.js");
vi.mock("../repositories/outbox.repository.js");

const createOutbox = (doc) =>
  new Outbox({
    target: "arn:aws:sns:eu-west-2:000000000000:test-topic",
    event: {
      time: new Date().toISOString(),
    },
    segregationRef: "default-ref",
    ...doc,
  });

describe("outbox.subscriber", () => {
  beforeEach(() => {
    updateDeadEvents.mockResolvedValue({ modifiedCount: 1 });
    updateResubmittedEvents.mockResolvedValue({ modifiedCount: 1 });
    updateFailedEvents.mockResolvedValue({ modifiedCount: 1 });
    publish.mockResolvedValue(1);
    claimEvents.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.clearAllTimers();
  });

  beforeAll(() => {
    vi.useFakeTimers();
  });

  afterAll(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it("should start polling on start()", async () => {
    findNextMessage.mockResolvedValue(
      createOutbox({ segregationRef: "ref_1" }),
    );
    claimEvents.mockResolvedValue([Outbox.createMock()]);
    getFifoLocks.mockResolvedValue([]);
    setFifoLock.mockResolvedValue(true);
    freeFifoLock.mockResolvedValue();
    vi.spyOn(OutboxSubscriber.prototype, "processEvents").mockResolvedValue();
    const subscriber = new OutboxSubscriber();
    subscriber.start();
    await vi.waitFor(() => {
      expect(claimEvents).toHaveBeenCalled();
    });
    expect(claimEvents).toHaveBeenCalled();
    expect(setFifoLock).toHaveBeenCalledWith(OutboxSubscriber.ACTOR, "ref_1");
    expect(freeFifoLock).toHaveBeenCalledWith(OutboxSubscriber.ACTOR, "ref_1");
    expect(subscriber.running).toBeTruthy();
  });

  it("should continue polling and process events after an error", async () => {
    const error = new Error("Temporary poll failure");
    vi.spyOn(logger, "error");
    vi.spyOn(logger, "info");

    const mockEvent = new Outbox({
      target: "arn:aws:sns:eu-west-2:000000000000:test-topic",
      event: { data: { foo: "bar" } },
      segregationRef: "ref_1",
    });
    mockEvent.markAsComplete = vi.fn();

    findNextMessage.mockResolvedValue(
      createOutbox({ segregationRef: "ref_1" }),
    );
    claimEvents.mockResolvedValue([Outbox.createMock()]);
    getFifoLocks.mockResolvedValue([]);
    setFifoLock.mockResolvedValue(true);
    freeFifoLock.mockResolvedValue();

    claimEvents
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce([mockEvent])
      .mockResolvedValue([]);

    publish.mockResolvedValue(1);

    const subscriber = new OutboxSubscriber();
    subscriber.start();

    await vi.waitFor(() => {
      expect(logger.error).toHaveBeenCalledWith(error, "Error polling outbox");
    });

    await vi.advanceTimersByTimeAsync(subscriber.interval);

    await vi.waitFor(() => {
      expect(publish).toHaveBeenCalled();
    });

    await vi.advanceTimersByTimeAsync(subscriber.interval);

    await vi.waitFor(() => {
      expect(claimEvents).toHaveBeenCalledTimes(3);
    });

    expect(subscriber.running).toBeTruthy();

    subscriber.stop();
  });

  it("should stop polling after stop()", async () => {
    findNextMessage.mockResolvedValue(
      createOutbox({ segregationRef: "ref_1" }),
    );
    claimEvents.mockResolvedValue([Outbox.createMock()]);
    getFifoLocks.mockResolvedValue([]);
    setFifoLock.mockResolvedValue(true);
    freeFifoLock.mockResolvedValue();
    claimEvents.mockResolvedValue([Outbox.createMock()]);
    const subscriber = new OutboxSubscriber(10);
    subscriber.start();
    await vi.waitFor(() => {
      expect(claimEvents).toHaveBeenCalled();
    });
    expect(claimEvents).toHaveBeenCalledTimes(1);
    subscriber.stop();
    expect(subscriber.running).toBeFalsy();
  });

  it("logs a failure that escapes the polling loop", async () => {
    const error = new Error("poll failed");
    vi.spyOn(logger, "error");
    const subscriber = new OutboxSubscriber();
    vi.spyOn(subscriber, "poll").mockRejectedValue(error);

    subscriber.start();

    await vi.waitFor(() => {
      expect(logger.error).toHaveBeenCalledWith(
        error,
        "Outbox subscriber stopped polling",
      );
    });
  });

  it("should mark events as unsent", async () => {
    publish.mockRejectedValue(1);
    const mockEvent = {
      target: "arn:some:value",
      event: {},
      markAsFailed: vi.fn(),
    };
    const outbox = new OutboxSubscriber();
    await outbox.sendEvent(mockEvent);
    expect(mockEvent.markAsFailed).toHaveBeenCalled();
  });

  it("should handle messageIds for legacy event types (agreements)", async () => {
    publish.mockResolvedValue(1);
    const mockEvent = {
      target:
        "arn:aws:sns:eu-west-2:000000000000:gas__sns__update_case_status_fifo.fifo",
      event: {
        clientRef: "client-ref",
        grantCode: "grant-code",
      },
      markAsComplete: vi.fn(),
    };

    const outbox = new OutboxSubscriber();
    await outbox.sendEvent(mockEvent);
    expect(publish.mock.calls[0][2].messageGroupId).toBe(
      "client-ref-grant-code",
    );
  });

  it("should handle messageIds for legacy event types (case working)", async () => {
    publish.mockResolvedValue(1);
    const mockEvent = {
      target:
        "arn:aws:sns:eu-west-2:000000000000:gas__sns__update_case_status_fifo.fifo",
      event: {
        caseRef: "case-ref",
        workflowCode: "workflow-code",
      },
      markAsComplete: vi.fn(),
    };

    const outbox = new OutboxSubscriber();
    await outbox.sendEvent(mockEvent);
    expect(publish.mock.calls[0][2].messageGroupId).toBe(
      "case-ref-workflow-code",
    );
  });

  it("passes event FIFO attributes separately from the message", async () => {
    const mockEvent = {
      target:
        "arn:aws:sns:eu-west-2:000000000000:gas__sns__create_payment_fifo.fifo",
      segregationRef: "outbox-group",
      event: {
        id: "payment-event-id",
        messageGroupId: "event-group",
      },
      markAsComplete: vi.fn(),
    };

    const outbox = new OutboxSubscriber();
    await outbox.sendEvent(mockEvent);

    expect(publish).toHaveBeenCalledWith(mockEvent.target, mockEvent.event, {
      messageGroupId: "event-group",
      deduplicationId: "payment-event-id",
    });
  });

  it("uses outbox metadata when the message has no FIFO attribute", async () => {
    const mockEvent = {
      target:
        "arn:aws:sns:eu-west-2:000000000000:gas__sns__create_payment_fifo.fifo",
      segregationRef: "PMF123456789",
      event: { id: "payment-event-id" },
      markAsComplete: vi.fn(),
    };

    const outbox = new OutboxSubscriber();
    await outbox.sendEvent(mockEvent);

    expect(publish).toHaveBeenCalledWith(mockEvent.target, mockEvent.event, {
      messageGroupId: "PMF123456789",
      deduplicationId: "payment-event-id",
    });
  });

  it("should not derive a message group id for standard topics", async () => {
    publish.mockResolvedValue(1);

    // An audit payload: no messageGroupId, and nothing to derive one from.
    const mockEvent = {
      target: "arn:aws:sns:eu-west-2:000000000000:gas__sns__audit_topic_arn",
      event: { application: "Grants Platform", audit: {} },
      markAsComplete: vi.fn(),
    };

    const outbox = new OutboxSubscriber();
    await outbox.sendEvent(mockEvent);

    expect(publish).toHaveBeenCalledWith(
      mockEvent.target,
      mockEvent.event,
      undefined,
    );
    expect(mockEvent.markAsComplete).toHaveBeenCalled();
  });

  it("should not change standard queue types", async () => {
    publish.mockResolvedValue(1);
    const mockEvent = {
      target: "arn:aws:sns:eu-west-2:000000000000:gas__sns__update_case_status",
      event: {},
      markAsComplete: vi.fn(),
    };

    const outbox = new OutboxSubscriber();
    await outbox.sendEvent(mockEvent);
    expect(publish.mock.calls[0][0]).toBe(
      "arn:aws:sns:eu-west-2:000000000000:gas__sns__update_case_status",
    );
  });

  it("delivers explicitly targeted events by exact type without publishing", async () => {
    dispatchEvent.mockResolvedValue();

    const mockEvent = {
      target: "internal:event",
      event: {
        id: "event-1",
        source: "urn:service:agreement",
        traceparent: "trace-1",
        type: "io.onsite.agreement.status.updated",
        data: { code: "pigs-might-fly", status: "accepted" },
      },
      markAsComplete: vi.fn(),
    };

    const outbox = new OutboxSubscriber();
    await outbox.sendEvent(mockEvent);

    expect(dispatchEvent).toHaveBeenCalledWith({
      event: mockEvent.event,
      messageId: "event-1",
      source: "urn:service:agreement",
      traceparent: "trace-1",
      type: "io.onsite.agreement.status.updated",
    });
    expect(dispatchCommand).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(mockEvent.markAsComplete).toHaveBeenCalled();
  });

  it("never falls back to command dispatch for an unknown event type", async () => {
    const failure = new Error("No event handler registered");
    dispatchEvent.mockRejectedValue(failure);
    const mockEvent = {
      target: "internal:event",
      event: { type: "unknown.event", data: {} },
      markAsFailed: vi.fn(),
    };

    await new OutboxSubscriber().sendEvent(mockEvent);

    expect(dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: mockEvent.event,
        type: "unknown.event",
      }),
    );
    expect(dispatchCommand).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(mockEvent.markAsFailed).toHaveBeenCalledWith(failure);
  });

  it("marks an internal command as unsent if internal delivery fails", async () => {
    dispatchCommand.mockRejectedValue(new Error("handler failed"));

    const mockEvent = {
      target: internalCommandTarget,
      event: { type: "agreement.create", data: { code: "pigs-might-fly" } },
      markAsFailed: vi.fn(),
    };

    const outbox = new OutboxSubscriber();
    await outbox.sendEvent(mockEvent);

    expect(dispatchCommand).toHaveBeenCalledWith(mockEvent.event);
    expect(dispatchEvent).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(mockEvent.markAsFailed).toHaveBeenCalled();
  });

  it("should mark events as sent", async () => {
    publish.mockResolvedValue(1);

    const mockEvent = {
      target: "arn:some:value",
      event: {},
      markAsComplete: vi.fn(),
    };
    const outbox = new OutboxSubscriber();
    await outbox.sendEvent(mockEvent);
    expect(mockEvent.markAsComplete).toHaveBeenCalled();
  });

  it("should mark event as complete", async () => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
    AsyncLocalStorage.prototype.getStore = vi.fn().mockReturnValue("1234");

    const mockEvent = {
      target: "arn:some:value",
      event: {},
      markAsComplete: vi.fn(),
    };
    const outbox = new OutboxSubscriber();
    await outbox.markEventComplete(mockEvent);
    expect(mockEvent.markAsComplete).toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(mockEvent, "1234");
  });

  it("should mark an event as unsent", async () => {
    vi.spyOn(logger, "info").mockImplementation(() => {});
    AsyncLocalStorage.prototype.getStore = vi.fn().mockReturnValue("1234");

    const mockEvent = {
      target: "arn:some:value",
      event: {},
      markAsFailed: vi.fn(),
    };
    const outbox = new OutboxSubscriber();
    await outbox.markEventUnsent(mockEvent);
    expect(mockEvent.markAsFailed).toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(mockEvent, "1234");
  });

  it("should processFailedEvents", async () => {
    claimEvents.mockResolvedValue([]);
    updateFailedEvents.mockResolvedValue({ modifiedCount: 1 });
    const subscriber = new OutboxSubscriber();
    await subscriber.processFailedEvents();
    expect(updateFailedEvents).toHaveBeenCalled();
  });

  it("should processResubmittedEvents", async () => {
    claimEvents.mockResolvedValue([]);
    updateResubmittedEvents.mockResolvedValue({ modifiedCount: 1 });
    const subscriber = new OutboxSubscriber();
    await subscriber.processResubmittedEvents();
    expect(updateResubmittedEvents).toHaveBeenCalled();
  });

  it("should processDeadEvents", async () => {
    claimEvents.mockResolvedValue([]);
    updateDeadEvents.mockResolvedValue({ modifiedCount: 1 });
    const subscriber = new OutboxSubscriber();
    await subscriber.processDeadEvents();
    expect(updateDeadEvents).toHaveBeenCalled();
  });

  it("should release lock even when claimEvents throws an error", async () => {
    const error = new Error("claimEvents failed");
    vi.spyOn(logger, "error");

    findNextMessage.mockResolvedValue(
      createOutbox({ segregationRef: "ref_1" }),
    );
    getFifoLocks.mockResolvedValue([]);
    setFifoLock.mockResolvedValue(true);
    freeFifoLock.mockResolvedValue();
    claimEvents.mockRejectedValueOnce(error).mockResolvedValue([]);

    const subscriber = new OutboxSubscriber();
    subscriber.start();

    await vi.waitFor(() => {
      expect(logger.error).toHaveBeenCalledWith(error, "Error polling outbox");
    });

    expect(setFifoLock).toHaveBeenCalledWith(OutboxSubscriber.ACTOR, "ref_1");
    expect(freeFifoLock).toHaveBeenCalledWith(OutboxSubscriber.ACTOR, "ref_1");

    subscriber.stop();
  });

  it("should release lock even when processEvents throws an error", async () => {
    const error = new Error("processEvents failed");
    vi.spyOn(logger, "error");

    findNextMessage.mockResolvedValue(
      createOutbox({ segregationRef: "ref_1" }),
    );
    getFifoLocks.mockResolvedValue([]);
    setFifoLock.mockResolvedValue(true);
    freeFifoLock.mockResolvedValue();
    claimEvents
      .mockResolvedValueOnce([Outbox.createMock()])
      .mockResolvedValue([]);
    vi.spyOn(OutboxSubscriber.prototype, "processEvents").mockRejectedValueOnce(
      error,
    );

    const subscriber = new OutboxSubscriber();
    subscriber.start();

    await vi.waitFor(() => {
      expect(logger.error).toHaveBeenCalledWith(error, "Error polling outbox");
    });

    expect(setFifoLock).toHaveBeenCalledWith(OutboxSubscriber.ACTOR, "ref_1");
    expect(freeFifoLock).toHaveBeenCalledWith(OutboxSubscriber.ACTOR, "ref_1");

    subscriber.stop();
  });

  it("should call cleanupStaleLocks during poll", async () => {
    findNextMessage.mockResolvedValue(null);
    getFifoLocks.mockResolvedValue([]);
    cleanupStaleLocks.mockResolvedValue({ modifiedCount: 0 });

    const subscriber = new OutboxSubscriber();
    subscriber.start();

    await vi.waitFor(() => {
      expect(cleanupStaleLocks).toHaveBeenCalled();
    });

    subscriber.stop();
  });

  it("should DLQ any records that have no segregationRef and retry getNextAvailable", async () => {
    vi.spyOn(logger, "info");
    findNextMessage
      .mockResolvedValueOnce({ segregationRef: null })
      .mockResolvedValueOnce({ segregationRef: "segregation_ref_1" });
    getFifoLocks.mockResolvedValue(["segregation_ref_2"]);
    setFifoLock.mockResolvedValue(true);
    freeFifoLock.mockResolvedValue();
    cleanupStaleLocks.mockResolvedValue({ modifiedCount: 1 });
    deadLetterEvent.mockResolvedValue({ modifiedCount: 1 });

    const subscriber = new OutboxSubscriber();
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

  it("should skip the reference and continue housekeeping when another worker holds the lock", async () => {
    vi.spyOn(logger, "info");
    vi.spyOn(logger, "error");
    findNextMessage.mockResolvedValue(
      createOutbox({ segregationRef: "ref_1" }),
    );
    getFifoLocks.mockResolvedValue([]);
    setFifoLock.mockResolvedValue(false);
    freeFifoLock.mockResolvedValue();
    cleanupStaleLocks.mockResolvedValue({ modifiedCount: 0 });

    const subscriber = new OutboxSubscriber();
    subscriber.start();

    await vi.waitFor(() => {
      expect(cleanupStaleLocks).toHaveBeenCalledWith(OutboxSubscriber.ACTOR);
    });

    expect(logger.info).toHaveBeenCalledWith(
      "Outbox Unable to process lock for segregationref ref_1",
    );
    expect(claimEvents).not.toHaveBeenCalled();
    expect(freeFifoLock).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(updateResubmittedEvents).toHaveBeenCalled();
    expect(updateFailedEvents).toHaveBeenCalled();
    expect(updateDeadEvents).toHaveBeenCalled();
    expect(updateExpiredEvents).toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();

    subscriber.stop();
  });

  it("should not append _fifo.fifo when topic already ends with _fifo.fifo", async () => {
    publish.mockResolvedValue(1);
    const mockEvent = {
      target:
        "arn:aws:sns:eu-west-2:000000000000:gas__sns__create_agreement_fifo.fifo",
      event: {},
      markAsComplete: vi.fn(),
    };

    const outbox = new OutboxSubscriber();
    await outbox.sendEvent(mockEvent);
    expect(publish.mock.calls[0][0]).toBe(
      "arn:aws:sns:eu-west-2:000000000000:gas__sns__create_agreement_fifo.fifo",
    );
  });

  it("should processExpiredEvents", async () => {
    const { updateExpiredEvents } =
      await import("../repositories/outbox.repository.js");
    updateExpiredEvents.mockResolvedValue({ modifiedCount: 2 });
    const subscriber = new OutboxSubscriber();
    await subscriber.processExpiredEvents();
    expect(updateExpiredEvents).toHaveBeenCalled();
  });

  it("should log when stale locks are cleaned up", async () => {
    vi.spyOn(logger, "info");
    findNextMessage.mockResolvedValue(null);
    getFifoLocks.mockResolvedValue([]);
    cleanupStaleLocks.mockResolvedValue({ modifiedCount: 3 });

    const subscriber = new OutboxSubscriber();
    subscriber.start();

    await vi.waitFor(() => {
      expect(logger.info).toHaveBeenCalledWith("Cleaned up 3 stale fifo locks");
    });

    subscriber.stop();
  });
});

describe("OutboxSubscriber failure reasons", () => {
  it("passes the caught publish exception to markAsFailed", async () => {
    const failure = new Error("Topic does not exist");
    publish.mockRejectedValue(failure);

    const event = {
      target: "arn:some:value",
      event: {},
      markAsFailed: vi.fn(),
    };

    await new OutboxSubscriber().sendEvent(event);

    expect(event.markAsFailed).toHaveBeenCalledWith(failure);
  });

  it("passes the caught internal-delivery exception to markAsFailed", async () => {
    const failure = new Error("handler failed");
    dispatchCommand.mockRejectedValue(failure);

    const event = {
      target: internalCommandTarget,
      event: { type: "agreement.create", data: { code: "pigs-might-fly" } },
      markAsFailed: vi.fn(),
    };

    await new OutboxSubscriber().sendEvent(event);

    expect(event.markAsFailed).toHaveBeenCalledWith(failure);
  });

  it("forwards the error through markEventUnsent to the model", async () => {
    const failure = new Error("boom");
    const event = { _id: "1", markAsFailed: vi.fn() };

    await new OutboxSubscriber().markEventUnsent(event, failure);

    expect(event.markAsFailed).toHaveBeenCalledWith(failure);
  });
});

describe("OutboxSubscriber dead letter logs", () => {
  it("warns with the count when the sweep moves rows", async () => {
    updateDeadEvents.mockResolvedValue({ modifiedCount: 2 });
    const warn = vi.spyOn(logger, "warn");

    await new OutboxSubscriber().processDeadEvents();

    expect(warn.mock.calls).toEqual([
      ["2 events in outbox became dead letters"],
    ]);
  });

  it("logs nothing when the sweep moves no rows", async () => {
    updateDeadEvents.mockResolvedValue({ modifiedCount: 0 });
    const warn = vi.spyOn(logger, "warn");

    await new OutboxSubscriber().processDeadEvents();

    expect(warn).not.toHaveBeenCalled();
  });

  it("warns about a row dead-lettered for having no segregationRef", async () => {
    getFifoLocks.mockResolvedValue([]);
    findNextMessage
      .mockResolvedValueOnce({ _id: "row-1", segregationRef: null })
      .mockResolvedValueOnce(null);
    deadLetterEvent.mockResolvedValue({ modifiedCount: 1 });
    const warn = vi.spyOn(logger, "warn");

    await new OutboxSubscriber().getNextAvailable();

    expect(warn.mock.calls).toEqual([
      ["Event row-1 in outbox became a dead letter: missing segregation ref"],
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

    await new OutboxSubscriber().getNextAvailable();

    expect(warn).not.toHaveBeenCalled();
  });
});
