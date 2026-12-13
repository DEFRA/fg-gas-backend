import { once } from "node:events";
import { createServer } from "node:http";
import { BSON, BSONRegExp, Code } from "mongodb";
import {
  startEnvelopeOf,
  withStartAt,
} from "../../src/common/explore/start-envelope.js";

// An owner's query endpoint, POST /actuators/explore/query, as
// docs/explore-query-contract.md sections 2 to 5 give it, over one database
// and an allow list: what GAS's tests read an owner's sources through, so
// the whole path from GAS's engine to mongod and back runs in a test. It
// checks what the contract has an owner check, so a read GAS plans outside
// the contract fails here too, and records each read it was sent.

const { EJSON } = BSON;

const RECORD = 0x01;
const STATUS = 0x02;
const MAX_LIMIT = 20_001;
const MAX_SKIP = 4999;
const MAX_BODY = 4 * 1024 * 1024;
const MAX_DEPTH = 32;
const OWNER_MAX_TIME_MS = 10_000;
const SIZE_FAILED = 17_124;
const MAX_TIME_MS_EXPIRED = 50;
const SIZE_TYPE =
  /The argument to \$size must be an array, but was of type: ([A-Za-z]+)$/;

const FILTER_OPS = new Set([
  "$and",
  "$or",
  "$nor",
  "$in",
  "$lt",
  "$lte",
  "$gte",
]);
const STAGES = new Set(["$match", "$replaceWith", "$project", "$unwind"]);
const FIELD_PATH = /^\$[^$]/;
const EXPRESSIONS = new Set(["$size", "$sum", "$min", "$max", "$literal"]);
const UNWIND_KEYS = new Set([
  "path",
  "includeArrayIndex",
  "preserveNullAndEmptyArrays",
]);

const BODY_FIELDS = {
  find: ["filter", "projection", "sort", "hint", "skip", "limit", "preview"],
  countDocuments: ["filter", "hint", "limit"],
  aggregate: ["pipeline", "hint", "limit", "preview"],
  estimatedDocumentCount: [],
};

const refused = (refusal) => Object.assign(new Error(refusal), { refusal });

const isObject = (value) =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  value._bsontype === undefined &&
  !(value instanceof Date);

const checkValue = (value, depth) => {
  if (depth > MAX_DEPTH) {
    throw refused("INVALID");
  }

  if (value instanceof BSONRegExp || value instanceof RegExp) {
    throw refused("OPERATOR");
  }

  if (value instanceof Code) {
    throw refused("OPERATOR");
  }
};

const walkFilter = (value, depth = 0) => {
  checkValue(value, depth);

  if (Array.isArray(value)) {
    value.forEach((inner) => walkFilter(inner, depth + 1));
  } else if (isObject(value)) {
    for (const [key, inner] of Object.entries(value)) {
      if (key.startsWith("$") && !FILTER_OPS.has(key)) {
        throw refused("OPERATOR");
      }

      walkFilter(inner, depth + 1);
    }
  }
};

const walkExpression = (value, depth = 0) => {
  checkValue(value, depth);

  if (typeof value === "string" && value.startsWith("$$")) {
    if (value !== "$$ROOT") {
      throw refused("OPERATOR");
    }
  } else if (Array.isArray(value)) {
    value.forEach((inner) => walkExpression(inner, depth + 1));
  } else if (isObject(value)) {
    for (const [key, inner] of Object.entries(value)) {
      if (key.startsWith("$") && !EXPRESSIONS.has(key)) {
        throw refused("OPERATOR");
      }

      walkExpression(inner, depth + 1);
    }
  }
};

// `$group` only as a pipeline's one stage, the distinct values of one path.
const isDistinct = (pipeline) => {
  const [stage] = pipeline;
  const body = stage?.$group;

  return (
    pipeline.length === 1 &&
    Object.keys(stage).length === 1 &&
    isObject(body) &&
    Object.keys(body).length === 1 &&
    typeof body._id === "string" &&
    FIELD_PATH.test(body._id)
  );
};

