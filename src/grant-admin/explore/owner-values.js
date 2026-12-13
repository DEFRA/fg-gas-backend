import { keyOf } from "../../common/buckets/bucket.js";
import { MAX_VALUES } from "../../common/buckets/engine.js";
import { readTimeoutMs } from "../../common/read-timeout.js";

// The values of an owner source's `stored` fact, read by GAS through the
// owner's query endpoint as the lists read their own
// (docs/explore-owners.md, read 17): the distinct values
// of the fact, one more than a fact suggests at most, to tell too many.
const READ_LIMIT = MAX_VALUES + 1;

const SMALL = "small";

const leadLineOf = (bucket, fact) =>
  bucket.indexes.find((line) => line[0] === fact);

// A big source's read goes through the first index line the fact leads; a
// small source's collection is read whole, so is sent no hint, as its owner
// allows.
const hintOf = (source, bucket, fact) =>
  source.size === SMALL
    ? {}
    : { hint: keyOf(bucket, leadLineOf(bucket, fact)) };

const byText = (a, b) => String(a).localeCompare(String(b));

// `readStored(bucket, fact)` for knownValuesOf: the fact's values, null
// dropped, in order, or null when there are more than a fact suggests. A
// failed read rejects; the caller decides what that loses.
export const readOwnerValues = (source, store) => async (bucket, fact) => {
  const groups = await store
    .collection(bucket.collection)
    .aggregate([{ $group: { _id: `$${fact}` } }], {
      ...hintOf(source, bucket, fact),
      limit: READ_LIMIT,
      maxTimeMS: readTimeoutMs(),
    })
    .toArray();
  const values = groups
    .map(({ _id }) => _id)
    .filter((value) => value !== null)
    .sort(byText);

  return values.length > MAX_VALUES ? null : values;
};
