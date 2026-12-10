import { BSON, Double } from "mongodb";
import {
  elementsOf,
  isBsonDocument,
} from "../../common/raw-bson/bson-bytes.js";
import { refuseQuery } from "../../common/explore/refusal.js";
import { readStartEnvelope } from "../../common/explore/start-envelope.js";
import {
  SIZE_FAILED,
  mongodFailure,
  readCut,
  readTimedOut as timedOut,
  sizeFailure,
  unanswered,
} from "../../common/explore/store.js";
import { logger } from "../../common/logger.js";

// The store an owner's source reads through: each read the engine makes is
// sent to the owner that owns the collection as one request to its query
// endpoint, and answered as a local read would be
// (docs/explore-query-contract.md). The engine can't tell them apart: a cursor
// iterates records, raw or decoded as the read asked, and a read fails in the
// store's words (common/explore/store.js).

const { EJSON } = BSON;

// The protocol GAS speaks, sent on every read; an owner on another refuses it.
export const PROTOCOL = 1;

// The most reads one query has running at an owner at once: two boxes,
// each a read and a count (docs/explore-query-contract.md, section 5).
export const READS_PER_QUERY = 4;

// The owner reads for the time GAS has left, less a margin for the
// answer to come back.
export const MARGIN_MS = 500;

const RECORD = 0x01;
const STATUS = 0x02;
const TAG = 1;
const INT32 = 4;

// The largest record mongod returns, and what a pipeline wraps around it.
const MIB = 1024 * 1024;
const MAX_RECORD_MIB = 17;
const MAX_FRAME = MAX_RECORD_MIB * MIB;

// The most record bytes an answer holds, each frame's tag counted, as the
// owner counts them (docs/explore-query-contract.md, section 4).
export const MAX_ANSWER_BYTES = 32 * MIB;

// The most a JSON answer (a count, or a refusal) is read of.
export const MAX_JSON_BYTES = 64 * 1024;

const OK = 200;
const BAD_REQUEST = 400;
const TOO_MANY_REQUESTS = 429;
const REQUEST_TIMEOUT = 408;
const GATEWAY_TIMEOUT = 504;
const TIMEOUT_STATUSES = new Set([REQUEST_TIMEOUT, GATEWAY_TIMEOUT]);
const DOCUMENT = 0x03;

// The longest code name a failed status may carry: mongod's are far shorter.
const MAX_CODE_NAME = 64;

// ── What is sent ──

const INT32_BITS = 31;
const INT32_MAX = 2 ** INT32_BITS - 1;
const INT32_MIN = -(2 ** INT32_BITS);

const isPlain = (value) =>
  typeof value === "object" &&
  value !== null &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

const isWideInteger = (value) =>
  Number.isInteger(value) && (value > INT32_MAX || value < INT32_MIN);

// A number as the driver would send it: an integer past 32 bits is a double,
// where canonical EJSON would make it an Int64.
const asSent = (value) => {
  if (typeof value === "number") {
    return isWideInteger(value) ? new Double(value) : value;
  }

  if (Array.isArray(value)) {
    return value.map(asSent);
  }

  return isPlain(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, inner]) => [key, asSent(inner)]),
      )
    : value;
};

export const ejsonOf = (value) =>
  EJSON.serialize(asSent(value), { relaxed: false });

const MONGO_FIELDS = ["filter", "pipeline", "projection", "sort", "hint"];

// The request body: plain JSON, its MongoDB values canonical EJSON, and only
// what was given.
export const bodyOf = (read) =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(read)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [
          key,
          MONGO_FIELDS.includes(key) ? ejsonOf(value) : value,
        ]),
    ),
  );

// ── What comes back ──

const protocolFailure = (what) =>
  Object.assign(new Error(`Explore read answer ${what}`), {
    protocol: true,
  });

// What has arrived of an answer and isn't yet a whole frame.
const heldOf = () => ({ chunks: [], bytes: 0 });

const hold = (held, chunk) => {
  held.chunks.push(chunk);
  held.bytes += chunk.length;
};

// The next whole frame held, a tag and one BSON document, or null. Only a
// frame's head is copied to read its length.
const nextFrame = (held) => {
  if (held.bytes < TAG + INT32) {
    return null;
  }

  const length = Buffer.concat(held.chunks, TAG + INT32).readInt32LE(TAG);

  if (length < INT32 + 1 || length > MAX_FRAME) {
    throw protocolFailure("holds a malformed frame");
  }

  if (held.bytes < TAG + length) {
    return null;
  }

  const all =
    held.chunks.length === 1 ? held.chunks[0] : Buffer.concat(held.chunks);

  held.chunks = [all.subarray(TAG + length)];
  held.bytes = all.length - TAG - length;

  return { tag: all[0], doc: all.subarray(TAG, TAG + length) };
};

