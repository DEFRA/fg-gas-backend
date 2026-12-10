import { STORED } from "../buckets/bucket.js";
import { REFS, scansOf } from "../buckets/plan.js";
import { readStoredValues, readTimeoutMs } from "../buckets/engine.js";
import { storeOf } from "./store.js";

const declares = {
  fact: (bucket, { fact }) => Object.hasOwn(bucket.facts, fact),
  ref: (bucket, { ref }) =>
    Object.hasOwn(bucket.refs, ref) || bucket.links.includes(ref),
  time: (bucket, _, path) => bucket.time.field === path,
  id: (_bucket, _index, path) => path === "_id",
};

// A path's index kind, where its bucket declares what it reads by: none for
// a fact, ref kind or time that bucket lacks, nor for an id off `_id`.
const isDeclared = (bucket, kind, entry) =>
  !bucket ||
  !Object.hasOwn(declares, kind) ||
  declares[kind](bucket, entry.index, entry.path);

const indexKindOf = (entry, bucket) => {
  const kind = entry.index ? Object.keys(entry.index)[0] : null;

  return isDeclared(bucket, kind, entry) ? kind : null;
};

const factNameOf = (entry) => entry.index?.fact;

const factOf = (bucket, entry) => {
  const facts = bucket ? bucket.facts : {};

  return Object.hasOwn(facts, factNameOf(entry))
    ? facts[factNameOf(entry)]
    : {};
};

const withinOf = (source, bucket, entry) => {
  const { within } = factOf(bucket, entry);
  const other = within
    ? source.paths.find((candidate) => factNameOf(candidate) === within)
    : null;

  return other ? other.path : null;
};

const isClosed = (bucket, entry) =>
  Array.isArray(factOf(bucket, entry).values) || Array.isArray(entry.labels);

// The index scans one ref takes: one for each combination of the bucket's
// lead, which every refs line starts with.
const refScansOf = (bucket) => (bucket ? scansOf(bucket, REFS, []) : 1);

const REF_KINDS = ["ref", "refs"];

// How a time is stored, where its bucket is known.
const timeStoredOf = (bucket) => (bucket ? { stored: bucket.time.type } : {});

const describePath = (source, bucket) => (entry) => {
  const index = indexKindOf(entry, bucket);

  return {
    path: entry.path,
    type: entry.type,
    index,
    closed: isClosed(bucket, entry),
    within: withinOf(source, bucket, entry),
    ...(REF_KINDS.includes(index) && { scans: refScansOf(bucket) }),
    ...(index === "time" && timeStoredOf(bucket)),
  };
};

const firstBucket = (boxes = []) => (boxes.length ? boxes[0].bucket : null);

const bucketOf = ({ bucket, boxes }) => bucket ?? firstBucket(boxes);

// Each known path's index kind, whether its values are closed, and the path
// it is within, as one box's bucket declares them.
export const describePaths = (source, bucket) =>
  new Map(
    source.paths.map((entry) => [
      entry.path,
      describePath(source, bucket)(entry),
    ]),
  );

// What a source reads, as another service reads it: its known paths and how
// each is read through an index, never its functions.
export const describeSource = (source) => ({
  name: source.name,
  label: source.label,
  service: source.service,
  size: source.size,
  noun: source.noun,
  star: source.star,
  time: source.time,
  answersAt: source.answersAt ?? null,
  paths: source.paths.map(describePath(source, bucketOf(source))),
});

const MAX_KNOWN = 200;

const knownValue = ({ value, label }) => ({
  value: String(value),
  label: String(label ?? value),
});

const declaredOf = (bucket, field) => {
  const { values } = factOf(bucket, field);

  if (Array.isArray(values)) {
    return values;
  }

  return Array.isArray(field.labels) ? field.labels : null;
};

// A stored fact's values, read from the index its first line leads in the
// source's store, as the lists read them.
const readFromIndex = (source) => (bucket, fact) =>
  readStoredValues(
    bucket,
    fact,
    readTimeoutMs(),
    storeOf(source).collection(bucket.collection),
  );

const storedOf = async (readStored, bucket, field) => {
  const values = await readStored(bucket, factNameOf(field));

  return values?.map((value) => ({ value }));
};

const isStored = (bucket, field) =>
  Boolean(bucket) && factOf(bucket, field).values === STORED;

const listedOf = (readStored, bucket, field) =>
  isStored(bucket, field)
    ? storedOf(readStored, bucket, field)
    : Promise.resolve(declaredOf(bucket, field));

const knownOf = async (readStored, bucket, field) => {
  const values = await listedOf(readStored, bucket, field);

  return values && values.length <= MAX_KNOWN ? values : null;
};

// The values each closed path is known to hold, as declared or as read from
// the index (bounded, as the lists read them), for the editor to suggest.
// Open paths, and stored ones with too many values, have none.
// `readStored(bucket, fact)` reads a stored fact's values, or null for too
// many; by default from the source's own store.
export const knownValuesOf = async (
  source,
  readStored = readFromIndex(source),
) => {
  const bucket = bucketOf(source);
  const listed = await Promise.all(
    source.paths.map(async (entry) => [
      entry.path,
      await knownOf(readStored, bucket, entry),
    ]),
  );

  return new Map(
    listed
      .filter(([, values]) => values)
      .map(([name, values]) => [name, values.map(knownValue)]),
  );
};
