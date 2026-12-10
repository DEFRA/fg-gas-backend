import { findBucket } from "../../common/buckets/registry.js";
import {
  findExploreSource,
  listExploreSources,
} from "../../common/explore-sources/registry.js";
import { localStore } from "../../common/explore/store.js";

// The service GAS's own sources are read in; any other owns an owner's.
export const GAS = "GAS";

const withBucket = (box) => ({
  ...box,
  id: box.bucket,
  bucket: findBucket(box.bucket),
});

// A record attached from another source is read from that source's
// collection.
const attachedFrom = ({ source: name, ...attach }) =>
  name ? { ...attach, collection: findExploreSource(name).collection } : attach;

// A source with its buckets read from the bucket registry and its attached
// records from the sources they come from, as every module has registered
// them by the time a query arrives, read in GAS's own database.
const resolved = (source) => ({
  ...source,
  store: localStore,
  ...(source.bucket && { bucket: findBucket(source.bucket) }),
  ...(source.boxes && { boxes: source.boxes.map(withBucket) }),
  ...(source.attach && { attach: source.attach.map(attachedFrom) }),
});

// A source's name as a query says it, in its namespace: `gas.applications`.
// Its own `name` is the one its module registered it by.
export const qualifiedNameOf = (source) => `${source.namespace}.${source.name}`;

// GAS's own sources in the order the vocabulary lists them, one not named
// here after them.
const ORDER = [
  "gas.applications",
  "gas.grants",
  "gas.events",
  "gas.agreements",
  "gas.payments",
];

const placeOf = (source) => {
  const place = ORDER.indexOf(qualifiedNameOf(source));

  return place === -1 ? ORDER.length : place;
};

const inOrder = (a, b) => placeOf(a) - placeOf(b);

export const ownSources = () =>
  listExploreSources().toSorted(inOrder).map(resolved);

export const findOwnSource = (name) => {
  const source = findExploreSource(name);

  return source ? resolved(source) : null;
};
