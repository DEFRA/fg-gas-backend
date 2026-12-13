import Joi from "joi";
import { STORED } from "../../common/buckets/bucket.js";
import { TYPES } from "../../common/explore/query-schema.js";
import { parsePath } from "../../common/explore/paths.js";

// How GAS defines an owner's sources, as data (owners/), and each source
// as GAS's engine reads it: GAS plans, evaluates and shapes an owner's
// sources itself, from this data alone, and sends the owner only reads
// (docs/explore-query-contract.md). The schema is checked by a unit test over
// every definition, never at start-up.

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
const BOX = /^[a-z][a-z0-9-]*$/;
const WORD = /^[a-z][a-z0-9-]*$/;
const MAX_PATHS = 2000;

const INVALID = "any.invalid";

const storedPath = Joi.string()
  .max(1000)
  .custom((text, helpers) =>
    parsePath(text) === null ? helpers.error(INVALID) : text,
  );

const labelled = Joi.object({
  value: Joi.alternatives(Joi.string(), Joi.number()).required(),
  label: Joi.string().required(),
});

// The most closed values a box path may list.
const MAX_LABELS = 200;

const INDEXES = ["id", "time", "fact", "ref", "refs", "box"];

const path = Joi.object({
  path: storedPath.required(),
  type: Joi.string().valid(...TYPES),
  index: Joi.string()
    .valid(...INDEXES)
    .allow(null)
    .required(),
  name: Joi.when("index", {
    is: Joi.valid("fact", "ref"),
    then: Joi.string().required(),
    otherwise: Joi.forbidden(),
  }),
  stable: Joi.when("index", {
    is: "ref",
    then: Joi.boolean().valid(true),
    otherwise: Joi.forbidden(),
  }),
  labels: Joi.when("index", {
    is: "box",
    then: Joi.array().items(labelled).max(MAX_LABELS),
    otherwise: Joi.forbidden(),
  }),
});

const fact = Joi.object({
  values: Joi.alternatives(
    Joi.array().items(labelled.keys({ value: Joi.string().required() })),
    Joi.string().valid(STORED),
  )
    .allow(null)
    .required(),
  within: Joi.string().allow(null).required(),
});

// What GAS's engine takes of a box's facts and lines as given, as a bucket
// definition would have them (common/buckets/bucket.js, whose checks an
// owner's boxes never pass through): each named, closed where it leads,
// within a declared fact with a line of the two, a stored one leading a line.
const isDeclared = (facts) => (name) => Object.hasOwn(facts, name);

const hasLine = (indexes, wanted) =>
  indexes.some((line) => line.join("\n") === wanted.join("\n"));

const BOX_RULES = [
  ({ facts, indexes }) =>
    !indexes.flat().every(isDeclared(facts)) &&
    "has an index line that names an undeclared fact",
  ({ facts, lead }) =>
    !lead.every(isDeclared(facts)) && "leads with an undeclared fact",
  ({ facts, lead }) =>
    lead.some((name) => !Array.isArray(facts[name]?.values)) &&
    "leads with a fact without closed values",
  ({ facts }) =>
    Object.entries(facts).some(
      ([name, { within }]) =>
        within !== null && (within === name || !isDeclared(facts)(within)),
    ) && "has a fact within itself or within an undeclared fact",
  ({ facts, indexes }) =>
    Object.entries(facts).some(
      ([name, { within }]) =>
        within !== null && !hasLine(indexes, [within, name]),
    ) && "has a fact within another with no index line of the two",
  ({ facts, indexes }) =>
    Object.entries(facts).some(
      ([name, { values }]) =>
        values === STORED && !indexes.some((line) => line[0] === name),
    ) && "has a stored fact that leads no index line",
];

const checkBox = (value, helpers) => {
  const problem = BOX_RULES.map((rule) => rule(value)).find(Boolean);

  return problem ? helpers.message({ custom: `box ${problem}` }) : value;
};

const boxSchema = Joi.object({
  box: Joi.string().pattern(BOX).required(),
  collection: Joi.string().min(1).required(),
  time: Joi.object({
    field: storedPath.required(),
    type: Joi.string().valid("date", "isoString").required(),
  }).required(),
  lead: Joi.array().items(Joi.string()).required(),
  facts: Joi.object().pattern(Joi.string(), fact).required(),
  refs: Joi.array().items(Joi.string().pattern(WORD)).required(),
  links: Joi.array().items(Joi.string().pattern(WORD)).required(),
  indexes: Joi.array().items(Joi.array().items(Joi.string()).min(1)).required(),
}).custom(checkBox);

const openValue = Joi.alternatives(
  Joi.object({ path: storedPath.required(), text: Joi.boolean().valid(true) }),
  Joi.object({ box: Joi.string().valid("service", "box").required() }),
);

const open = Joi.object({
  kind: Joi.string()
    .pattern(/^[a-z][a-zA-Z]*$/)
    .required(),
  fields: Joi.object()
    .pattern(Joi.string().pattern(NAME), openValue)
    .required(),
}).allow(null);

