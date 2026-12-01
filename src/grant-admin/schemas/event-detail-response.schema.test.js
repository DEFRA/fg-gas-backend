import { describe, expect, it } from "vitest";
import { eventDetailResponseSchema } from "./event-detail-response.schema.js";

const AT = "2026-06-16T10:05:00.000Z";

const ENTRIES = {
  received: { at: AT },
  attempt: {
    at: AT,
    name: "Error",
    message: "boom",
    stack: "Error: boom\n    at x",
    number: 1,
  },
  "dead-lettered": { at: AT },
  redriven: { at: AT, by: "System" },
  purged: { at: AT, by: "Ada", reasonCode: "OTHER", note: "sent twice" },
  "payload-edited": {
    at: AT,
    by: "Ada",
    note: "typo",
    before: { data: {} },
    after: { data: { a: 1 } },
  },
  delivered: { at: AT },
};

const aDetail = (overrides = {}) => ({
  eventId: "evt-1",
  eventType: "CreateCase",
  status: "DEAD_LETTER",
  statusLabel: "Dead letter",
  statusRole: "error",
  createdAt: "2026-06-16T10:00:00.000Z",
  attempts: "5/5",
  payload: { id: "evt-1", data: { clientRef: "REF-1" } },
  payloadRevision: 0,
  payloadIsPlainJson: true,
  traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
  expiresAt: null,
  history: Object.entries(ENTRIES).map(([kind, entry]) => ({ kind, ...entry })),
  purgeDeletionDate: "2026-12-16T10:00:00.000Z",
  record: { kind: "application", code: "frps-private-beta", ref: "ref-1" },
  ...overrides,
});

const errorOf = (overrides) =>
  eventDetailResponseSchema.validate(aDetail(overrides)).error;

const entryError = (kind, overrides) =>
  errorOf({ history: [{ kind, ...ENTRIES[kind], ...overrides }] });

describe("eventDetailResponseSchema", () => {
  it("is labelled EventDetail", () => {
    expect(eventDetailResponseSchema.describe().flags.label).toBe(
      "EventDetail",
    );
  });

  it("accepts a whole detail", () => {
    expect(errorOf()).toBeUndefined();
  });

  it("accepts a detail of which nothing is known but its receipt", () => {
    expect(
      errorOf({
        traceId: null,
        history: [{ kind: "received", at: AT }],
        purgeDeletionDate: null,
        record: null,
      }),
    ).toBeUndefined();
  });

  it.each(Object.keys(aDetail()))("requires %s", (key) => {
    const { [key]: _omitted, ...detail } = aDetail();

    expect(eventDetailResponseSchema.validate(detail).error).toBeDefined();
  });

  it("takes purgeIsFinal only where it is sent", () => {
    expect(errorOf({ purgeIsFinal: true })).toBeUndefined();
  });

  it("forbids claimedBy, so a claim token can never be returned", () => {
    expect(errorOf({ claimedBy: "claim-token" })).toBeDefined();
  });

  it.each(["type", "targetTopic", "errorKey", "segregationRef", "latency"])(
    "is closed against %s",
    (key) => {
      expect(errorOf({ [key]: "x" })).toBeDefined();
    },
  );

  it("keeps the payload's unknown keys rather than stripping them", () => {
    const payload = { anything: { nested: [1] } };

    expect(
      eventDetailResponseSchema.validate(aDetail({ payload })).value.payload,
    ).toEqual(payload);
  });

  it("accepts a status outside the documented values", () => {
    expect(errorOf({ status: "SOMETHING_ELSE" })).toBeUndefined();
  });

  it.each([
    ["createdAt", "16 Jun 2026"],
    ["expiresAt", "16 Jun 2026"],
    ["purgeDeletionDate", "16 Jun 2026"],
    ["attempts", 5],
    ["payloadRevision", -1],
    ["payloadRevision", null],
    ["payloadIsPlainJson", null],
    ["statusRole", "danger"],
    ["record", { kind: "grant", code: "a", ref: "b" }],
    ["history", null],
  ])("refuses %s as %j", (key, value) => {
    expect(errorOf({ [key]: value })).toBeDefined();
  });
});

describe("eventDetailResponseSchema history", () => {
  it.each(Object.keys(ENTRIES))("closes %s against any other key", (kind) => {
    expect(entryError(kind)).toBeUndefined();
    expect(entryError(kind, { unknown: true })).toBeDefined();
  });

  it.each(
    Object.entries(ENTRIES).flatMap(([kind, entry]) =>
      Object.keys(entry).map((key) => [kind, key]),
    ),
  )("requires %s's %s", (kind, key) => {
    const { [key]: _omitted, ...entry } = ENTRIES[kind];

    expect(errorOf({ history: [{ kind, ...entry }] })).toBeDefined();
  });

  it("takes a null time of a death alone", () => {
    expect(entryError("dead-lettered", { at: null })).toBeUndefined();
    expect(entryError("attempt", { at: null })).toBeDefined();
  });

  it("takes an attempt with no name, message or stack", () => {
    expect(
      entryError("attempt", { name: "", message: "", stack: null }),
    ).toBeUndefined();
  });

  it("takes a purge with no note and a reason it does not know", () => {
    expect(
      entryError("purged", { note: null, reasonCode: "SOMETHING_NEW" }),
    ).toBeUndefined();
  });

  it("takes an edit whose payloads were not kept", () => {
    expect(
      entryError("payload-edited", { before: null, after: null }),
    ).toBeUndefined();
  });

  it("refuses a kind it does not know", () => {
    expect(errorOf({ history: [{ kind: "merged", at: AT }] })).toBeDefined();
  });
});
