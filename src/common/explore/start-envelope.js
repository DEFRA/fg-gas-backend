import {
  elementBytesAt,
  isBsonDocument,
  valuesOf,
} from "../raw-bson/bson-bytes.js";
import { START_BYTES, startOf } from "../raw-bson/document-start.js";

// A record's preview envelope as the query contract sends it
// (docs/explore-query-contract.md, section 4, "Previews"): one BSON document
// of `doc`, the start itself, `truncated`, `quotedKey`, and the whole
// record's `size` and `valueCount`. Whoever reads the record cuts it, GAS for its own sources, the
// owner for an owner's, so a page of starts never carries whole records
// across the network. Written and read as bytes: the start's are the record's
// own.

const INT32 = 4;
const DOCUMENT = 0x03;
const BOOLEAN = 0x08;
const INT32_TYPE = 0x10;

const NUL = Buffer.alloc(1);

const int32 = (n) => {
  const buf = Buffer.alloc(INT32);

  buf.writeInt32LE(n);

  return buf;
};

const elementOf = (type, name, value) =>
  Buffer.concat([Buffer.of(type), Buffer.from(name), NUL, value]);

const documentOf = (elements) => {
  const body = Buffer.concat(elements);

  return Buffer.concat([int32(body.length + INT32 + 1), body, NUL]);
};

const booleanOf = (holds) => Buffer.of(holds ? 1 : 0);

// The envelope of the stored document `buf`.
export const startEnvelopeOf = (buf) => {
  const { doc, cut, quotedKey } = startOf(buf);

  return documentOf([
    elementOf(DOCUMENT, "doc", doc),
    elementOf(BOOLEAN, "truncated", booleanOf(cut)),
    elementOf(BOOLEAN, "quotedKey", booleanOf(quotedKey === true)),
    elementOf(INT32_TYPE, "size", int32(buf.length)),
    elementOf(INT32_TYPE, "valueCount", int32(valuesOf(buf))),
  ]);
};

class EnvelopeError extends Error {}

const fail = (what) => {
  throw new EnvelopeError(`Explore start ${what}`);
};

const elementsAt = (buf, at) => {
  const last = at + buf.readInt32LE(at) - 1;
  const elements = [];

  for (let next = at + INT32; next < last; next = elements.at(-1).end) {
    elements.push(elementBytesAt(buf, next, last));
  }

  return elements;
};

const nameOf = (buf, element) =>
  buf.toString("utf8", element.nameStart, element.start - 1);

// `result` with its top-level document `field` replaced, in place, by that
// document's envelope; every other element as it was.
export const withStartAt = (result, field) => {
  const parts = elementsAt(result, 0).map((element) => {
    if (nameOf(result, element) !== field) {
      return result.subarray(element.at, element.end);
    }

    if (element.type !== DOCUMENT) {
      fail(`field ${field} is not a document`);
    }

    return elementOf(
      DOCUMENT,
      field,
      startEnvelopeOf(result.subarray(element.start, element.end)),
    );
  });

  return documentOf(parts);
};

const byName = (buf, at) =>
  new Map(
    elementsAt(buf, at).map((element) => [nameOf(buf, element), element]),
  );

const isType = (element, type) => element?.type === type;

const bytesOfElement = (buf, element) =>
  Buffer.from(buf.subarray(element.start, element.end));

const int32At = (buf, element) => buf.readInt32LE(element.start);

const booleanAt = (buf, element) => buf[element.start] === 1;

const ENVELOPE_TYPES = [
  ["doc", DOCUMENT],
  ["truncated", BOOLEAN],
  ["quotedKey", BOOLEAN],
  ["size", INT32_TYPE],
  ["valueCount", INT32_TYPE],
];

const isEnvelope = (parts) =>
  ENVELOPE_TYPES.every(([name, type]) => isType(parts.get(name), type));

// What an envelope at `at` in `buf` says, checked, as the fetch keeps it:
// `start` as `startOf` gives it, and what the record printed whole. One that
// isn't an envelope fails the read.
export const readStartEnvelope = (buf, at = 0) => {
  const parts = byName(buf, at);
  const doc = parts.get("doc");
  const size = parts.get("size");
  const valueCount = parts.get("valueCount");

  if (!isEnvelope(parts)) {
    fail("is not an envelope");
  }

  const start = bytesOfElement(buf, doc);

  // A start is never longer than the record it was cut from, and a record
  // never holds fewer than no values.
  if (
    !isBsonDocument(start, START_BYTES) ||
    int32At(buf, size) < start.length ||
    int32At(buf, valueCount) < 0
  ) {
    fail("is malformed");
  }

  const quotedKey = booleanAt(buf, parts.get("quotedKey"));

  return {
    start: {
      doc: start,
      cut: booleanAt(buf, parts.get("truncated")),
      ...(quotedKey && { quotedKey: true }),
    },
    printed: {
      bytes: int32At(buf, size),
      values: int32At(buf, valueCount),
    },
  };
};
