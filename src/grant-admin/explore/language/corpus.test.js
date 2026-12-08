import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exploreVocabulary } from "../../../../test/helpers/explore-vocabulary.js";
import { PATTERN_MESSAGES } from "../../../common/explore/pattern.js";
import { keepsRules } from "../../../common/explore/query-rules.js";
import {
  isWithinLimits,
  querySchema,
} from "../../../common/explore/query-schema.js";
import { CHECK_MESSAGES } from "../check.js";
import { lex } from "./lex.js";
import { OUTLINE_MESSAGES, outlineProblem } from "./outline.js";
import { MAX_LENGTH, MESSAGES as PARSE_MESSAGES } from "./parse.js";
import { readQuery } from "./query.js";
import { READ_MESSAGES } from "./read.js";

// The corpus GPA checks its copy of the editor against: each query with how
// GAS cuts it and GAS's outcome. Regenerate it with
// UPDATE_EXPLORE_CORPUS=1 npx vitest run src/grant-admin/explore/language/corpus.test.js
const CORPUS = new URL("./corpus.json", import.meta.url);

const many = (n, item) =>
  Array.from({ length: n }, (_, i) => item(i)).join(", ");

// Shape problems GAS names and the editor, on purpose, doesn't: it says
// nothing about an empty query (there is nothing to warn about while typing).
const EDITOR_DIFFERS = new Map([
  ["", "the editor is quiet on empty text"],
  ["// only a comment", "the editor is quiet on empty text"],
]);

const N = "'phases.answers.applicant.business.name'";
const A = "'phases.answers.parcels.areaHa'";
const HEX = "6741a0c2e4b0f1a2b3c4d5e6";
const ID = `ObjectId('${HEX}')`;
const S = "'phases.questions.$schema'";

