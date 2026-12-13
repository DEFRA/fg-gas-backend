import { BSON } from "mongodb";
import { describe, expect, it } from "vitest";
import { sentBytes } from "./large-answers.js";

describe("sentBytes", () => {
  const idOf = (_id) => BSON.serialize({ _id }).toString("base64");
  const startOf = (value, cut = true) => ({
    doc: BSON.serialize({ value }).toString("base64"),
    cut,
  });
  const printed = { bytes: 5000, values: 3 };
  const entry = (n, more) => ({
    box: "cw.inbox",
    id: idOf(n),
    at: [],
    ...more,
  });

  it("counts a start's bytes as sent", () => {
    const start = startOf("a");

    expect(
      sentBytes([entry(1, { start, printed }), entry(2, { gone: true })]),
    ).toBe(Buffer.byteLength(start.doc, "base64"));
  });

  it("counts each sent document and the records joined beside it, never a row without one or where an event was read", () => {
    const doc = BSON.serialize({ a: 1 }).toString("base64");
    const definition = BSON.serialize({ b: "xy" }).toString("base64");
    const bytes = (text) => Buffer.byteLength(text, "base64");

    expect(
      sentBytes([
        { doc, context: { service: "GAS", box: "outbox" } },
        { doc, context: { definition } },
        { gone: true, context: { definition } },
      ]),
    ).toBe(2 * bytes(doc) + bytes(definition));
  });
});
