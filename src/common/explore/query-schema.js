import Joi from "joi";
import { MAX_KEY_LENGTH } from "../buckets/error-key.js";

export const QUERY_VERSION = 4;

export const OPS = [
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
  "regex",
  "in",
  "nin",
  "empty",
  "filled",
];
export const FUNCTIONS = ["count", "sum", "min", "max"];
export const TYPES = ["text", "number", "boolean", "date", "objectId"];
export const MODES = ["rows", "groups", "count", "distinct"];
export const DOCUMENTS_MODE = "documents";

export const MAX_COLUMNS = 20;
export const MAX_TESTS = 30;
export const MAX_VALUES = 50;
export const MAX_VALUE_LENGTH = 200;
export const MAX_DEPTH = 8;
export const MAX_LIMIT = 5000;
export const MAX_UNWINDS = 4;

// The cells one answer may hold, columns × rows: more can't be shaped and
// sent without holding the service.
export const MAX_CELLS = 20_000;

// The most rows one answer holds for its columns.
export const rowCapOf = (columns) =>
  Math.min(MAX_LIMIT, Math.floor(MAX_CELLS / columns.length));

const MIB = 1024 * 1024;

// The largest document mongod stores.
export const MAX_DOCUMENT_BYTES = 16 * MIB;

// An answer of exactly one row may print its document up to these.
export const ONE_DOCUMENT_ALLOWANCE = Object.freeze({
  bytes: 16 * MIB,
  values: 250_000,
});

// The cells one page draws: each cell's text up to its first
// DRAWN_CELL_LENGTH code points, near as GPA draws it (a longer one shows
// only its start).
export const CELLS_ALLOWANCE = 2 * MIB;
export const DRAWN_CELL_LENGTH = 1000;

// The JSON of the cells one page holds whole, its rows' sort values with
// them, whatever they draw.
export const CELLS_HELD_BYTES = 8 * MIB;

// The bytes one download holds, CSV or JSON.
export const DOWNLOAD_BYTES = 256 * MIB;

// Error keys are cut by code points (error-key.js), so a key may be longer
// in UTF-16 than any other value.
const KEY_PATHS = new Set(["errorKey"]);

// Whether text is longer than a test on its path may compare. A key of
// MAX_KEY_LENGTH code points is at most twice as long in UTF-16.
export const isTooLong = (path, text) =>
  KEY_PATHS.has(path)
    ? text.length > 2 * MAX_KEY_LENGTH || [...text].length > MAX_KEY_LENGTH
    : text.length > MAX_VALUE_LENGTH;

export const maxLengthOf = (path) =>
  KEY_PATHS.has(path) ? MAX_KEY_LENGTH : MAX_VALUE_LENGTH;

// What a document is, for the query's projection: the record whole (no
// projection) or as projected, with `_id` or without (`_id: 0`); and in the
// `starts` mode, that only each record's start is sent (document-start.js).
// A `documents` fetch of whole documents also says the bytes it may send in
// all.
export const STARTS = "starts";

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

// A record's `_id` as the BSON of { _id }, typed: at most what an index key
// holds.
const MAX_ID_TEXT = 1400;

export const idText = Joi.string().max(MAX_ID_TEXT).pattern(BASE64);

const BRANCHES = {
  all: (node) => node.all,
  any: (node) => node.any,
  not: (node) => [node.not],
};

// The conditions directly under a node: none for a test.
export const childrenOf = (node) => {
  const branch = Object.keys(BRANCHES).find((kind) =>
    Object.hasOwn(node, kind),
  );

  return branch ? BRANCHES[branch](node) : [];
};

const leavesOf = (node) => {
  const below = childrenOf(node);

  return below.length ? below.flatMap(leavesOf) : [node];
};

export const testsOf = (node) => (node ? leavesOf(node) : []);
