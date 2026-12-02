import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../../common/config.js";
import { markPermanentFailure } from "../retryable.js";
import { Inbox } from "./inbox.js";

describe("inbox model", () => {
  it("creates an inbox model", () => {
    const messageId = randomUUID();
    const obj = new Inbox({
      event: {},
      messageId,
      type: "io.onsite.agreement.status.foo",
      source: "CW",
      segregationRef: "ref-1",
    });

    expect(obj).toBeInstanceOf(Inbox);
  });

  it("should throw Boom error when source is missing", () => {
    expect(
      () =>
        new Inbox({
          event: {},
          messageId: randomUUID(),
          type: "io.onsite.agreement.status.foo",
          segregationRef: "ref-1",
        }),
    ).toThrow(/"source" is required/);
  });

  it("should throw Boom error with all validation failures", () => {
    expect(() => new Inbox({})).toThrow(
      /Invalid Inbox:.*"source" is required.*"event" is required.*"segregationRef" is required/,
    );
  });

  it("creates a model from a document with only what its handler reads", () => {
    const read = {
      _id: "09909-popopo",
      event: { data: { foo: "barr" } },
      messageId: "d2868709-7232-4f08-8375-d367901cdadf",
      traceparent: "trace-1",
      type: "io.onsite.agreement.status.foo",
      source: "CW",
      segregationRef: "ref-1",
    };

    const model = Inbox.fromDocument({
      ...read,
      claimedBy: "9216e9d3-611d-41e3-bc60-a0793964e30c",
      completionAttempts: 1,
      completionDate: null,
      publicationDate: "2025-10-27T13:46:53.876Z",
      status: "PUBLISHED",
      eventType: "foo",
      refs: [],
    });

    expect(model).toBeInstanceOf(Inbox);
    expect(model).toMatchObject(read);
  });

  it("inserts a row that nothing has happened to", () => {
    const stamps = { eventType: "foo", refs: ["ref:abc"] };
    const message = {
      event: { time: "2026-06-16T10:00:00.000Z" },
      messageId: "msg-1",
      traceparent: "trace-1",
      type: "io.onsite.agreement.status.foo",
      source: "CW",
      segregationRef: "ref-1",
    };

    const before = Date.now();
    const document = new Inbox({ ...message, ...stamps }).toDocument();

    expect(document).toEqual({
      _id: undefined,
      ...message,
      ...stamps,
      publicationDate: expect.any(String),
      eventTime: "2026-06-16T10:00:00.000Z",
      status: "PUBLISHED",
      completionAttempts: 0,
      completionDate: null,
      expireAt: null,
      lastError: null,
      errorKey: null,
      claimedBy: null,
      claimExpiresAt: null,
    });
    expect(Date.parse(document.publicationDate)).toBeGreaterThanOrEqual(before);
  });
});

describe("inbox model eventTime", () => {
  const withTime = (time) =>
    new Inbox({
      event: time === undefined ? {} : { time },
      messageId: "msg-1",
      type: "io.onsite.agreement.status.foo",
      source: "CW",
      segregationRef: "ref-1",
    });

  it("keeps a canonical time exactly as it was written", () => {
    expect(withTime("2026-06-16T10:00:00.000Z").eventTime).toBe(
      "2026-06-16T10:00:00.000Z",
    );
  });

  it.each([
    ["an offset-bearing time", "2026-06-16T11:00:00+01:00"],
    ["a time with no milliseconds", "2026-06-16T10:00:00Z"],
    ["a date with no time at all", "2026-06-16T00:00:00Z"],
  ])("canonicalises %s to the form every reader assumes", (_name, time) => {
    const stored = withTime(time).eventTime;

    expect(stored).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Date.parse(stored)).toBe(Date.parse(time));
  });

  it.each([
    ["a message with no time", undefined],
    ["a time nothing can parse", "not-a-time"],
    ["a null time", null],
  ])("stamps %s with the moment it arrived", (_name, time) => {
    const before = Date.now();

    const stored = withTime(time).eventTime;

    expect(stored).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Date.parse(stored)).toBeGreaterThanOrEqual(before);
  });

  it("orders lexically the way it orders chronologically", () => {
    const times = [
      "2026-06-16T11:00:00+01:00",
      "2026-06-16T10:30:00Z",
      "2026-06-16T09:00:00.500Z",
    ].map((time) => withTime(time).eventTime);

    expect([...times].sort()).toEqual(
      [...times].sort((a, b) => Date.parse(a) - Date.parse(b)),
    );
  });
});