const walkStage = (stage) => {
  const keys = Object.keys(stage ?? {});

  if (keys.length !== 1 || !STAGES.has(keys[0])) {
    throw refused("OPERATOR");
  }

  const [name] = keys;
  const body = stage[name];

  if (name === "$match") {
    walkFilter(body, 1);
  } else if (name === "$unwind") {
    if (
      !isObject(body) ||
      Object.keys(body).some((key) => !UNWIND_KEYS.has(key))
    ) {
      throw refused("OPERATOR");
    }
  } else {
    walkExpression(body, 1);
  }
};

const walkProjection = (projection) => {
  for (const [key, value] of Object.entries(projection ?? {})) {
    if (key.startsWith("$")) {
      throw refused("OPERATOR");
    }

    if (isObject(value)) {
      const keys = Object.keys(value);

      if (
        keys.length !== 1 ||
        keys[0] !== "$bsonSize" ||
        value.$bsonSize !== "$$ROOT"
      ) {
        throw refused("OPERATOR");
      }
    }
  }
};

const sameKey = (a, b) => {
  const left = Object.entries(a ?? {});
  const right = Object.entries(b);

  return (
    left.length === right.length &&
    left.every(
      ([name, direction], n) =>
        name === right[n][0] && Number(direction) === right[n][1],
    )
  );
};

// What the allow list lets a collection be read by.
const entryOf = (allowList, collection) => {
  if (!Object.hasOwn(allowList, collection)) {
    throw refused("COLLECTION");
  }

  return allowList[collection];
};

const checkHint = (entry, read) => {
  if (read.op === "estimatedDocumentCount") {
    if (!entry.scan) {
      throw refused("HINT");
    }

    return;
  }

  if (read.hint === undefined) {
    if (!entry.scan) {
      throw refused("HINT");
    }

    return;
  }

  const keys = [{ _id: 1 }, ...(entry.indexes ?? [])];

  if (!keys.some((key) => sameKey(read.hint, key))) {
    throw refused("HINT");
  }
};

// The hint's last keys, in its order, every direction as in the index or
// every one reversed.
const isHintEnd = (sort, hint) => {
  const sorted = Object.entries(sort);
  const end = Object.entries(hint).slice(-sorted.length);
  const same = (flip) =>
    sorted.every(
      ([name, direction], n) =>
        name === end[n][0] && Number(direction) === flip * Number(end[n][1]),
    );

  return (
    sorted.length > 0 && end.length === sorted.length && (same(1) || same(-1))
  );
};

const checkSort = (read) => {
  if (read.sort === undefined) {
    return;
  }

  if (
    read.op !== "find" ||
    read.hint === undefined ||
    !isHintEnd(read.sort, read.hint)
  ) {
    throw refused("SORT");
  }
};

const isPreview = (read) => {
  if (read.preview === undefined) {
    return true;
  }

  return read.op === "find"
    ? read.preview === true
    : isObject(read.preview) &&
        Object.keys(read.preview).length === 1 &&
        typeof read.preview.field === "string";
};

const checkCaps = (read) => {
  if (read.op === "estimatedDocumentCount") {
    return;
  }

  if (
    !Number.isInteger(read.limit) ||
    read.limit < 1 ||
    read.limit > MAX_LIMIT
  ) {
    throw refused("LIMITS");
  }

  if (
    read.skip !== undefined &&
    (!Number.isInteger(read.skip) || read.skip < 0 || read.skip > MAX_SKIP)
  ) {
    throw refused("LIMITS");
  }
};

const MONGO_FIELDS = ["filter", "pipeline", "projection", "sort", "hint"];

const readOf = (body) => {
  const allowed = BODY_FIELDS[body?.op];

  if (
    !allowed ||
    Object.keys(body).some(
      (key) => !["collection", "op", ...allowed].includes(key),
    )
  ) {
    throw refused("INVALID");
  }

  try {
    return Object.fromEntries(
      Object.entries(body).map(([key, value]) => [
        key,
        MONGO_FIELDS.includes(key)
          ? EJSON.deserialize(value, { relaxed: false })
          : value,
      ]),
    );
  } catch {
    throw refused("INVALID");
  }
};