const TOKEN_FORMS = [
  "db.gas.applications.find()",
  "db.gas.applications.find();",
  `db.gas.applications.find({ ${N}: 'Hilltop' })`,
  `db.gas.applications.find({ "phases.answers.applicant.business.name": "Hilltop" })`,
  `db.gas.applications.find({ ${N}: 'it\\'s' })`,
  `db.gas.applications.find({ ${N}: "say \\"hi\\"" })`,
  `db.gas.applications.find({ ${N}: 'a\\\\b' })`,
  "db.gas.applications.find({ 'code': 'x', \"currentStatus\": 'y' })",
  `db.gas.applications.find({ ${N}: /hill/i })`,
  `db.gas.applications.find({ ${N}: /^hill\\b.*farm$/imsu })`,
  `db.gas.applications.find({ code: 'a', ${N}: /x/m })`,
  `db.gas.applications.find({ ${N}: { $in: [/a/] } })`,
  "db.gas.applications.distinct(/x/)",
  `db.gas.applications.find({ ${A}: { $gt: -4.5, $lte: 10 } })`,
  `db.gas.applications.find({ ${A}: { $gte: 0.25 } })`,
  "// a note\ndb.gas.applications.find()",
  "db.gas.applications.find() // all of them",
  "db.gas.applications // where\n  .find({ code: 'a' }) // which\n  .limit(5)",
  "db.gas.applications.find({ code: 'a', }, { clientRef: 1, },)",
  "db.gas.applications.find({ code: { $in: ['a', 'b',] } })",
  "db.gas.applications.find({ code: { $exists: true }, 'identifiers.sbi': null })",
  "db.gas.applications.find({ code: { $exists: 1 }, 'identifiers.sbi': { $exists: 0 } })",
  "db.gas.applications.find({ 'phases.answers.agentDeclaration': true, currentStatus: { $in: [false, null] } })",
  "db.gas.applications.find({ createdAt: { $gte: ISODate('2026-10-01'), $lt: Date('2026-11-01T00:00:00Z') } })",
  "db.gas.applications.find({ createdAt: { $gte: '2026-10-01' } })",
  "db.gas.applications.find({ $and: [{ code: 'a' }], $or: [{ 'identifiers.sbi': '1' }, { refs: 'sbi:2' }], $nor: [{ currentStatus: 'x' }] })",
  `db.gas.applications.find({ ${N}: { $not: /hill/ }, ${A}: { $not: { $gt: 4 } } })`,
  "db.gas.applications.find({ code: { $ne: 'a', $nin: ['b'] } })",
  `db.gas.applications.find({ ${N}: { $regex: /hill/ } })`,
  `db.gas.applications.find({}, { _id: 0, clientRef: 1, 'identifiers.sbi': true, name: '$phases.answers.applicant.business.name', parcels: { $size: '$phases.answers.parcels.parcelId' }, total: { $sum: '$phases.answers.parcels.areaHa' }, first: { $min: '$createdAt' }, last: { $max: '$createdAt' } })`,
  "db.gas.applications.find({}, { 'phases.0.code': 1, 'phases.answers.x-y': 1 })",
  "db.gas.applications.find().sort({ createdAt: -1 }).limit(10)",
  "db.gas.applications.find().limit(10).sort({ createdAt: -1 })",
  "db.gas.applications.countDocuments()",
  "db.gas.applications.distinct('code')",
  "db.gas.applications.distinct('phases.answers.applicant.business.name')",
  "db.gas.agreements.aggregate([{ $match: { state: 'x' } }, { $project: { agreementNumber: 1 } }, { $sort: { agreementNumber: 1 } }, { $limit: 3 }])",
  "db.gas.agreements.aggregate([{ $group: { _id: '$state', n: { $count: {} }, low: { $min: '$totalAmountPence' } } }, { $sort: { _id: 1 } }])",
  "db.gas.applications.countDocuments({ clientRef: { $in: ['a', 'b'] } })",
  "db.gas.applications.countDocuments({ $or: [{ clientRef: 'a' }, { 'identifiers.sbi': 'b' }] })",
  `db.gas.applications.find({ ${N}: /\\ud83d\\ude00/u })`,
  `db.gas.applications.find({ ${N}: { $regex: 'hill', $options: 'i' } })`,
  `db.gas.applications.find({ ${N}: '$hill' })`,
  `db.gas.applications.find({ ${N}: // a note\n/hill/ })`,
  `db.gas.applications.find({ _id: ${ID} })`,
  `db.gas.applications.find({ _id: ObjectId("${HEX.toUpperCase()}") })`,
  `db.gas.applications.find({ _id: { $in: [${ID}, ObjectId('${HEX.replace("e6", "e7")}')] } }, { clientRef: 1, _id: 1 }).sort({ _id: -1 })`,
  `db.gas.applications.find({ _id: { $eq: ${ID} }, refs: { $ne: ${ID} } })`,
  `db.gas.applications.find({ _id: { $gt: ${ID}, $lte: ${ID} } })`,
  `db.gas.applications.find({ _id: { $nin: [${ID}, null] } }, { _id: 0, clientRef: 1 })`,
  `db.gas.events.distinct('_id', { _id: ${ID} })`,
  `db.gas.events.aggregate([{ $match: { _id: ${ID} } }, { $group: { _id: '$_id', n: { $sum: 1 } } }])`,
  `db.gas.applications.find({}, { id: '$_id' })`,
  `db.gas.agreements.find({ ${S}: 'x' }).sort({ ${S}: 1 })`,
  `db.gas.agreements.distinct(${S})`,
];

// Spec section 13's checks, on this corpus's vocabulary.
const SPEC_CHECKS = [
  `db.gas.applications.find({ ${N}: /hilltop/i }, { clientRef: 1 })`,
  "db.gas.applications.find({ refs: 'sbi:200000001' }, { clientRef: 1 })",
  "db.cw.cases.aggregate([{ $match: { workflowCode: 'frps-private-beta' } }, { $group: { _id: '$currentStatus', cases: { $sum: 1 } } }])",
  "db.gas.events.aggregate([{ $match: { status: 'DEAD_LETTER' } }, { $group: { _id: '$eventType', events: { $sum: 1 }, latest: { $max: '$publicationDate' } } }, { $sort: { events: -1 } }])",
  "db.gas.applications.aggregate([{ $match: { code: 'woodland' } }, { $unwind: '$phases' }, { $group: { _id: '$phases.code', phases: { $sum: 1 } } }])",
  "db.cw.cases.aggregate([{ $match: { workflowCode: 'woodland' } }, { $unwind: { path: '$payload.answers.parcels', preserveNullAndEmptyArrays: true } }, { $project: { caseRef: 1, parcel: '$payload.answers.parcels.parcelId' } }, { $sort: { parcel: 1 } }, { $limit: 20 }])",
  "db.gas.applications.aggregate([{ $unwind: '$phases' }, { $unwind: '$phases.answers.parcels' }, { $group: { _id: '$phases.answers.parcels.parcelId', n: { $sum: 1 } } }])",
  "db.cw.cases.distinct('currentStatus', { workflowCode: 'woodland' })",
  "db.gas.payments.countDocuments({ sbi: '200000455' })",
  "db.gas.applications.find({}, { clientRef: 1, colour: 1 })",
  `db.gas.applications.find({ ${N}: 'hill })`,
  `db.gas.applications.find({ ${A}: { $where: 1 } })`,
];

