import { describe, expect, it } from "vitest";
import {
  actorName,
  duration,
  latency,
  latencyTitle,
  statusDisplay,
} from "./event-display.js";

describe("statusDisplay", () => {
  it("spells PUBLISHED as a quiet, settled state", () => {
    expect(statusDisplay("PUBLISHED")).toEqual({
      statusLabel: "Queued",
      statusRole: "neutral",
    });
  });

  it("spells PROCESSING as in flight", () => {
    expect(statusDisplay("PROCESSING")).toEqual({
      statusLabel: "Processing",
      statusRole: "info",
    });
  });

  it("spells FAILED as a warning", () => {
    expect(statusDisplay("FAILED")).toEqual({
      statusLabel: "Failed",
      statusRole: "warning",
    });
  });

  it("spells RESUBMITTED as a warning too", () => {
    expect(statusDisplay("RESUBMITTED")).toEqual({
      statusLabel: "Resubmitted",
      statusRole: "warning",
    });
  });

  it("spells COMPLETED as a success", () => {
    expect(statusDisplay("COMPLETED")).toEqual({
      statusLabel: "Completed",
      statusRole: "success",
    });
  });

  it("spells DEAD_LETTER in two words, as an error", () => {
    expect(statusDisplay("DEAD_LETTER")).toEqual({
      statusLabel: "Dead letter",
      statusRole: "error",
    });
  });

  it("spells PURGED neutrally, and never as an error", () => {
    expect(statusDisplay("PURGED")).toEqual({
      statusLabel: "Purged",
      statusRole: "neutral",
    });
  });

  it("keeps a status nobody has seen in its own spelling, with a neutral badge", () => {
    expect(statusDisplay("QUARANTINED")).toEqual({
      statusLabel: "QUARANTINED",
      statusRole: "neutral",
    });
  });
});

describe("actorName", () => {
  it("keeps a named operator verbatim", () => {
    expect(actorName("Ada Lovelace")).toBe("Ada Lovelace");
  });

  it.each([[null], [""], ["   "]])("names %p as the platform itself", (by) => {
    expect(actorName(by)).toBe("System");
  });

  it("invents no actor where the field is missing", () => {
    expect(actorName(undefined)).toBeUndefined();
  });

  it("does not mistake an operator whose name contains spaces", () => {
    expect(actorName(" Ada ")).toBe(" Ada ");
  });
});

describe("duration", () => {
  it("reports under a second in whole milliseconds", () => {
    expect(duration(0)).toBe("0ms");
    expect(duration(940)).toBe("940ms");
    expect(duration(999)).toBe("999ms");
  });

  it("reports seconds to a tenth", () => {
    expect(duration(1000)).toBe("1.0s");
    expect(duration(1250)).toBe("1.3s");
    expect(duration(59_000)).toBe("59.0s");
  });

  it("carries 59.97 seconds up into a minute", () => {
    expect(duration(59_970)).toBe("1m 0s");
  });

  it("reports minutes and seconds past a minute", () => {
    expect(duration(60_000)).toBe("1m 0s");
    expect(duration(90_000)).toBe("1m 30s");
  });

  it("reports hours and minutes past an hour", () => {
    expect(duration(3_600_000)).toBe("1h 0m");
    expect(duration(20_040_000)).toBe("5h 34m");
  });
});

describe("latency", () => {
  it("measures the gap between two instants", () => {
    expect(
      latency("2026-06-16T10:00:00.000Z", "2026-06-16T10:00:01.500Z"),
    ).toBe("1.5s");
  });

  it("is null where either instant is missing", () => {
    expect(latency(null, "2026-06-16T10:00:01.500Z")).toBeNull();
    expect(latency("2026-06-16T10:00:00.000Z", null)).toBeNull();
    expect(latency("2026-06-16T10:00:00.000Z", undefined)).toBeNull();
  });

  it("is null where either instant cannot be read", () => {
    expect(latency("not a date", "2026-06-16T10:00:01.500Z")).toBeNull();
    expect(latency("2026-06-16T10:00:00.000Z", "not a date")).toBeNull();
  });

  it("floors a completion recorded before its start at zero", () => {
    expect(
      latency("2026-06-16T10:00:01.000Z", "2026-06-16T10:00:00.000Z"),
    ).toBe("0ms");
  });
});

describe("latencyTitle", () => {
  it("says what the two ends of the figure are, per box", () => {
    expect(latencyTitle("inbox")).toBe("Received to completed");
    expect(latencyTitle("outbox")).toBe("Queued to delivered to SNS");
  });
});
