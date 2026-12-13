import { SECONDARY } from "../buckets/engine.js";
import { compileWhere } from "./evaluate.js";
import { promotedOf } from "./evaluate-read.js";
import {
  projectionOf,
  readPathsOf,
  readersFor,
  sizedProjectionOf,
  usedReaders,
} from "./fields.js";
import { FULL_READ } from "./plan.js";
import { compareRows } from "./merge.js";
import { eachStep, timeLeftOf } from "./meter.js";
import { testsOf } from "./query-schema.js";
import { isReadCut, storeOf } from "./store.js";
import { refuseQuery } from "./refusal.js";
import { grouper, rowMaker, unwinder } from "./rows.js";
import {
  FULL_CAP,
  UNPROMOTED,
  chargeTo,
  checkGroups,
  costOf,
  eachUnwound,
  emptyBox,
  isUnwinding,
  readFailed,
  shapeCost,
  shaped,
  unwoundRows,
} from "./run-box.js";

// ── Small sources, read in full ──

const attachedRoots = (source) => (source.attach ?? []).map(({ as }) => as);

const isAttached = (roots) => (path) =>
  roots.some((root) => path === root || path.startsWith(`${root}.`));

const localPaths = (source, paths) => {
  const roots = attachedRoots(source);
  const needed = (source.attach ?? []).filter(({ as }) =>
    paths.some(isAttached([as])),
  );

  return [
    ...paths.filter((path) => !isAttached(roots)(path)),
    ...needed.flatMap(({ on }) => on.map(([local]) => local)),
  ];
};

// A path naming the attached record itself reads the whole of it.
const attachProjection = ({ as, on }, paths) =>
  paths.includes(as)
    ? undefined
    : projectionOf([
        ...on.map(([, foreign]) => foreign),
        ...paths
          .filter(isAttached([as]))
          .map((path) => path.slice(as.length + 1))
          .filter(Boolean),
      ]);

export const valueAt = (doc, path) =>
  path.split(".").reduce((value, name) => value?.[name], doc);

// Records are joined on their values as numbers, whatever their BSON type.
export const joinKey = (doc, keys) =>
  JSON.stringify(keys.map((key) => promotedOf(valueAt(doc, key) ?? null)));

const isKey = (value) =>
  value === null || typeof value === "string" || typeof value === "number";

const keyValueAt = (doc, path) => promotedOf(valueAt(doc, path) ?? null);

// The most keys one read of attached records names, so no read's filter grows
// with the records it joins (docs/explore-owners.md, read 10).
export const KEYS_PER_READ = 1000;

const chunked = (keys) =>
  Array.from({ length: Math.ceil(keys.length / KEYS_PER_READ) }, (_, n) =>
    keys.slice(n * KEYS_PER_READ, (n + 1) * KEYS_PER_READ),
  );

// Joined on one path holding text or numbers, only the records the local
// ones name are read, a chunk of keys a read; otherwise every one, in one.
const attachedFilters = (attach, docs) => {
  if (docs === null || attach.on.length !== 1) {
    return [{}];
  }

  const [[local, foreign]] = attach.on;
  const keys = [...new Set(docs.map((doc) => keyValueAt(doc, local)))];

  if (!keys.every(isKey)) {
    return [{}];
  }

  return chunked(keys).map((chunk) => ({ [foreign]: { $in: chunk } }));
};

const tooManyAttached = (attach) =>
  refuseQuery("TOO_BIG", { why: null, path: null, noun: attach.noun });

// A read cut short is as many as are too many: it never reads the rest.
const attachedFailed = (attach) => (error) => {
  throw isReadCut(error) ? tooManyAttached(attach) : readFailed(error);
};

const readAttachedOf = (collection, attach, paths, meter) => (filter) =>
  collection
    .find(filter, {
      projection: attachProjection(attach, paths),
      maxTimeMS: Math.max(1, timeLeftOf(meter)),
      readPreference: SECONDARY,
      limit: FULL_CAP + 1,
      ...UNPROMOTED,
    })
    .toArray()
    .catch(attachedFailed(attach));

// Each attached record read is charged as a record, and too many are refused
// in the attached records' own name.
const readAttached = async (source, attach, { paths, meter, only }) => {
  const read = readAttachedOf(
    storeOf(source).collection(attach.collection),
    attach,
    paths,
    meter,
  );
  const docs = [];

  for (const filter of attachedFilters(attach, only)) {
    docs.push(...(await read(filter)));

    if (docs.length > FULL_CAP) {
      throw tooManyAttached(attach);
    }
  }

  await eachStep(docs, meter, 1, () => {});

  const foreignKeys = attach.on.map(([, foreign]) => foreign);

  return new Map(docs.map((doc) => [joinKey(doc, foreignKeys), doc]));
};

// `only`: the local records are already filtered, so only those they name
// are read.
const withAttached = async (source, docs, paths, meter, only = null) => {
  const needed = (source.attach ?? []).filter(({ as }) =>
    paths.some(isAttached([as])),
  );
  const maps = await Promise.all(
    needed.map((attach) =>
      readAttached(source, attach, { paths, meter, only: only && docs }),
    ),
  );

  return docs.map((doc) =>
    needed.reduce(
      (joined, attach, n) => ({
        ...joined,
        [attach.as]:
          maps[n].get(
            joinKey(
              doc,
              attach.on.map(([local]) => local),
            ),
          ) ?? null,
      }),
      doc,
    ),
  );
};