// The frames of an answer, as they arrive.
export const framesOf = async function* (stream) {
  const held = heldOf();

  for await (const chunk of stream) {
    hold(held, chunk);

    for (let frame = nextFrame(held); frame; frame = nextFrame(held)) {
      yield frame;
    }
  }

  if (held.bytes > 0) {
    throw protocolFailure("ends inside a frame");
  }
};

// mongod's failure by its code; $size's with the type the owner named.
const mongodError = ({ code, codeName, sizeType }) => {
  if (code !== SIZE_FAILED) {
    return mongodFailure({ code, codeName });
  }

  return sizeFailure(typeof sizeType === "string" ? sizeType : null);
};

// The type name $size's failure may carry, as the contract bounds it: it is
// shown to the operator, so nothing else of an owner's text gets that far.
const SIZE_TYPE = /^[A-Za-z]{1,24}$/;

const isCodeName = (codeName) =>
  typeof codeName === "string" &&
  codeName.length > 0 &&
  codeName.length <= MAX_CODE_NAME;

// A failed status as mongod's failure must be: its code and its code's name,
// and a type for $size's only if it names one.
const isMongodStatus = ({ code, codeName, sizeType }) =>
  Number.isInteger(code) &&
  isCodeName(codeName) &&
  (sizeType === undefined ||
    (typeof sizeType === "string" && SIZE_TYPE.test(sizeType)));

// Any status but mongod's failure is read by its kind; mongod's only with
// its code.
const isWellFormedEnding = (status) =>
  status?.status !== "mongoError" || isMongodStatus(status);

// How a read ended, as its status says; a stream with none, or the owner's
// own failure, is the owner's failure. An answer cut at the owner's
// byte cap is a read cut after its last record.
const ENDINGS = {
  done: () => null,
  limit: () => null,
  tooBig: () => readCut(),
  timeout: () => timedOut(),
  mongoError: (status) => mongodError(status),
  ownerError: (_status, failure) => failure("ERRORED"),
};

const endingOf = (status, failure) =>
  Object.hasOwn(ENDINGS, status?.status)
    ? ENDINGS[status.status](status, failure)
    : failure("ERRORED");

// ── One read ──

const STATUS_DECODE = { promoteValues: true };

const decodeOptions = ({ promoteValues, bsonRegExp, validation }) => ({
  ...(promoteValues !== undefined && { promoteValues }),
  ...(bsonRegExp !== undefined && { bsonRegExp }),
  ...(validation !== undefined && { validation }),
});

// Records as the read asked: mongod's bytes, or decoded as the driver would.
const decoderOf = (options) =>
  options.raw
    ? (doc) => doc
    : (doc) => BSON.deserialize(doc, decodeOptions(options));

// A room for the reads of one query: a read waits its turn, and gives it up
// once answered, however it ended. A slot given up while a read waits passes
// straight to it, so no read entering meanwhile can take it as well.
export const roomOf = (size) => {
  let running = 0;
  const waiting = [];

  const release = () => {
    const next = waiting.shift();

    if (next) {
      next();
    } else {
      running -= 1;
    }
  };

  return {
    enter: async () => {
      if (running >= size) {
        await new Promise((resolve) => waiting.push(resolve));
      } else {
        running += 1;
      }

      return release;
    },
  };
};

// A JSON answer, or null when it isn't one or is longer than any should be.
const readJson = async (stream) => {
  const chunks = [];
  let bytes = 0;

  for await (const chunk of stream) {
    bytes += chunk.length;

    if (bytes > MAX_JSON_BYTES) {
      return null;
    }

    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
};

// A read's own stop: GAS's deadline for it, or the run's.
const stopFor = (ctx, maxTimeMS) => {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), maxTimeMS);
  const onStop = () => stop.abort();

  ctx.signal?.addEventListener("abort", onStop, { once: true });

  if (ctx.signal?.aborted) {
    stop.abort();
  }

  return {
    signal: stop.signal,
    end: () => {
      clearTimeout(timer);
      ctx.signal?.removeEventListener("abort", onStop);
    },
  };
};

// The codes an owner refuses a read with: only one of these is logged, so
// nothing an owner sends beyond them reaches a log.
const REFUSALS = new Set([
  "PROTOCOL",
  "INVALID",
  "COLLECTION",
  "OPERATOR",
  "HINT",
  "SORT",
  "LIMITS",
]);

const refusalCodeOf = (res, body) =>
  res.statusCode === BAD_REQUEST && REFUSALS.has(body?.refusal)
    ? `: ${body.refusal}`
    : "";

