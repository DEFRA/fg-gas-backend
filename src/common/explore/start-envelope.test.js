import { BSON } from "mongodb";
import { describe, expect, it } from "vitest";
import { valuesOf } from "../raw-bson/bson-bytes.js";
import { startOf } from "../raw-bson/document-start.js";
import {
  readStartEnvelope,
  startEnvelopeOf,
  withStartAt,
} from "./start-envelope.js";

const LONG = { ref: "r1", note: "x".repeat(1000), list: [1, 2, 3] };

describe("startEnvelopeOf", () => {
  it("holds a record's start as startOf cuts it, and what it printed whole", () => {
    const buf = BSON.serialize(LONG);
    const envelope = startEnvelopeOf(buf);
    const start = startOf(buf);

    expect(Object.keys(BSON.deserialize(envelope))).toEqual([
      "doc",
      "truncated",
      "quotedKey",
      "size",
      "valueCount",
    ]);
    expect(readStartEnvelope(envelope)).toEqual({
      start: { doc: start.doc, cut: true },
      printed: { bytes: buf.length, values: valuesOf(buf) },
    });
  });

  it("holds a short record whole, uncut", () => {
    const buf = BSON.serialize({ a: 1 });

    expect(readStartEnvelope(startEnvelopeOf(buf)).start).toEqual({
      doc: buf,
      cut: false,
    });
  });
});

describe("withStartAt", () => {
  it("replaces one document of a result by its envelope, keeping the rest as stored", () => {
    const doc = BSON.serialize(LONG);
    const result = BSON.serialize({ k: { id: 1 }, d: LONG, t: "x" });
    const cut = withStartAt(result, "d");
    const decoded = BSON.deserialize(cut);

    expect(Object.keys(decoded)).toEqual(["k", "d", "t"]);
    expect(decoded.k).toEqual({ id: 1 });
    expect(decoded.t).toBe("x");
    expect(BSON.serialize(decoded.d)).toEqual(startEnvelopeOf(doc));
  });

  it("refuses a field that isn't a document", () => {
    expect(() => withStartAt(BSON.serialize({ d: "text" }), "d")).toThrow(
      "Explore start field d is not a document",
    );
  });
});

describe("readStartEnvelope", () => {
  const envelope = (more) =>
    BSON.serialize({
      doc: { a: 1 },
      truncated: false,
      quotedKey: false,
      size: 12,
      valueCount: 1,
      ...more,
    });

  it("reads an envelope inside a result, where it starts", () => {
    const result = BSON.serialize({ k: 1, d: BSON.deserialize(envelope()) });
    const at = result.indexOf(envelope());

    expect(readStartEnvelope(result, at).printed).toEqual({
      bytes: 12,
      values: 1,
    });
  });

  it("says a key was quoted only where it was", () => {
    expect(readStartEnvelope(envelope({ quotedKey: true })).start).toEqual({
      doc: BSON.serialize({ a: 1 }),
      cut: false,
      quotedKey: true,
    });
  });

  it.each([
    ["a field missing", { valueCount: undefined }],
    ["a start that isn't a document", { doc: "text" }],
    ["a count of the wrong type", { size: 1.5 }],
    ["truncated not a boolean", { truncated: 1 }],
    ["a negative size", { size: -1 }],
    ["a negative value count", { valueCount: -1 }],
    ["a record shorter than its start", { size: 11 }],
    ["a start past its bound", { doc: { a: "x".repeat(9000) } }],
  ])("fails %s", (_, more) => {
    const buf = BSON.serialize(
      Object.fromEntries(
        Object.entries({
          doc: { a: 1 },
          truncated: false,
          quotedKey: false,
          size: 12,
          valueCount: 1,
          ...more,
        }).filter(([, value]) => value !== undefined),
      ),
    );

    expect(() => readStartEnvelope(buf)).toThrow(/^Explore start/);
  });
});