const SHAPE_REFUSALS = [
  "db.gas.applications.find({ # })",
  `db.gas.applications.find({ ${N}: 'hill })`,
  `db.gas.applications.find({ ${N}: "hill })`,
  `db.gas.applications.find({ ${N}: /hill })`,
  "db.gas.applications.find({ a: 1 }))",
  "db.gas.applications.find({ a: [1 })",
  "db.gas.applications.find({ a: 1 ",
  "applications.find()",
  "'db'.applications.find()",
  "db applications.find()",
  "db",
  "db.",
  "db.users.find()",
  "db.applications.find()",
  "db.gas.cases.find()",
  "db.gas.find()",
  "db.gas applications.find()",
  "db.gas",
  "db.cw.cases.findOne({})",
  "db.cw.cases.constructor()",
  "db.cw.cases.find({}).skip(5)",
  "db.cw.cases",
  `db.gas.applications.find({ ${A}: { $where: 1 } })`,
  "db.gas.events.aggregate([{ $lookup: {} }])",
  "",
  "// only a comment",
];

const LITERAL_REFUSALS = [
  `db.gas.applications.find({ ${N}: '${"x".repeat(MAX_LENGTH)}' })`,
  `db.gas.applications.find({ code: { $in: [${"1,".repeat(600)}] } })`,
  `db.gas.applications.find(${"[".repeat(9)}${"]".repeat(9)})`,
  "db.gas.applications.find({ code: 'a', code: 'b' })",
  "db.gas.applications.find({ code: 'a' currentStatus: 'b' })",
  "db.gas.applications.find({ code 'a' })",
  "db.gas.applications.find({ 1: 'a' })",
  "db.gas.applications.find({ code: x })",
  "db.gas.applications.find({ identifiers.sbi: '1' })",
  "db.gas.applications.find({ createdAt: ISODate(1) })",
  "db.gas.applications.find({ createdAt: ISODate('2026-10-01' 1) })",
  "db.gas.applications.find({ createdAt: Date })",
  "db.gas.applications.find().sort({}).sort({})",
  "db.gas.applications.find() x",
  "db.gas.applications.find();;",
  `db.gas.applications.find({ ${A}: 9007199254740993 })`,
  `db.gas.applications.find(${"[".repeat(8)}1${"]".repeat(8)})`,
  "db.gas.applications.find().",
  "db.gas.applications.find()..sort({ createdAt: -1 })",
  `db.gas.applications.find({ _id: ObjectId('${HEX.slice(1)}') })`,
  `db.gas.applications.find({ _id: ObjectId('${HEX.slice(1)}z') })`,
  "db.gas.applications.find({ _id: ObjectId(6741) })",
  `db.gas.applications.find({ _id: ObjectId('${HEX}', 1) })`,
  "db.gas.applications.find({ _id: ObjectId() })",
  `db.gas.applications.find({ _id: new ${ID} })`,
];

