import { Decimal128, Long, ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eventDetailResponseSchema } from "../schemas/event-detail-response.schema.js";
import { toEventDetail } from "./map-event-detail.js";

const RETENTION_DAYS = 90;

const objectId = new ObjectId("665f1c2e9a1b2c3d4e5f6a7b");
const TRACEPARENT = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

const anInboxDoc = (overrides = {}) => ({
  _id: objectId,
  messageId: "msg-1",
  type: "cloud.defra.local.fg-cw-backend.case.status.updated",
  source: "CW",
  segregationRef: "GLD-9B2",
  eventType: "CaseStatusUpdated",
  status: "DEAD_LETTER",
  completionAttempts: 5,
  traceparent: TRACEPARENT,
  eventTime: "2026-06-16T10:00:00.000Z",
  publicationDate: "2026-06-16T10:00:01.000Z",
  completionDate: null,
  lastError: { name: "TypeError", message: "boom" },
  event: {
    id: "evt-1",
    time: "2026-06-16T10:00:00.000Z",
    data: { clientRef: "REF-1" },
  },
  ...overrides,
});

const anOutboxDoc = (overrides = {}) => ({
  _id: objectId,
  target:
    "arn:aws:sns:eu-west-2:000000000000:gas__sns__create_new_case_fifo.fifo",
  segregationRef: "GLD-9B2",
  eventType: "CreateCase",
  status: "DEAD_LETTER",
  completionAttempts: 5,
  publicationDate: new Date("2026-06-16T10:00:00.000Z"),
  completionDate: "2026-06-16T10:06:00.000Z",
  lastError: null,
  event: {
    id: "evt-2",
    type: "cloud.defra.local.fg-gas-backend.case.create",
    traceparent: TRACEPARENT,
    data: { clientRef: "REF-2" },
  },
  ...overrides,
});

const inboxDetail = (overrides) =>
  toEventDetail({
    service: "gas",
    box: "inbox",
    doc: anInboxDoc(overrides),
    maxAttempts: 5,
    retentionDays: RETENTION_DAYS,
  });

const outboxDetail = (overrides) =>
  toEventDetail({
    service: "gas",
    box: "outbox",
    doc: anOutboxDoc(overrides),
    maxAttempts: 5,
    retentionDays: RETENTION_DAYS,
  });

describe("toEventDetail", () => {
  const cwDoc = (doc, served) => {
    const { _id, refs, segregationRef, lastError, deliverySequence, ...rest } =
      doc;

    return {
      ...rest,
      _id: _id.toHexString(),
      payloadRevision: 0,
      payloadIsPlainJson: true,
      purgeDeletionDate: null,
      history: [],
      ...served,
    };
  };

  const cases = [
    ["a GAS inbox row", "gas", "inbox", anInboxDoc()],
    ["a GAS outbox row", "gas", "outbox", anOutboxDoc({ status: "COMPLETED" })],
    ["a Caseworking inbox row", "caseworking", "inbox", cwDoc(anInboxDoc())],
    [
      "a Caseworking outbox row",
      "caseworking",
      "outbox",
      cwDoc(anOutboxDoc(), { publicationDate: "2026-06-16T10:00:00.000Z" }),
    ],
  ];

  const optional = ["purgeIsFinal"];
  const addedBy = { useCase: "record", forbidden: "claimedBy" };

  it.each(cases)("serves %s the keys the response declares", (...args) => {
    const [, service, box, doc] = args;
    const detail = toEventDetail({
      service,
      box,
      doc,
      maxAttempts: 5,
      retentionDays: RETENTION_DAYS,
    });
    const declared = Object.keys(eventDetailResponseSchema.describe().keys);

    expect([...Object.keys(detail), addedBy.useCase].sort()).toEqual(
      declared
        .filter((key) => ![...optional, addedBy.forbidden].includes(key))
        .sort(),
    );
    expect(
      eventDetailResponseSchema.validate({ ...detail, record: null }).error,
    ).toBeUndefined();
  });

  it("maps an inbox row", () => {
    expect(inboxDetail()).toMatchObject({
      eventId: "msg-1",
      eventType: "CaseStatusUpdated",
      status: "DEAD_LETTER",
      statusLabel: "Dead letter",
      statusRole: "error",
      attempts: "5/5",
      createdAt: "2026-06-16T10:00:01.000Z",
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      payload: anInboxDoc().event,
    });
  });

  it("maps an outbox row", () => {
    expect(outboxDetail()).toMatchObject({
      eventId: "evt-2",
      eventType: "CreateCase",
      createdAt: "2026-06-16T10:00:00.000Z",
      payload: anOutboxDoc().event,
    });
  });

  it("falls back to _id for the eventId of an audit row", () => {
    const { eventId } = outboxDetail({ event: { correlationid: "c-1" } });

    expect(eventId).toBe("665f1c2e9a1b2c3d4e5f6a7b");
  });

  it("takes Caseworking's own maxAttempts", () => {
    const { attempts } = toEventDetail({
      service: "caseworking",
      box: "inbox",
      doc: cwDoc(anInboxDoc()),
      maxAttempts: 7,
    });

    expect(attempts).toBe("5/7");
  });

  it("reads nothing of a row but what it serves", () => {
    const served = JSON.stringify(
      inboxDetail({
        claimedBy: "claim-token",
        lastError: { name: "Stored", message: "stored-error" },
        errorKey: "Stored: stored-error",
      }),
    );

    expect(served).not.toContain("claim-token");
    expect(served).not.toContain("stored-error");
    expect(served).not.toContain("GLD-9B2");
  });

  it.each([
    ["payloadRevision", "2"],
    ["payloadRevision", null],
    ["payloadRevision", undefined],
    ["payloadIsPlainJson", "true"],
    ["payloadIsPlainJson", undefined],
    ["purgeDeletionDate", undefined],
  ])("serves no Caseworking row whose %s is %j", (key, value) => {
    const detail = toEventDetail({
      service: "caseworking",
      box: "inbox",
      doc: cwDoc(anInboxDoc(), { [key]: value }),
      maxAttempts: 7,
    });

    expect(
      eventDetailResponseSchema.validate({ ...detail, record: null }).error,
    ).toBeDefined();
  });

  it.each([null, {}])("refuses a GAS row whose history is %j", (history) => {
    expect(() => inboxDetail({ history })).toThrow(TypeError);
  });

  it.each([undefined, null, {}])(
    "refuses a Caseworking row whose history is %j",
    (history) => {
      expect(() =>
        toEventDetail({
          service: "caseworking",
          box: "inbox",
          doc: cwDoc(anInboxDoc(), { history }),
          maxAttempts: 7,
        }),
      ).toThrow(TypeError);
    },
  );
});