const attach = Joi.object({
  as: Joi.string().pattern(NAME).required(),
  noun: Joi.string().required(),
  collection: Joi.string().min(1).required(),
  on: Joi.array()
    .items(Joi.array().ordered(storedPath.required(), storedPath.required()))
    .min(1)
    .required(),
});

const source = Joi.object({
  name: Joi.string().pattern(NAME).required(),
  label: Joi.string().required(),
  size: Joi.string().valid("big", "small").required(),
  noun: Joi.object({
    one: Joi.string().required(),
    many: Joi.string().required(),
  }).required(),
  star: Joi.array().items(storedPath).required(),
  time: storedPath.allow(null).required(),
  answersAt: storedPath.allow(null).required(),
  paths: Joi.array().items(path).max(MAX_PATHS).required(),
  boxes: Joi.when("size", {
    is: "small",
    then: Joi.array().items(boxSchema).length(1),
    otherwise: Joi.array().items(boxSchema).min(1).unique("box"),
  }).required(),
  attach: Joi.array().items(attach),
  open: open.required(),
  added: Joi.object().pattern(storedPath, Joi.string().valid("service", "box")),
});

// One owner's sources, as GAS defines them: no two named alike.
export const ownerSourcesSchema = Joi.array()
  .items(source)
  .unique("name")
  .label("ExploreOwnerSources");

// ── As GAS's engine reads them ──

const INDEX_OF = {
  id: () => ({ id: true }),
  time: () => ({ time: true }),
  fact: ({ name }) => ({ fact: name }),
  ref: ({ name, stable }) => ({ ref: name, ...(stable && { stable: true }) }),
  refs: () => ({ refs: true }),
  box: ({ path: named }) => ({ box: named }),
};

const pathOf = (entry) => ({
  path: entry.path,
  ...(entry.type && { type: entry.type }),
  ...(entry.index && { index: INDEX_OF[entry.index](entry) }),
  ...(entry.labels && { labels: entry.labels }),
});

const factOf = ({ values, within }) => ({ values, within, nullAs: null });

const bucketOf = (owner, declared) => ({
  id: `${owner.id}.${declared.box}`,
  service: owner.service,
  collection: declared.collection,
  time: declared.time,
  lead: declared.lead,
  facts: Object.fromEntries(
    Object.entries(declared.facts).map(([name, value]) => [
      name,
      factOf(value),
    ]),
  ),
  refs: Object.fromEntries(declared.refs.map((kind) => [kind, kind])),
  links: declared.links,
  indexes: declared.indexes,
});

const boxOf = (owner) => (declared) => ({
  id: `${owner.id}.${declared.box}`,
  service: owner.service,
  box: declared.box,
  bucket: bucketOf(owner, declared),
});

// A value at a path, through embedded documents only.
const isDocument = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const valueAt = (doc, at) =>
  at
    .split(".")
    .reduce(
      (value, name) => (isDocument(value) ? value[name] : undefined),
      doc,
    );

const FROM_BOX = { service: (box) => box.service, box: (box) => box.box };

const openValueOf = (value, doc, box) => {
  if (value.box) {
    return FROM_BOX[value.box](box);
  }

  const found = valueAt(doc, value.path);

  return value.text && found !== undefined ? String(found) : found;
};

const opensNothing = () => null;

// What a row opens, as the template says: `{ kind, ...fields }`, a field
// whose value is missing left out.
export const openOf = (template) => {
  if (template === null) {
    return opensNothing;
  }

  const fields = Object.entries(template.fields);

  return (doc, box) => ({
    kind: template.kind,
    ...Object.fromEntries(
      fields
        .map(([name, value]) => [name, openValueOf(value, doc, box)])
        .filter(([, value]) => value !== undefined),
    ),
  });
};

const openPathsOf = (template) =>
  template === null
    ? []
    : Object.values(template.fields)
        .filter((value) => value.path)
        .map((value) => value.path);

// What each record is given from its box: its service, or its box's name.
const addedOf = (added) =>
  Object.fromEntries(
    Object.entries(added).map(([at, from]) => [
      at,
      (_, box) => [FROM_BOX[from](box)],
    ]),
  );

// One owner's source as GAS's engine reads it, its boxes named in the
// owner's namespace and owned by its service. `reader` is added per run.
export const engineSourceOf = (owner, declared) => {
  const boxes = declared.boxes.map(boxOf(owner));
  const engine = {
    namespace: owner.id,
    name: declared.name,
    label: declared.label,
    service: owner.service,
    size: declared.size,
    noun: declared.noun,
    star: declared.star,
    time: declared.time,
    answersAt: declared.answersAt,
    paths: declared.paths.map(pathOf),
    open: openOf(declared.open),
    openPaths: openPathsOf(declared.open),
    ...(declared.added && { added: addedOf(declared.added) }),
    ...(declared.attach && { attach: declared.attach }),
  };

  return declared.size === "small"
    ? { ...engine, bucket: boxes[0].bucket }
    : { ...engine, boxes };
};