const MEANING_REFUSALS = [
  "db.gas.applications.find({ colour: 1 })",
  "db.gas.applications.find({ anything: /9238/ })",
  "db.gas.applications.find({ 'phases..x': 1 })",
  "db.gas.applications.find({ 'phases.$': 1 })",
  "db.gas.applications.find({ 'identifiers.nino': 'x' })",
  "db.gas.applications.find({}, { _id: 1 })",
  "db.cw.cases.find({ 'comments.text': /x/ })",
  "db.cw.cases.find({}, { a: '$payload.answers.sortCode' })",
  "db.cw.cases.find({ createdAt: { $gte: '2026-10-01' } })",
  "db.gas.applications.find({}, { n: '$nope' })",
  "db.gas.applications.find({}, { n: { $size: 'phases' } })",
  "db.gas.applications.find({}, { clientRef: 0 })",
  "db.gas.applications.find({}, { clientRef: 2 })",
  "db.gas.applications.find({}, [1])",
  `db.gas.applications.find({}, { ${"x".repeat(65)}: '$clientRef' })`,
  `db.gas.agreements.find({}, { ${many(21, (n) => `c${n}: '$state'`)} })`,
  "db.gas.agreements.find({}, { agreementNumber: 1, state: 1, totalAmountPence: 1, a: '$state', b: '$state' }).limit(5000)",
  "db.gas.applications.find([])",
  "db.gas.applications.find({ $gt: 4 })",
  "db.gas.applications.find({ '$where': 4 })",
  `db.gas.applications.find({ ${A}: { big: 1 } })`,
  "db.gas.applications.find({ code: { $eq: [1] } })",
  "db.gas.applications.find({ code: { $in: 'a' } })",
  "db.gas.applications.find({ code: ['a'] })",
  "db.gas.applications.find({ code: { $exists: 2 } })",
  "db.gas.agreements.find({}, { '': '$state' })",
  "db.gas.applications.find({ code: { $regex: 4 } })",
  "db.gas.applications.find({ code: { $options: 'i' } })",
  "db.gas.applications.find({ code: { $regex: /a/i, $options: 'i' } })",
  "db.gas.applications.find({ code: { $regex: 'a', $options: 1 } })",
  "db.gas.applications.find({ code: { $not: 4 } })",
  `db.gas.applications.find({ ${A}: { $gt: null } })`,
  "db.gas.applications.find({ createdAt: ISODate('2026-02-30') })",
  "db.gas.events.find({ service: 'Caseworking' })",
  "db.gas.events.find({ box: 'sideways' })",
  `db.gas.applications.find({ ${N}: '${"x".repeat(201)}' })`,
  `db.gas.applications.find({ code: { $in: [${many(51, () => "'a'")}] } })`,
  `db.gas.applications.find({ $or: [${many(31, (n) => `{ code: '${n}' }`)}] })`,
  "db.gas.applications.find({ $or: {} })",
  "db.gas.applications.find({ $or: [{}] })",
  `db.gas.applications.find({ ${N}: /(?=a)/ })`,
  `db.gas.applications.find({ ${N}: /(a)\\1/ })`,
  `db.gas.applications.find({ ${N}: /a/g })`,
  `db.gas.applications.find({ ${N}: /a{1,30}/ })`,
  `db.gas.applications.find({ ${N}: /((a{20}){20}){20}/ })`,
  `db.gas.applications.find({ ${N}: /a[/ })`,
  `db.gas.applications.find({ ${N}: /[\\B]/ })`,
  `db.gas.applications.find({ ${N}: { $regex: '${"a".repeat(65)}' } })`,
  "db.gas.applications.find().sort({ createdAt: -1, clientRef: 1 })",
  "db.gas.applications.find().sort({ createdAt: 'desc' })",
  "db.gas.applications.find().sort({ colour: 1 })",
  "db.gas.applications.find().limit(0)",
  "db.gas.applications.find({}, {}, {})",
  "db.gas.payments.countDocuments().limit(3)",
  "db.gas.payments.countDocuments({}, {})",
  "db.gas.payments.distinct()",
  "db.gas.payments.distinct(1)",
  "db.gas.payments.distinct('bank.iban')",
  "db.gas.agreements.aggregate([])",
  "db.gas.agreements.aggregate([{ $match: {} }]).limit(3)",
  "db.gas.agreements.aggregate([{ $match: {}, $limit: 1 }])",
  "db.gas.agreements.aggregate([{ $in: [] }])",
  "db.gas.agreements.aggregate([{ $limit: 1 }, { $match: {} }])",
  "db.gas.agreements.aggregate([{ $group: { n: { $sum: 1 } } }])",
  "db.gas.agreements.aggregate([{ $group: { _id: 'state' } }])",
  "db.gas.agreements.aggregate([{ $group: 1 }])",
  "db.gas.agreements.aggregate([{ $group: { _id: '$state', n: { $gt: '$totalAmountPence' } } }])",
  "db.gas.agreements.aggregate([{ $group: { _id: '$state', n: { $sum: 2 } } }])",
  "db.gas.agreements.aggregate([{ $group: { _id: '$state', n: { $count: 1 } } }])",
  "db.gas.agreements.aggregate([{ $group: { _id: '$state' } }, { $sort: { agreementNumber: 1 } }])",
  "db.gas.agreements.aggregate([{ $limit: 'x' }])",
  "db.gas.agreements.aggregate([{ $match: {} }, { $unwind: '$items' }, { $unwind: '$parcels' }, { $unwind: '$actions' }, { $unwind: '$payload' }, { $limit: 1 }])",
  "db.gas.applications.aggregate([{ $unwind: '$phases' }, { $unwind: '$phases' }, { $unwind: '$phases' }, { $unwind: '$phases' }, { $unwind: '$phases.answers.parcels' }])",
  "db.gas.agreements.aggregate([{ $unwind: 'items' }])",
  "db.gas.agreements.aggregate([{ $unwind: { preserveNullAndEmptyArrays: true } }])",
  "db.gas.agreements.aggregate([{ $unwind: { path: '$items', includeArrayIndex: 'n' } }])",
  "db.cw.cases.aggregate([{ $unwind: { path: '$payload', preserveNullAndEmptyArrays: 1 } }])",
  "db.gas.agreements.aggregate([{ $group: { _id: '$state' } }, { $unwind: '$items' }])",
  "db.cw.cases.aggregate([{ $unwind: '$comments' }])",
  "db.gas.agreements.aggregate([{ $group: { _id: '$state', $match: { $sum: 1 } } }])",
  "db.cw.workflows.find()",
  "db.cw.events.find({ service: 'CW', box: 'inbox' })",
  `db.gas.applications.aggregate([{ $match: { ${N}: /hill/ } }, { $group: { _id: '$currentStatus', n: { $sum: 1 } } }])`,
  `db.gas.applications.countDocuments({ ${A}: { $gt: 4 } })`,
  "db.gas.applications.countDocuments({ code: { $in: [null, 'a'] } })",
  "db.gas.applications.countDocuments({ clientRef: '' })",
  "db.gas.applications.distinct('currentStatus', { $or: [{ code: 'a' }, { code: 'b' }] })",
  "db.gas.applications.find({ currentConfigVersion: '1' }).sort({ clientRef: 1 })",
  `db.gas.applications.find({ _id: '${HEX}' })`,
  `db.gas.applications.find({ _id: { $in: [${ID}, '${HEX}'] } })`,
  "db.gas.applications.find({}, { _id: '$clientRef' })",
  "db.gas.applications.find({}, { _id: { $size: '$phases' } })",
  `db.gas.agreements.find({}, { ${S}: 1 })`,
  `db.gas.agreements.find({}, { s: '$phases.questions.$schema' })`,
  "db.gas.agreements.aggregate([{ $unwind: '$phases.questions.$schema' }])",
  "db.gas.agreements.find({}, { '$schema': 1 })",
  "db.gas.agreements.find({ 'a.$': 1 })",
  "db.gas.agreements.find({}, { state: 1, 'state.x': 1 })",
  "db.gas.agreements.find({}, { 'items.code': 1, items: { $size: '$items' } })",
  "db.gas.agreements.find({}, { state: 1 }).limit(5001)",
  "db.gas.agreements.aggregate([{ $limit: 9000 }])",
  `db.gas.events.find({ errorKey: '${"x".repeat(121)}' })`,
  `db.gas.applications.find({ _id: { $in: [${many(30, (n) => `ObjectId('${n.toString(16).padStart(24, "0")}')`)}] }, $and: [{ _id: { $in: [${many(21, (n) => `ObjectId('${(n + 30).toString(16).padStart(24, "0")}')`)}] } }] }).sort({ clientRef: 1 })`,
];

