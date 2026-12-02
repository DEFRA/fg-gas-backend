import { describe, expect, it } from "vitest";
import {
  eventRowSchema,
  eventSourceErrorSchema,
} from "./events-shared.schema.js";

const ticketEvent = {
  service: "gas",
  box: "outbox",
  id: "665f1c2e9a1b2c3d4e5f6a7b",
  eventId: "3f2c1a0e-0000-4000-8000-000000000000",
  type: "case.status.updated",
  status: "DEAD_LETTER",
  statusLabel: "Dead letter",
  statusRole: "error",
  createdAt: "2026-06-16T10:00:00.000Z",
  latency: null,
  latencyTitle: "Queued to delivered to SNS",
};

const validRow = (overrides) =>
  eventRowSchema.validate({ ...ticketEvent, ...overrides }).error;

describe("eventRowSchema", () => {
  it("accepts a list row", () => {
    expect(validRow()).toBeUndefined();
  });

  it("accepts a status outside the documented values", () => {
    expect(validRow({ status: "SOMETHING_ELSE" })).toBeUndefined();
  });

  it("accepts the audit label", () => {
    expect(validRow({ type: "audit" })).toBeUndefined();
  });

  it("rejects a null type - every row states what it is", () => {
    expect(validRow({ type: null })).toBeDefined();
  });

  it("requires the type key", () => {
    const { type: _type, ...rest } = ticketEvent;

    expect(eventRowSchema.validate(rest).error).toBeDefined();
  });

  it("rejects an unknown key", () => {
    expect(validRow({ unknown: true })).toBeDefined();
  });

  it.each([
    ["not ISO-8601", "16 Jun 2026"],
    ["a Date", new Date()],
  ])("rejects a createdAt that is %s", (_name, createdAt) => {
    expect(validRow({ createdAt })).toBeDefined();
  });

  it("rejects a statusRole outside the five the frontend styles", () => {
    expect(validRow({ statusRole: "danger" })).toBeDefined();
  });

  it("requires latency and its title", () => {
    for (const key of ["latency", "latencyTitle"]) {
      const { [key]: _dropped, ...event } = ticketEvent;

      expect(eventRowSchema.validate(event).error).toBeDefined();
    }
  });
});

describe("eventSourceErrorSchema", () => {
  it.each(["GAS Outbox", "CW-BE Inbox"])("accepts the hop %s", (hop) => {
    expect(eventSourceErrorSchema.validate({ hop }).error).toBeUndefined();
  });

  it("requires a hop", () => {
    expect(eventSourceErrorSchema.validate({}).error).toBeDefined();
  });
});