// `expireAt` in the store, "Deletion date" in the admin - hence the rename.
describe("toEventDetail expiresAt", () => {
  it("is null on a row with no deadline - every dead letter has none", () => {
    expect(inboxDetail().expiresAt).toBeNull();
    expect(outboxDetail().expiresAt).toBeNull();
  });

  it("serialises a stored Date as an instant", () => {
    const expireAt = new Date("2026-12-16T10:00:00.000Z");

    expect(inboxDetail({ expireAt }).expiresAt).toBe(
      "2026-12-16T10:00:00.000Z",
    );
    expect(outboxDetail({ expireAt }).expiresAt).toBe(
      "2026-12-16T10:00:00.000Z",
    );
  });

  // Caseworking serialises its own top-level Dates, so GAS receives a string.
  it("passes a Caseworking row's deadline through", () => {
    const detail = toEventDetail({
      service: "caseworking",
      box: "inbox",
      doc: {
        ...anInboxDoc({ history: [] }),
        _id: "665f1c2e9a1b2c3d4e5f6a7b",
        expireAt: "2026-12-16T10:00:00.000Z",
      },
      maxAttempts: 7,
    });

    expect(detail.expiresAt).toBe("2026-12-16T10:00:00.000Z");
  });
});

describe("toEventDetail outbox traceId", () => {
  it("extracts the trace-id half of a W3C event.traceparent", () => {
    expect(outboxDetail().traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
  });

  it("passes a non-W3C event.traceparent through", () => {
    expect(
      outboxDetail({
        event: { id: "evt-2", traceparent: "1a2b3c4d5e6f" },
      }).traceId,
    ).toBe("1a2b3c4d5e6f");
  });

  it("is null when the event carries no traceparent", () => {
    expect(outboxDetail({ event: { id: "evt-2" } }).traceId).toBeNull();
  });

  it("ignores a top-level traceparent on an outbox document", () => {
    expect(
      outboxDetail({
        traceparent: TRACEPARENT,
        event: { id: "evt-2" },
      }).traceId,
    ).toBeNull();
  });

  it("is null on an audit row", () => {
    expect(
      outboxDetail({
        target: "arn:aws:sns:eu-west-2:000000000000:gas__sns__audit_topic_arn",
        event: { correlationid: "corr-1", audit: { entities: [] } },
      }).traceId,
    ).toBeNull();
  });
});

describe("toEventDetail traceId", () => {
  it("extracts the 32-hex trace-id half of a W3C traceparent", () => {
    expect(inboxDetail().traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
  });

  it("accepts an upper-case W3C traceparent", () => {
    expect(
      inboxDetail({
        traceparent: "00-4BF92F3577B34DA6A3CE929D0E0E4736-00F067AA0BA902B7-01",
      }).traceId,
    ).toBe("4BF92F3577B34DA6A3CE929D0E0E4736");
  });

  it("passes a bare CDP request id through", () => {
    expect(inboxDetail({ traceparent: "1a2b3c4d5e6f" }).traceId).toBe(
      "1a2b3c4d5e6f",
    );
  });

  it("passes a traceparent whose trace-id is the wrong length through unchanged", () => {
    expect(inboxDetail({ traceparent: "00-deadbeef-0011-01" }).traceId).toBe(
      "00-deadbeef-0011-01",
    );
  });

  it.each([undefined, null, ""])(
    "is null for a %o traceparent",
    (traceparent) => {
      expect(inboxDetail({ traceparent }).traceId).toBeNull();
    },
  );
});

describe("toEventDetail purgeDeletionDate", () => {
  const NOW = new Date("2026-09-21T09:00:00.000Z");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("projects now + the retention on a GAS dead letter", () => {
    expect(inboxDetail().purgeDeletionDate).toBe("2026-12-20T09:00:00.000Z");
    expect(outboxDetail().purgeDeletionDate).toBe("2026-12-20T09:00:00.000Z");
  });

  it("tells the admin when purging a GAS outbox event is final", () => {
    expect(outboxDetail({ deliverySequence: 0 }).purgeIsFinal).toBe(true);
    expect(outboxDetail().purgeIsFinal).toBeUndefined();
  });

  it("follows a shorter configured retention", () => {
    const detail = toEventDetail({
      service: "gas",
      box: "inbox",
      doc: anInboxDoc(),
      maxAttempts: 5,
      retentionDays: 30,
    });

    expect(detail.purgeDeletionDate).toBe("2026-10-21T09:00:00.000Z");
  });

  it.each(["COMPLETED", "PURGED", "PUBLISHED", "PROCESSING", "FAILED"])(
    "is null on a %s row, which cannot be purged",
    (status) => {
      expect(inboxDetail({ status }).purgeDeletionDate).toBeNull();
      expect(outboxDetail({ status }).purgeDeletionDate).toBeNull();
    },
  );

  // The two services may be configured with different retentions.
  it("passes a Caseworking projection through untouched", () => {
    const detail = toEventDetail({
      service: "caseworking",
      box: "inbox",
      doc: {
        ...anInboxDoc({ history: [] }),
        _id: "665f1c2e9a1b2c3d4e5f6a7b",
        purgeDeletionDate: "2027-01-01T00:00:00.000Z",
      },
      maxAttempts: 7,
      retentionDays: RETENTION_DAYS,
    });

    expect(detail.purgeDeletionDate).toBe("2027-01-01T00:00:00.000Z");
  });
});

const cwDetail = (overrides = {}) =>
  toEventDetail({
    service: "caseworking",
    box: "inbox",
    doc: {
      ...anInboxDoc({ history: [] }),
      _id: "665f1c2e9a1b2c3d4e5f6a7b",
      ...overrides,
    },
    maxAttempts: 7,
    retentionDays: RETENTION_DAYS,
  });

describe("toEventDetail payloadRevision", () => {
  it("reads a GAS row never edited as revision 0", () => {
    expect(inboxDetail().payloadRevision).toBe(0);
    expect(outboxDetail().payloadRevision).toBe(0);
  });

  it("reads a GAS row's stored counter", () => {
    expect(inboxDetail({ payloadRevision: 3 }).payloadRevision).toBe(3);
  });

  it("passes a Caseworking revision through", () => {
    expect(cwDetail({ payloadRevision: 0 }).payloadRevision).toBe(0);
    expect(cwDetail({ payloadRevision: 2 }).payloadRevision).toBe(2);
  });
});

describe("toEventDetail payloadIsPlainJson", () => {
  it("is true for a GAS row holding plain JSON", () => {
    expect(inboxDetail().payloadIsPlainJson).toBe(true);
  });

  it("is false for a GAS row holding a BSON Date", () => {
    const detail = outboxDetail({
      event: {
        id: "evt-2",
        data: { submittedAt: new Date("2026-06-16T10:00:00.000Z") },
      },
    });

    expect(detail.payloadIsPlainJson).toBe(false);
  });

  it("is false for a GAS row holding an ObjectId", () => {
    expect(
      inboxDetail({ event: { id: "evt-1", data: { ref: new ObjectId() } } })
        .payloadIsPlainJson,
    ).toBe(false);
  });

  it("is false for a GAS row holding a BSON number", () => {
    expect(
      inboxDetail({
        event: {
          id: "evt-1",
          data: { big: Long.fromString("9007199254740993") },
        },
      }).payloadIsPlainJson,
    ).toBe(false);
  });

  it("passes Caseworking's answer through, which only it can compute", () => {
    expect(cwDetail({ payloadIsPlainJson: false }).payloadIsPlainJson).toBe(
      false,
    );
    expect(cwDetail({ payloadIsPlainJson: true }).payloadIsPlainJson).toBe(
      true,
    );
  });
});

describe("toEventDetail BSON numbers", () => {
  const withNumbers = () => ({
    id: "evt-1",
    data: {
      big: Long.fromString("9007199254740993"),
      safe: Long.fromNumber(679),
      amount: Decimal128.fromString("1.10"),
    },
  });
  const asText = {
    id: "evt-1",
    data: { big: "9007199254740993", safe: 679, amount: "1.10" },
  };

  it("serves them in the payload as a safe number or exact decimal text", () => {
    expect(inboxDetail({ event: withNumbers() }).payload).toEqual(asText);
  });
});