// An answer other than 200: refused as busy at the owner, it is FULL; a
// gateway's or the owner's timeout is its TIMED_OUT, as Caseworking's
// other calls say it; any other, a refused read among them, is the
// owner's failure. Each is logged by its status and refusal code only.
const refusedAnswer = async (ctx, read, res) => {
  const body = await readJson(res);

  logger.warn(
    `Explore read of ${read.collection} answered HTTP ${res.statusCode} by ${ctx.owner.label}${refusalCodeOf(res, body)}`,
  );

  if (res.statusCode === TOO_MANY_REQUESTS) {
    return refuseQuery("FULL");
  }

  return ctx.failure(
    TIMEOUT_STATUSES.has(res.statusCode) ? "TIMED_OUT" : "ERRORED",
  );
};

// No answer, as the engine should see it: out of time when GAS stopped it, a
// refusal as it is, the owner's failure as its transport gave it, and
// anything else as the owner's failure to answer.
const noAnswer = (ctx, stop, error) => {
  if (stop.signal.aborted) {
    return timedOut();
  }

  if (error.refusal) {
    return error;
  }

  return error.isBoom ? unanswered(error) : ctx.failure("ERRORED");
};

// The time a read has left to send, less the margin its answer needs back.
const sendableMs = (msLeft) => Math.floor(msLeft - MARGIN_MS);

// One request: the answer once it is 200, its room taken until `done`. Its
// time runs from when the engine asked, so a read that waited its turn has
// only what is left, and one with none left is never sent.
const sendRead = async (ctx, read, maxTimeMS) => {
  const deadline = Date.now() + maxTimeMS;

  if (!(sendableMs(maxTimeMS) >= 1)) {
    throw timedOut();
  }

  const release = await ctx.room.enter();
  const msLeft = deadline - Date.now();
  const timeLeftMs = sendableMs(msLeft);

  if (!(timeLeftMs >= 1)) {
    release();
    throw timedOut();
  }

  const stop = stopFor(ctx, msLeft);
  const done = () => {
    stop.end();
    release();
  };

  try {
    const res = await ctx.owner.query(bodyOf(read), {
      signal: stop.signal,
      headers: { ...ctx.headers, "x-explore-time-left-ms": String(timeLeftMs) },
    });

    if (res.statusCode !== OK) {
      throw await refusedAnswer(ctx, read, res);
    }

    return { res, stop, done };
  } catch (error) {
    done();
    throw noAnswer(ctx, stop, error);
  }
};

// A read or count that broke off, as the engine should see it: out of time
// when GAS stopped it, mongod's failure or the store's as it is, else the
// owner's. Only a count's answer throws the former two; a record stream's
// failures are the transport's or the protocol's, so they are the owner's.
const brokenOff = (ctx, sent, error) => {
  if (sent.stop.signal.aborted) {
    return timedOut();
  }

  if (error?.protocol) {
    logger.warn(
      `Explore read answer from ${ctx.owner.label} unreadable: ${error.message}`,
    );
  }

  return error?.unanswered || typeof error?.code === "number"
    ? error
    : ctx.failure("ERRORED");
};

// A preview envelope where the read asked for one, checked as the fetch reads
// it: the record itself for a find, its document `field` for an aggregate.
const checkPreview = (doc, preview) => {
  if (preview === true) {
    readStartEnvelope(doc);

    return;
  }

  const element = elementsOf(doc).find(({ name }) => name === preview.field);

  if (element?.type !== DOCUMENT) {
    throw protocolFailure("holds a result without its start");
  }

  readStartEnvelope(doc, element.start);
};

// A record frame as the read asked for it: well-formed BSON, its preview
// where it asked for one, and within the read's limit and the byte cap.
const checkRecord = (doc, read, ending) => {
  ending.sent += 1;
  ending.bytes += TAG + doc.length;

  if (ending.sent > read.limit) {
    throw protocolFailure("holds more records than its limit");
  }

  if (ending.bytes > MAX_ANSWER_BYTES) {
    throw protocolFailure("holds more bytes than its cap");
  }

  if (!isBsonDocument(doc, MAX_FRAME)) {
    throw protocolFailure("holds a malformed record");
  }

  if (read.preview) {
    checkPreview(doc, read.preview);
  }
};

// Each record of an answer, up to its status, which must be its last frame.
const framesUpTo = async function* (res, read, ending) {
  for await (const { tag, doc } of framesOf(res)) {
    if (ending.status !== null || ![RECORD, STATUS].includes(tag)) {
      throw protocolFailure("holds a frame after its status");
    }

    if (tag === STATUS) {
      ending.status = BSON.deserialize(doc, STATUS_DECODE);
    } else {
      checkRecord(doc, read, ending);
      yield doc;
    }
  }
};