const vocabulary = exploreVocabulary();

const outcomeOf = (text) => {
  try {
    const { error } = readQuery(text, vocabulary);

    return error ?? "ok";
  } catch (failure) {
    return { message: failure.message, unavailable: true };
  }
};

const isShape = (text, outcome) => {
  const shape = outlineProblem(text, lex(text), vocabulary.names);

  return outcome !== "ok" && JSON.stringify(shape) === JSON.stringify(outcome);
};

const entryOf = (text) => {
  const outcome = outcomeOf(text);

  return {
    text,
    tokens: lex(text).map(({ k, at, end }) => ({ k, at, end })),
    outcome,
    ...(isShape(text, outcome) && { shape: true }),
    ...(EDITOR_DIFFERS.has(text) && {
      editorDiffers: EDITOR_DIFFERS.get(text),
    }),
  };
};

const editorVocabulary = () => ({
  sources: vocabulary.names.map((name) => ({
    name,
    fields: [...(vocabulary.sources.get(name)?.paths.keys() ?? [])].map(
      (path) => ({ name: path }),
    ),
  })),
  open: true,
});

const corpusNow = () => ({
  vocabulary: editorVocabulary(),
  entries: [
    ...new Set([
      ...TOKEN_FORMS,
      ...SPEC_CHECKS,
      ...SHAPE_REFUSALS,
      ...LITERAL_REFUSALS,
      ...MEANING_REFUSALS,
    ]),
  ].map(entryOf),
});