// A read cut short never read it all: too big to read whole.
const localFailed = (error) => {
  throw isReadCut(error) ? refuseQuery("TOO_BIG") : readFailed(error);
};

// The time a read has now, of what is left of the run: each read is given
// what the one before it left, and one with none left is never sent.
const readTimeOf = (meter) => {
  const left = timeLeftOf(meter);

  if (left < 1) {
    throw refuseQuery("TOO_SLOW");
  }

  return left;
};

const readLocal = async (source, box, paths, meter, sized) => {
  const collection = storeOf(source).collection(box.collection);
  const size = await collection
    .estimatedDocumentCount({
      maxTimeMS: readTimeOf(meter),
      readPreference: SECONDARY,
    })
    .catch(readFailed);

  if (size > FULL_CAP) {
    throw refuseQuery("TOO_BIG");
  }

  const docs = await collection
    .find(
      {},
      {
        projection: sizedProjectionOf(localPaths(source, paths), sized),
        maxTimeMS: readTimeOf(meter),
        readPreference: SECONDARY,
        allowDiskUse: false,
        limit: FULL_CAP + 1,
        ...UNPROMOTED,
      },
    )
    .toArray()
    .catch(localFailed);

  // It may have grown since it was sized.
  if (docs.length > FULL_CAP) {
    throw refuseQuery("TOO_BIG");
  }

  return docs;
};

const heldIn = ({ bucket, collection, time }) =>
  bucket
    ? { collection: bucket.collection, time: bucket.time.field }
    : { collection, time };

// Its bucket's id where it has one, as an owner's source's box is named.
export const fullBox = (source) => {
  const { collection, time } = heldIn(source);

  return {
    id: source.bucket?.id ?? `${source.service.toLowerCase()}.${source.name}`,
    service: source.service,
    bucket: source.bucket ?? null,
    collection,
    timeNames: time.split("."),
  };
};

const sortedRows = (rows, query) =>
  [...rows].sort(compareRows(query.orderBy)).slice(0, query.limit);

const matching = async (docs, test, box, meter, cost) => {
  const kept = [];

  await eachStep(docs, meter, cost, (doc) => {
    if (test(doc, box)) {
      kept.push(doc);
    }
  });

  return kept;
};

const testsAttached = (source, query) =>
  testsOf(query.where).some(({ path }) =>
    isAttached(attachedRoots(source))(path),
  );

// Records joined to what they attach: before filtering when a test reads
// what is attached, else after, and only for what a count doesn't need.
const readFull = async (source, box, query, meter, readers) => {
  const paths = [
    ...readPathsOf(usedReaders(query, readers)),
    ...source.openPaths,
    box.timeNames.join("."),
  ];
  const test = compileWhere(query.where, readers.readerOf, chargeTo(meter));
  const local = await readLocal(
    source,
    box,
    paths,
    meter,
    Boolean(query.documents),
  );
  const filter = (found) =>
    matching(found, test, box, meter, costOf(query.where));

  if (testsAttached(source, query)) {
    return filter(await withAttached(source, local, paths, meter));
  }

  const docs = await filter(local);

  return query.mode === "count"
    ? docs
    : withAttached(source, docs, paths, meter, true);
};

export const runFull = async (source, query, meter, charge) => {
  const box = fullBox(source);
  const readers = readersFor(source, { charge });
  const docs = await readFull(source, box, query, meter, readers);

  if (query.mode === "count") {
    return {
      read: FULL_READ,
      groups: null,
      boxes: [{ ...emptyBox(box), count: { n: docs.length, capped: false } }],
    };
  }

  const unwound = unwinder({ query, readerOf: readers.readerOf });

  if (query.groupBy) {
    const groups = grouper({ query, readerOf: readers.readerOf });

    await eachStep(
      docs,
      meter,
      shapeCost(query),
      eachUnwound(unwound, query, meter, (one) => {
        groups.add(one, box);
        checkGroups(groups);
      }),
    );

    return {
      read: FULL_READ,
      boxes: [{ ...emptyBox(box), count: { n: docs.length, capped: false } }],
      groups: groups.groups(),
    };
  }

  const make = rowMaker({
    query,
    readerOf: readers.readerOf,
    open: source.open,
    timeNames: box.timeNames,
  });

  if (isUnwinding(query)) {
    const found = unwoundRows(query, make, false);

    await eachStep(
      docs,
      meter,
      1,
      eachUnwound(unwound, query, meter, (one, at) => found.take(one, box, at)),
    );

    return {
      read: FULL_READ,
      groups: null,
      boxes: [{ id: box.id, to: null, end: true, ...found.answer() }],
    };
  }

  return {
    read: FULL_READ,
    groups: null,
    boxes: [
      {
        id: box.id,
        rows: sortedRows(
          await shaped(docs, make, box, meter, shapeCost(query)),
          query,
        ),
        to: null,
        end: true,
        count: { n: docs.length, capped: false },
      },
    ],
  };
};