// The records of one read, as they arrive; how it ended, once they have.
const recordsOf = async function* (ctx, read, options) {
  const sent = await sendRead(ctx, read, options.maxTimeMS);
  const decode = decoderOf(options);
  const ending = { status: null, sent: 0, bytes: 0 };

  try {
    try {
      for await (const doc of framesUpTo(sent.res, read, ending)) {
        yield decode(doc);
      }
    } catch (error) {
      throw brokenOff(ctx, sent, error);
    }

    if (ending.status !== null && ending.status.sent !== ending.sent) {
      throw brokenOff(ctx, sent, protocolFailure("miscounts its records"));
    }

    if (!isWellFormedEnding(ending.status)) {
      throw brokenOff(
        ctx,
        sent,
        protocolFailure("holds a failure without mongod's code"),
      );
    }

    const ended = endingOf(ending.status, ctx.failure);

    if (ended) {
      throw ended;
    }
  } finally {
    sent.res.destroy();
    sent.done();
  }
};

const cursorOf = (ctx, read, options) => {
  let records = null;

  const recordsNow = () => {
    records ??= recordsOf(ctx, read, options);

    return records;
  };

  return Object.freeze({
    toArray: async () => {
      const all = [];

      for await (const record of recordsNow()) {
        all.push(record);
      }

      return all;
    },
    close: async () => {
      await records?.return();
    },
    [Symbol.asyncIterator]: recordsNow,
  });
};

// The statuses a count may end with: its count, or a read's failure as
// endingOf reads it. A count is never cut or limited.
const COUNT_STATUSES = new Set(["done", "timeout", "mongoError", "ownerError"]);

// A count no read could have answered: not a whole number from 0, or more
// than a countDocuments asked for at most.
const isCountOf = (read, n) =>
  Number.isSafeInteger(n) && n >= 0 && !(read.limit < n);

const isCount = (read, answer) =>
  COUNT_STATUSES.has(answer?.status) &&
  isWellFormedEnding(answer) &&
  (answer.status !== "done" || isCountOf(read, answer.count));

const countOf = async (ctx, read, options) => {
  const sent = await sendRead(ctx, read, options.maxTimeMS);

  try {
    const answer = await readJson(sent.res).catch(() => null);

    if (!isCount(read, answer)) {
      throw protocolFailure("holds no count the read could have");
    }

    const ended = endingOf(answer, ctx.failure);

    if (ended) {
      throw ended;
    }

    return answer.count;
  } catch (error) {
    throw brokenOff(ctx, sent, error);
  } finally {
    sent.res.destroy();
    sent.done();
  }
};

const previewOf = (preview) => (preview ? { preview } : {});

const needsLimit = (op, limit) => {
  if (!Number.isInteger(limit)) {
    throw new Error(`Explore sends no ${op} without a limit`);
  }

  return limit;
};

const collectionOf = (ctx, collection) => {
  const readOf = (op, fields) => ({
    collection,
    op,
    ...fields,
  });

  return Object.freeze({
    find: (filter, options = {}) =>
      cursorOf(
        ctx,
        readOf("find", {
          filter,
          projection: options.projection,
          sort: options.sort,
          hint: options.hint,
          skip: options.skip,
          limit: needsLimit("find", options.limit),
          ...previewOf(options.preview),
        }),
        options,
      ),
    aggregate: (pipeline, options = {}) =>
      cursorOf(
        ctx,
        readOf("aggregate", {
          pipeline,
          hint: options.hint,
          limit: needsLimit("aggregate", options.limit),
          ...previewOf(options.preview),
        }),
        options,
      ),
    countDocuments: (filter, options = {}) =>
      countOf(
        ctx,
        readOf("countDocuments", {
          filter,
          hint: options.hint,
          limit: needsLimit("countDocuments", options.limit),
        }),
        options,
      ),
    estimatedDocumentCount: (options = {}) =>
      countOf(ctx, readOf("estimatedDocumentCount", {}), options),
  });
};

// The store of one query's reads of an owner's collections, for the
// operator who asked; `queryId` names the query in the owner's audit, and
// `signal` stops every read. `owner.query(body, { headers, signal })`
// sends one read and answers the HTTP response, or rejects with
// `owner.failure(reason)`, why it gave none; that is passed on as it is.
export const remoteStore = ({ owner, headers, queryId, signal }) => {
  const ctx = {
    owner,
    failure: (reason) => unanswered(owner.failure(reason)),
    signal,
    room: roomOf(READS_PER_QUERY),
    headers: {
      ...headers,
      "x-explore-protocol": String(PROTOCOL),
      "x-explore-query-id": queryId,
      "accept-encoding": "identity",
      "content-type": "application/json",
    },
  };

  return Object.freeze({
    collection: (name) => collectionOf(ctx, name),
  });
};
