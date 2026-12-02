import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../../common/config.js";
import { Outbox } from "./outbox.js";

describe("Outbox.validationSchema", () => {
  const validProps = {
    target: "arn:some:target",
    event: { clientRef: "1234" },
    segregationRef: "seg-ref-1",
  };

  it("should accept valid props", () => {
    const { error } = Outbox.validationSchema.validate(validProps);
    expect(error).toBeUndefined();
  });

  it("should require target", () => {
    const { target, ...props } = validProps;
    const { error } = Outbox.validationSchema.validate(props);
    expect(error.message).toContain('"target" is required');
  });

  it("should require target to be a string", () => {
    const { error } = Outbox.validationSchema.validate({
      ...validProps,
      target: 123,
    });
    expect(error.message).toContain('"target" must be a string');
  });

  it("should require event", () => {
    const { event, ...props } = validProps;
    const { error } = Outbox.validationSchema.validate(props);
    expect(error.message).toContain('"event" is required');
  });

  it("should require event to be an object", () => {
    const { error } = Outbox.validationSchema.validate({
      ...validProps,
      event: "not-an-object",
    });
    expect(error.message).toContain('"event" must be of type object');
  });

  it("should require segregationRef", () => {
    const { segregationRef, ...props } = validProps;
    const { error } = Outbox.validationSchema.validate(props);
    expect(error.message).toContain('"segregationRef" is required');
  });

  it("should require segregationRef to be a string", () => {
    const { error } = Outbox.validationSchema.validate({
      ...validProps,
      segregationRef: 42,
    });
    expect(error.message).toContain('"segregationRef" must be a string');
  });

  it("should strip unknown properties", () => {
    const { value } = Outbox.validationSchema.validate(
      { ...validProps, unknown: "field" },
      { stripUnknown: true },
    );
    expect(value).not.toHaveProperty("unknown");
  });

  it("should report all errors when abortEarly is false", () => {
    const { error } = Outbox.validationSchema.validate(
      {},
      { abortEarly: false },
    );
    expect(error.details).toHaveLength(3);
  });
});

describe("Outbox model", () => {
  it("creates a model from a document with only what its delivery reads", () => {
    const read = {
      _id: "68f0cbf0680515dd0e0359d2",
      target: "arn:aws:sns:eu-west-2:000000000000:gas__sns__create_agreement",
      event: { id: "54016d5e-d489-4fa4-9079-9725bdf6d41a" },
      segregationRef: "seg-ref-1",
    };

    const model = Outbox.fromDocument({
      ...read,
      completionAttempts: 1,
      status: "PROCESSING",
      claimedBy: "9216e9d3-611d-41e3-bc60-a0793964e30c",
    });

    expect(model).toBeInstanceOf(Outbox);
    expect(model).toMatchObject(read);
  });

  it("inserts a row that nothing has happened to", () => {
    const publication = {
      target: "arn:some:target",
      event: { id: "evt-1" },
      segregationRef: "ref-1",
      eventType: "case.create",
      refs: ["ref:abc-123"],
    };

    const before = Date.now();
    const document = new Outbox(publication).toDocument();

    expect(document).toEqual({
      _id: undefined,
      ...publication,
      publicationDate: expect.any(Date),
      status: "PUBLISHED",
      completionAttempts: 0,
      completionDate: null,
      expireAt: null,
      lastError: null,
      errorKey: null,
      claimedBy: null,
      claimExpiresAt: null,
    });
    expect(document.publicationDate.getTime()).toBeGreaterThanOrEqual(before);
  });

  it("stores a delivery sequence only where it is given one", () => {
    expect(
      Outbox.createMock({ deliverySequence: 3 }).toDocument().deliverySequence,
    ).toBe(3);
    expect(Outbox.createMock().toDocument()).not.toHaveProperty(
      "deliverySequence",
    );
  });

  it("should throw Boom error when required fields are missing", () => {
    expect(() => new Outbox({})).toThrow(
      /Invalid Outbox:.*"target" is required.*"event" is required.*"segregationRef" is required/,
    );
  });

  it("should throw Boom error when target is missing", () => {
    expect(
      () =>
        new Outbox({
          event: { clientRef: "1234" },
          segregationRef: "seg-ref-1",
        }),
    ).toThrow(/"target" is required/);
  });

  it("should prefer the segregation reference derived from event data", () => {
    const event = {
      data: { clientRef: "CR001", grantCode: "GC001" },
      messageGroupId: "other-group",
    };
    expect(Outbox.getSegregationRef(event)).toBe("CR001-GC001");
  });

  it("should fall back to the event message group when data has no routing fields", () => {
    const event = {
      data: { source: { clientRef: "CR001" } },
      messageGroupId: "CR001",
    };
    expect(Outbox.getSegregationRef(event)).toBe("CR001");
  });
});

describe("outbox model save", () => {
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
    expect(() => Outbox.createMock().save).toThrow("no pending save");
  });

  it("writes a completion and its deadline, and nothing of the event, its error or its history", () => {
    const event = Outbox.createMock();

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
    const event = Outbox.createMock();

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
    const event = Outbox.createMock();

    event.markAsComplete();
    event.markAsFailed(new Error("save failed"));

    expect(event.save.state).toMatchObject({
      status: "FAILED",
      completionDate: null,
      expireAt: null,
    });
  });
});