describe("inbox model save", () => {
  const NOW = "2026-09-17T16:18:00.000Z";
  const NINETY_DAYS_ON = new Date("2026-12-16T16:18:00.000Z");
  const unclaimed = { claimedBy: null, claimExpiresAt: null };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses a save of an event not yet handled", () => {
    expect(() => Inbox.createMock().save).toThrow("no pending save");
  });

  it("writes a completion and its deadline, and nothing of the event, its error or its history", () => {
    const event = Inbox.createMock();

    event.markAsComplete();

    expect(config.events.retentionDays).toBe(90);
    expect(event.save).toEqual({
      state: {
        status: "COMPLETED",
        completionDate: NOW,
        expireAt: NINETY_DAYS_ON,
        ...unclaimed,
      },
    });
  });

  it("writes a failure with its attempt", () => {
    const event = Inbox.createMock();

    event.markAsFailed(new TypeError("kaput"));

    expect(event.save).toEqual({
      state: {
        status: "FAILED",
        lastError: { name: "TypeError", message: "kaput" },
        errorKey: "TypeError: kaput",
        completionDate: null,
        expireAt: null,
        ...unclaimed,
      },
      inc: { completionAttempts: 1 },
      entries: [
        {
          kind: "attempt",
          at: NOW,
          name: "TypeError",
          message: "kaput",
          stack: expect.stringContaining("TypeError: kaput"),
        },
      ],
    });
  });

  it("writes only the last mark: a completion that could not be saved leaves nothing", () => {
    const event = Inbox.createMock();

    event.markAsComplete();
    event.markAsFailed(new Error("save failed"));

    expect(event.save.state).toMatchObject({
      status: "FAILED",
      completionDate: null,
      expireAt: null,
    });
  });

  // FAILED cannot be redriven and is not in the dead-letter breakdown, so a failure we
  // have given up on has to land somewhere an operator can actually see and act on it.
  it("goes straight to the dead letter queue when retrying cannot fix it", () => {
    const event = Inbox.createMock();

    event.markAsFailed(markPermanentFailure(new Error("bad definition")));

    expect(event.save.state).toMatchObject({
      status: "DEAD_LETTER",
      lastError: { name: "Error", message: "bad definition" },
      errorKey: "Error: bad definition",
    });
    expect(event.save.entries).toEqual([
      expect.objectContaining({ kind: "attempt", at: NOW }),
      { kind: "dead-lettered", at: NOW },
    ]);
  });
});

describe("Inbox.eventColumns", () => {
  it("derives the columns exactly as the constructor does", () => {
    const event = { type: "a.b.c", time: "2026-09-20T08:00:00+01:00" };
    const inbox = Inbox.createMock({ type: "a.b.c", event });

    expect(Inbox.eventColumns(event)).toEqual({
      type: inbox.type,
      eventTime: inbox.eventTime,
    });
    expect(Inbox.eventColumns(event).eventTime).toBe(
      "2026-09-20T07:00:00.000Z",
    );
  });

  it("stores a null type for an event without one", () => {
    expect(
      Inbox.eventColumns({ time: "2026-09-20T07:00:00.000Z" }).type,
    ).toBeNull();
  });
});

describe("inbox model dead letter facts", () => {
  it("is a dead letter after a failure retrying cannot fix", () => {
    const inbox = Inbox.createMock();

    inbox.markAsFailed(markPermanentFailure(new Error("bad definition")));

    expect(inbox.isDeadLetter()).toBe(true);
  });

  it("is not a dead letter after a retryable failure", () => {
    const inbox = Inbox.createMock();

    inbox.markAsFailed(new Error("mongo is down"));

    expect(inbox.isDeadLetter()).toBe(false);
  });
});
