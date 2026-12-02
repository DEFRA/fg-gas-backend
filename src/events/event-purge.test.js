import { describe, expect, it } from "vitest";
import {
  PURGE_NOTE_MAX,
  PURGE_REASON_CODES,
  PURGE_REASON_REQUIRING_NOTE,
  purgeUpdate,
} from "./event-purge.js";
import { append } from "./event-history.js";
import { nextRevision } from "./payload-revision.js";

const AT = "2026-09-21T09:00:00.000Z";
const RETENTION_DAYS = 90;
// AT + 90 days.
const DELETION_DATE = new Date("2026-12-20T09:00:00.000Z");

const anUpdate = (overrides = {}) =>
  purgeUpdate("PURGED", {
    at: AT,
    by: "donatas",
    reasonCode: "BROKEN_PAYLOAD",
    note: "the payload lost its clientRef",
    retentionDays: RETENTION_DAYS,
    ...overrides,
  });

describe("PURGE_REASON_CODES", () => {
  it("is the fixed vocabulary the admin offers, in the order it offers it", () => {
    expect(PURGE_REASON_CODES).toEqual([
      "BROKEN_PAYLOAD",
      "SENT_IN_ERROR",
      "OTHER",
    ]);
  });

  it("names the one code that cannot stand without a note", () => {
    expect(PURGE_REASON_REQUIRING_NOTE).toBe("OTHER");
    expect(PURGE_REASON_CODES).toContain(PURGE_REASON_REQUIRING_NOTE);
  });

  it("caps the note short of anything a payload would fit in", () => {
    expect(PURGE_NOTE_MAX).toBe(500);
  });
});

describe("purgeUpdate", () => {
  const set = (overrides) => anUpdate(overrides)[0].$set;

  it("sets the status, the deadline, the revision and the history in one write, and nothing else", () => {
    expect(anUpdate()).toEqual([
      {
        $set: {
          status: "PURGED",
          expireAt: DELETION_DATE,
          payloadRevision: nextRevision,
          history: append({
            kind: "purged",
            at: AT,
            by: "donatas",
            reasonCode: "BROKEN_PAYLOAD",
            note: "the payload lost its clientRef",
          }),
        },
      },
    ]);
  });

  // The TTL index compares BSON Dates; a string is simply never deleted.
  it("sets the deadline as a BSON Date", () => {
    expect(set().expireAt).toBeInstanceOf(Date);
  });

  it("counts the deadline from a shorter retention when one is configured", () => {
    expect(set({ retentionDays: 30 }).expireAt).toEqual(
      new Date("2026-10-21T09:00:00.000Z"),
    );
  });
});