const checkRead = (allowList, read) => {
  if (!isPreview(read)) {
    throw refused("INVALID");
  }

  const entry = entryOf(allowList, read.collection);

  if (["find", "countDocuments"].includes(read.op)) {
    walkFilter(read.filter ?? {});
  }

  if (read.op === "aggregate") {
    if (!Array.isArray(read.pipeline) || read.pipeline.length > 20) {
      throw refused("INVALID");
    }

    if (!isDistinct(read.pipeline)) {
      read.pipeline.forEach(walkStage);
    }
  }

  walkProjection(read.projection);
  checkHint(entry, read);
  checkSort(read);
  checkCaps(read);
};

// ── Answers ──

const mongodStatus = (error, sent) => {
  if (error.code === MAX_TIME_MS_EXPIRED) {
    return { status: "timeout", sent };
  }

  if (typeof error.code !== "number") {
    return { status: "ownerError", sent };
  }

  const sizeType =
    error.code === SIZE_FAILED
      ? SIZE_TYPE.exec(String(error.errmsg ?? error.message))?.[1]
      : undefined;

  return {
    status: "mongoError",
    sent,
    code: error.code,
    codeName: error.codeName,
    ...(sizeType && { sizeType }),
  };
};

const frame = (tag, doc) => Buffer.concat([Buffer.from([tag]), doc]);

const writeFrame = async (res, tag, doc) => {
  if (!res.write(frame(tag, doc))) {
    await once(res, "drain");
  }
};

const cursorOf = (collection, read, maxTimeMS) => {
  const options = {
    hint: read.hint,
    maxTimeMS,
    allowDiskUse: false,
    raw: true,
  };

  return read.op === "find"
    ? collection.find(read.filter, {
        ...options,
        projection: read.projection,
        sort: read.sort,
        skip: read.skip,
        limit: read.limit,
      })
    : collection.aggregate([...read.pipeline, { $limit: read.limit }], options);
};

const startOfRecord = (read, buf) =>
  read.op === "find"
    ? startEnvelopeOf(buf)
    : withStartAt(buf, read.preview.field);

const streamRecords = async (ctx, read, res) => {
  const cursor = cursorOf(
    ctx.db.collection(read.collection),
    read,
    ctx.maxTimeMS,
  );
  let sent = 0;
  let bytes = 0;
  let status = null;

  res.once("close", () => cursor.close().catch(() => {}));
  res.writeHead(200, {
    "content-type": "application/octet-stream",
    "cache-control": "no-store",
  });

  try {
    for await (const raw of cursor) {
      if (res.destroyed) {
        return;
      }

      const record = read.preview ? startOfRecord(read, raw) : raw;

      if (bytes + record.length + 1 > ctx.maxBytes) {
        status = { status: "tooBig", sent };
        break;
      }

      bytes += record.length + 1;
      sent += 1;
      await writeFrame(res, RECORD, record);

      if (sent === read.limit) {
        status = { status: "limit", sent };
        break;
      }
    }

    status ??= { status: "done", sent };
  } catch (error) {
    status =
      read.preview && !error.code
        ? { status: "ownerError", sent }
        : mongodStatus(error, sent);
  } finally {
    await cursor.close().catch(() => {});
  }

  if (!res.destroyed) {
    ctx.ended(read, status);
    res.end(frame(STATUS, BSON.serialize(status)));
  }
};

const countOf = async (ctx, read) => {
  const collection = ctx.db.collection(read.collection);

  try {
    const count =
      read.op === "countDocuments"
        ? await collection.countDocuments(read.filter, {
            hint: read.hint,
            limit: read.limit,
            maxTimeMS: ctx.maxTimeMS,
          })
        : await collection.estimatedDocumentCount({ maxTimeMS: ctx.maxTimeMS });

    return { status: "done", count };
  } catch (error) {
    const { sent, ...status } = mongodStatus(error, 0);

    return status;
  }
};