// One entry a line, so a change to one shows as one line.
const written = ({ vocabulary: words, entries }) =>
  [
    "{",
    `  "vocabulary": ${JSON.stringify(words)},`,
    '  "entries": [',
    entries.map((entry) => `    ${JSON.stringify(entry)}`).join(",\n"),
    "  ]",
    "}",
    "",
  ].join("\n");

if (process.env.UPDATE_EXPLORE_CORPUS === "1") {
  writeFileSync(CORPUS, written(corpusNow()));
}

const MARK = "\u0001";

// A message with marks where it varies; a list of names is one mark.
const MARKED_ARGS = [[MARK, MARK, MARK], [[MARK]]];

const marked = (message) => {
  for (const args of MARKED_ARGS) {
    try {
      return message(...args);
    } catch {
      // The next arguments may fit.
    }
  }

  return String(message);
};

// A message, its varying parts as wildcards.
const patternOf = (message) => {
  const text =
    typeof message === "function" ? marked(message) : String(message);
  const escaped = text
    .split(MARK)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[\\s\\S]+");

  return new RegExp(`^${escaped}$`);
};

const ALL_MESSAGES = {
  ...Object.fromEntries(
    Object.entries(OUTLINE_MESSAGES).map(([k, v]) => [`outline.${k}`, v]),
  ),
  ...Object.fromEntries(
    Object.entries(PARSE_MESSAGES).map(([k, v]) => [`parse.${k}`, v]),
  ),
  ...Object.fromEntries(
    Object.entries(READ_MESSAGES).map(([k, v]) => [`read.${k}`, v]),
  ),
  ...Object.fromEntries(
    Object.entries(CHECK_MESSAGES).map(([k, v]) => [`check.${k}`, v]),
  ),
  ...Object.fromEntries(
    Object.entries(PATTERN_MESSAGES).map(([k, v]) => [`pattern.${k}`, v]),
  ),
};

describe("the corpus", () => {
  const corpus = corpusNow();

  it("is up to date in corpus.json", () => {
    expect(readFileSync(CORPUS, "utf8")).toBe(written(corpus));
  });

  it("holds every message GAS refuses a query with", () => {
    const messages = corpus.entries
      .map(({ outcome }) => outcome.message)
      .filter(Boolean);
    const missing = Object.entries(ALL_MESSAGES)
      .filter(
        ([, message]) =>
          !messages.some((text) => patternOf(message).test(text)),
      )
      .map(([key]) => key);

    expect(missing).toEqual([]);
  });

  it("makes only Queries that keep the rules a service checks again", () => {
    const broken = corpus.entries
      .filter(({ outcome }) => outcome === "ok")
      .map(({ text }) => readQuery(text, vocabulary))
      .filter(({ query, source }) => !keepsRules(source, query));

    expect(broken).toEqual([]);
  });

  it("makes only Queries the wire format takes, as a service checks them", () => {
    const refused = corpus.entries
      .filter(({ outcome }) => outcome === "ok")
      .map(({ text }) => [text, readQuery(text, vocabulary).query])
      .filter(
        ([, query]) =>
          querySchema.validate(query).error !== undefined ||
          !isWithinLimits(query),
      )
      .map(([text]) => text);

    expect(refused).toEqual([]);
  });

  it("runs every token form and spec check that should run", () => {
    const failing = corpus.entries
      .filter(({ text }) => TOKEN_FORMS.includes(text))
      .filter(({ outcome }) => outcome !== "ok")
      .map(({ text }) => text);

    expect(failing).toEqual([
      `db.gas.applications.find({ ${N}: { $in: [/a/] } })`,
      "db.gas.applications.distinct(/x/)",
    ]);
  });
});
