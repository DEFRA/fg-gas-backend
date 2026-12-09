import { describeSource } from "../../common/explore/describe.js";
import { qualifiedNameOf } from "./sources.js";

// Whether a source's rows say where each was read, by the service and box
// its boxes add, as events' do.
export const addsBox = (source) => source.paths?.get("box")?.index === "box";

// The most paths a source suggests, its own first.
const MAX_PATHS = 2000;

const answerPath =
  (answersAt) =>
  ({ path, type }) => ({
    path: `${answersAt}.${path}`,
    type,
    index: null,
    closed: false,
    within: null,
  });

const entryOf = (described, answers) => {
  const paths = new Map(described.paths.map((entry) => [entry.path, entry]));

  if (described.answersAt) {
    answers
      .map(answerPath(described.answersAt))
      .filter(({ path }) => !paths.has(path))
      .slice(0, Math.max(0, MAX_PATHS - paths.size))
      .forEach((entry) => paths.set(entry.path, entry));
  }

  return { ...described, paths };
};

// A source GAS reads itself, named in its namespace; `local` is the name it
// was registered by.
const ownEntry = (source) => ({
  ...describeSource(source),
  name: qualifiedNameOf(source),
  local: source.name,
});

// A source of an owner's, named in the owner's namespace and owned by
// it; `local` is the name GAS defines it by.
const ownerEntry = (owner) => (source) => ({
  ...source,
  name: `${owner.id}.${source.name}`,
  local: source.name,
  service: owner.service,
});

const ownerEntries = ({ owner, sources }) => sources.map(ownerEntry(owner));

// Every source a query may name, by its qualified name, with the paths it
// suggests: GAS's own, then each owner's as GAS defines them, and the
// answer paths of each source with answers. `answers` are the grants'
// question paths, relative to the answers. `owners` holds each owner's
// sources, in order: `{ owner, sources }`. `names` holds every name a
// query may say, in order.
export const buildVocabulary = ({ own, answers, owners = [] }) => {
  const sources = [...own.map(ownEntry), ...owners.flatMap(ownerEntries)].map(
    (source) => entryOf(source, answers),
  );

  return {
    sources: new Map(sources.map((source) => [source.name, source])),
    names: sources.map((source) => source.name),
  };
};

const valuesOf = (values, { path }) => {
  const known = values.get(path);

  return known ? { values: known } : {};
};

const publicPath = (values) => (entry) => ({
  path: entry.path,
  ...(entry.type && { type: entry.type }),
  indexed: entry.index !== null,
  ...valuesOf(values, entry),
});

// The vocabulary as the editor reads it, its sources by their qualified
// names in the order a query lists them.
// `values` holds every source's known values, by qualified name and path.
export const publicVocabulary = (vocabulary, values) => ({
  sources: [...vocabulary.sources.values()].map(
    ({ name, label, time, paths }) => ({
      name,
      label,
      time,
      paths: [...paths.values()].map(publicPath(values.get(name) ?? new Map())),
    }),
  ),
});
