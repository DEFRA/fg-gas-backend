import { describeSource } from "../../common/explore/describe.js";
import { lex } from "./language/lex.js";
import { qualifiedNameOf } from "./sources.js";

const isWord = (token, word) => token?.k === "word" && token.v === word;

const isKind = (token, kind) => token?.k === kind;

const isHead = ([db, dot, namespace]) =>
  isWord(db, "db") && isKind(dot, ".") && isKind(namespace, "word");

// The namespace a query's text names, as `db.<namespace>.` starts it, or
// null.
const namespaceOf = (text) => {
  const tokens = lex(text).filter(({ k }) => k !== "comment");

  return isHead(tokens) ? tokens[2].v : null;
};

// The namespace of GAS's own sources.
const GAS_NAMESPACE = "gas";

// The upstreams, by id, whose sources a query's text needs: none for GAS's
// own, the one whose namespace it names, or every one when it names no
// namespace known, so the refusal lists every source.
export const upstreamsReadBy = (text, ids) => {
  const namespace = namespaceOf(text);

  if (namespace === GAS_NAMESPACE) {
    return [];
  }

  return ids.includes(namespace) ? [namespace] : ids;
};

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

// A source of an upstream's, named in the upstream's namespace and owned by
// it, whatever service its answer says; `local` is the name the upstream
// knows it by, which it is asked for.
const upstreamEntry = (upstream) => (source) => ({
  ...source,
  name: `${upstream.id}.${source.name}`,
  local: source.name,
  service: upstream.service,
});

const upstreamEntries = ({ upstream, sources }) =>
  (sources ?? []).map(upstreamEntry(upstream));

// An upstream that didn't answer: the sources it last named, each refused
// with its failure.
const unavailableOf = ({ upstream, failure, known = [] }) =>
  failure ? known.map(({ name }) => [`${upstream.id}.${name}`, failure]) : [];

// The names an upstream's answer gives a query, refused or not.
const namesOf = ({ upstream, sources, known = [] }) =>
  (sources ?? known).map(({ name }) => `${upstream.id}.${name}`);

const failureOf = ({ upstream, failure }) =>
  failure ? [[upstream.service, failure]] : [];

// Every source a query may name, by its qualified name, with the paths it
// suggests: GAS's own, then each upstream's as it describes them, and the
// answer paths of each source with answers. `answers` are the grants'
// question paths, relative to the answers. `upstreams` holds each upstream's
// answer, in order: `{ upstream, sources }`, or `{ upstream, failure, known }`
// with why it gave none and the sources it last named. `names` holds every
// name a query may say, refused or not, in order; `failures` why each
// upstream that didn't answer gave none, by its service, for a read of its
// boxes.
export const buildVocabulary = ({ own, answers, upstreams = [] }) => {
  const sources = [
    ...own.map(ownEntry),
    ...upstreams.flatMap(upstreamEntries),
  ].map((source) => entryOf(source, answers));

  return {
    sources: new Map(sources.map((source) => [source.name, source])),
    unavailable: new Map(upstreams.flatMap(unavailableOf)),
    names: [
      ...own.map((source) => qualifiedNameOf(source)),
      ...upstreams.flatMap(namesOf),
    ],
    failures: new Map(upstreams.flatMap(failureOf)),
  };
};

const valuesOf = (values, { path, values: described }) => {
  const known = values.get(path) ?? described;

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
// `values` holds GAS's own sources' known values, by qualified name and
// path; an upstream's come with its paths.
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
