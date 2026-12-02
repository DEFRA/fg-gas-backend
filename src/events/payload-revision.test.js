import { describe, expect, it } from "vitest";
import { payloadRevisionOf } from "./payload-revision.js";

describe("payloadRevisionOf", () => {
  it("reads a missing counter as 0", () => {
    expect(payloadRevisionOf({})).toBe(0);
  });

  it("reads the stored counter", () => {
    expect(payloadRevisionOf({ payloadRevision: 4 })).toBe(4);
  });

  it.each([null, "1", 1.5])("refuses %j", (payloadRevision) => {
    expect(() => payloadRevisionOf({ payloadRevision })).toThrow(TypeError);
  });
});
