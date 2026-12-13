import { readCollection } from "./read-only.js";
import { refuseQuery } from "./refusal.js";
import { startEnvelopeOf, withStartAt } from "./start-envelope.js";

// Where a source's records are read: its store. `store.collection(name)` is a
// read-only view of one collection, as `readOnly` gives, that also takes the
// query contract's two options (docs/explore-query-contract.md, section 3):
// an aggregate's `limit`, and `preview` on a raw find or aggregate, each
// record then its preview envelope (`true`), or with its document `field`
// replaced by one (`{ field }`). GAS's own sources read through the local
// store, GAS's database; an owner's through the remote one its run is
// given (grant-admin/explore/remote-store.js), which sends the same read to
// the service that owns it.
//
// A store fails a read in the words below, whichever it is, so the engine
// reads one vocabulary: mongod's error by its code, a read cut short, $size
// of what isn't a list, a read out of time, or the store's own failure to
// answer at all.

// ── How a read fails ──

export const SIZE_FAILED = 17_124;
const MAX_TIME_MS_EXPIRED = 50;

const failed = (fields) =>
  Object.assign(new Error("Explore read failed"), {
    name: "MongoServerError",
    ...fields,
  });

// mongod's failure by its code alone: its message may quote a value.
export const mongodFailure = ({ code, codeName }) => failed({ code, codeName });

// A read that ran out of time, as mongod says it.
export const readTimedOut = () =>
  failed({ code: MAX_TIME_MS_EXPIRED, codeName: "MaxTimeMSExpired" });

// $size of what isn't a list, and the type it was, where the store knows it.
export const sizeFailure = (type) =>
  failed({ code: SIZE_FAILED, codeName: "Location17124", sizeType: type });

export const isSizeFailure = (error) => error?.code === SIZE_FAILED;

export const sizeTypeOf = (error) => error?.sizeType ?? null;

// A read ended early after its last whole record, at its store's byte cap: a
// window ends there, and a read that must see every record is too big.
export const readCut = () =>
  Object.assign(refuseQuery("TOO_BIG"), { cut: true });

export const isReadCut = (error) => error?.cut === true;

// The store gave no answer: passed on as it is, its reason its own.
export const unanswered = (error) => Object.assign(error, { unanswered: true });

export const isUnanswered = (error) => error?.unanswered === true;

// ── The local store ──

// mongod's own words for a $size failure, read here alone, for the type.
const SIZE_PATTERN =
  /The argument to \$size must be an array, but was of type: ([A-Za-z]+)$/;

const localFailure = (error) => {
  if (!isSizeFailure(error)) {
    return error;
  }

  const named = SIZE_PATTERN.exec(String(error.errmsg ?? error.message));

  return sizeFailure(named ? named[1] : null);
};

const rethrown = (error) => {
  throw localFailure(error);
};

const same = (record) => record;

const cursorOf = (cursor, map = same) =>
  Object.freeze({
    toArray: async () => (await cursor.toArray().catch(rethrown)).map(map),
    close: () => cursor.close(),
    async *[Symbol.asyncIterator]() {
      try {
        for await (const record of cursor) {
          yield map(record);
        }
      } catch (error) {
        rethrown(error);
      }
    },
  });

const cutOf = (preview) => {
  if (!preview) {
    return same;
  }

  return preview === true
    ? startEnvelopeOf
    : (buf) => withStartAt(buf, preview.field);
};

const limited = (pipeline, limit) =>
  limit === undefined ? pipeline : [...pipeline, { $limit: limit }];

export const localCollection = (view) =>
  Object.freeze({
    find: (filter, { preview, ...options } = {}) =>
      cursorOf(view.find(filter, options), cutOf(preview)),
    aggregate: (pipeline, { preview, limit, ...options } = {}) =>
      cursorOf(
        view.aggregate(limited(pipeline, limit), options),
        cutOf(preview),
      ),
    countDocuments: (filter, options) =>
      view.countDocuments(filter, options).catch(rethrown),
    estimatedDocumentCount: (options) =>
      view.estimatedDocumentCount(options).catch(rethrown),
  });

export const localStore = Object.freeze({
  collection: (name) => localCollection(readCollection(name)),
});

// The store a source's reads go through. Every source names its own: one
// without is a mistake, never a read of GAS's database by default.
export const storeOf = (source) => {
  if (!source?.store) {
    throw new Error(`Explore source ${source?.name} has no store`);
  }

  return source.store;
};