const readBody = async (req) => {
  const chunks = [];
  let length = 0;

  for await (const chunk of req) {
    length += chunk.length;

    if (length > MAX_BODY) {
      return null;
    }

    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString("utf8");
};

const answerJson = (res, statusCode, body) => {
  res.writeHead(statusCode, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const isHeaderSet = (req) =>
  req.headers["x-actor"] &&
  req.headers["x-actor-id"] &&
  /^[0-9a-f-]{36}$/.test(req.headers["x-explore-query-id"] ?? "") &&
  Number(req.headers["x-explore-time-left-ms"]) >= 1;

// `allowList`: the collections it lets Explore read, each with the index keys
// a read may hint and whether it may be scanned
// (docs/explore-query-contract.md, section 2). `token`: the credential it takes.
// `maxBytes`: its byte cap. `rooms`: how many reads it admits at once.
// `slow(read)`: a pause before answering a read, to hold it open in a test.
export const exploreQueryOwner = ({
  db,
  allowList,
  token = "owner-token",
  maxBytes = 32 * 1024 * 1024,
  rooms = 8,
  perQuery = 4,
  slow = async () => {},
}) => {
  const running = new Map();
  const owner = {
    reads: [],
    ended: [],
    refused: [],
    busiest: 0,
    running: () => [...running.values()].reduce((sum, n) => sum + n, 0),
  };

  const enter = (queryId) => {
    if (owner.running() >= rooms || (running.get(queryId) ?? 0) >= perQuery) {
      return false;
    }

    running.set(queryId, (running.get(queryId) ?? 0) + 1);
    owner.busiest = Math.max(owner.busiest, running.get(queryId));

    return true;
  };

  const leave = (queryId) => {
    const left = running.get(queryId) - 1;

    if (left === 0) {
      running.delete(queryId);
    } else {
      running.set(queryId, left);
    }
  };

  const handle = async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      return answerJson(res, 401, { statusCode: 401 });
    }

    const text = await readBody(req);

    if (text === null) {
      return answerJson(res, 413, { statusCode: 413 });
    }

    let read;

    try {
      if (req.headers["x-explore-protocol"] !== "1") {
        throw refused("PROTOCOL");
      }

      if (!isHeaderSet(req)) {
        throw refused("INVALID");
      }

      read = readOf(JSON.parse(text));
      checkRead(allowList, read);
    } catch (error) {
      owner.refused.push(error.refusal ?? "INVALID");

      return answerJson(res, 400, {
        statusCode: 400,
        reason: "EXPLORE_QUERY_REFUSED",
        refusal: error.refusal ?? "INVALID",
      });
    }

    const queryId = req.headers["x-explore-query-id"];

    if (!enter(queryId)) {
      return answerJson(res, 429, {
        statusCode: 429,
        reason: "EXPLORE_QUERY_BUSY",
      });
    }

    owner.reads.push({ read, headers: req.headers });

    const ctx = {
      db,
      maxBytes,
      maxTimeMS: Math.min(
        Number(req.headers["x-explore-time-left-ms"]),
        OWNER_MAX_TIME_MS,
      ),
      ended: (asked, status) => owner.ended.push({ read: asked, status }),
    };

    try {
      await slow(read);

      if (read.op === "find" || read.op === "aggregate") {
        await streamRecords(ctx, read, res);
      } else {
        const status = await countOf(ctx, read);

        ctx.ended(read, status);
        answerJson(res, 200, status);
      }
    } finally {
      leave(queryId);
    }
  };

  const server = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/actuators/explore/query") {
      return answerJson(res, 404, { statusCode: 404 });
    }

    handle(req, res).catch(() => {
      if (!res.headersSent) {
        answerJson(res, 500, { statusCode: 500 });
      } else {
        res.destroy();
      }
    });
  });

  return Object.assign(owner, {
    start: async () => {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");

      return `http://127.0.0.1:${server.address().port}`;
    },
    stop: async () => {
      server.closeAllConnections();
      server.close();
    },
  });
};
