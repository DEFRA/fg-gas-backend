import { setImmediate } from "node:timers/promises";
import { elementsOf, isBsonDocument } from "../raw-bson/bson-bytes.js";
import { isDecimalTag } from "./evaluate-read.js";
import { MAX_DOCUMENT_BYTES, MAX_LIMIT } from "./query-schema.js";

// Deeper than mongod nests a document, so no stored value is deeper.
const MAX_NESTING = 200;

// Rows are checked by hand, a few hundred between turns of the event loop:
// Joi takes too long over thousands of them at once.
const CHUNK = 500;

const isPlain = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isScalar = (value) =>
  typeof value === "string" ||
  (typeof value === "number" && Number.isFinite(value));

// A list inside a list, whole, the outermost at 0.
const isListCell = (value, depth) =>
  Array.isArray(value) &&
  depth < MAX_NESTING &&
  value.every((item) => isCell(item, depth + 1));

// An object, as the text that shows it.
const isObjectCell = (value) =>
  isPlain(value) &&
  Object.keys(value).length === 1 &&
  typeof value.text === "string";

const isValueCell = (value) =>
  value === null || isScalar(value) || isObjectCell(value);

const isCell = (value, depth = 0) =>
  isValueCell(value) || isListCell(value, depth);

// A value of another BSON type, as the BSON of { v }: that one element.
const isOneValue = (buf) => {
  if (!isBsonDocument(buf, MAX_DOCUMENT_BYTES)) {
    return false;
  }

  const elements = elementsOf(buf);

  return elements.length === 1 && elements[0].name === "v";
};

const ORDERED_TAGS = {
  x: (text) => isDecimalTag(text),
  n: (text) => ["NaN", "Infinity", "-Infinity"].includes(text),
  b: (value) => typeof value === "boolean",
  d: (text) => isText(text) && !Number.isNaN(Date.parse(text)),
  o: (hex) => isText(hex) && /^[0-9a-f]{24}$/i.test(hex),
  i: (value) => Number.isInteger(value),
  f: (value) =>
    (typeof value === "number" && Number.isFinite(value)) ||
    ["NaN", "Infinity", "-Infinity", "-0"].includes(value),
  l: (text) => isText(text) && /^-?\d{1,19}$/.test(text),
  e: (base64) => isText(base64) && isOneValue(Buffer.from(base64, "base64")),
  k: (entries, depth) =>
    Array.isArray(entries) &&
    entries.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        isText(entry[0]) &&
        isOrdered(entry[1], depth + 1),
    ),
};

const isTagged = (value, depth) => {
  const tags = Object.keys(value);

  return (
    tags.length === 1 &&
    Object.hasOwn(ORDERED_TAGS, tags[0]) &&
    ORDERED_TAGS[tags[0]](value[tags[0]], depth)
  );
};

const isNested = (value, depth) =>
  Array.isArray(value)
    ? value.every((item) => isOrdered(item, depth + 1))
    : isPlain(value) && isTagged(value, depth);

// A value sent typed (evaluate.js orderedOf), whole. A sum's parts carry
// its type and its Decimal128s' sum as text.
const isLeaf = (value) => value === null || isScalar(value);

const isOrdered = (value, depth = 0) =>
  isLeaf(value) || (depth < MAX_NESTING * 2 && isNested(value, depth));

export const hasCells = (cells) =>
  isPlain(cells) && Object.values(cells).every((cell) => isCell(cell));

const invalid = (path, type) =>
  Object.assign(new Error("Explore answer cannot be read"), {
    details: [{ path, type }],
  });

const isList = (items) => Array.isArray(items) && items.length <= MAX_LIMIT * 4;

const pause = (at) =>
  at % CHUNK === CHUNK - 1 ? setImmediate() : Promise.resolve();

// Each item checked by `holds`, with a turn for others every few hundred.
export const checkEach = async (items, holds, path) => {
  if (!isList(items)) {
    throw invalid(path, "array");
  }

  for (let at = 0; at < items.length; at += 1) {
    if (!holds(items[at], at)) {
      throw invalid([...path, at], "item");
    }

    await pause(at);
  }
};

const isText = (value) => typeof value === "string";

// ── A `documents` fetch's answer ──

// Where an event was read is beside the records a context joins.
const ADDED = new Set(["service", "box"]);

const base64Bytes = (text) => Buffer.byteLength(text, "base64");

const contextBytes = (context) =>
  Object.entries(context ?? {})
    .filter(([name, value]) => !ADDED.has(name) && isText(value))
    .reduce((sum, [, text]) => sum + base64Bytes(text), 0);

// The bytes a documents answer sends: its documents and the records joined
// beside them, or its starts; entries without either sending none.
const entryBytes = ({ doc, start, context }) => {
  if (isText(doc)) {
    return base64Bytes(doc) + contextBytes(context);
  }

  return isPlain(start) && isText(start.doc) ? base64Bytes(start.doc) : 0;
};

export const sentBytes = (entries) =>
  entries.reduce((sum, entry) => sum + entryBytes(entry), 0);

// ── A starts fetch's answer ──
