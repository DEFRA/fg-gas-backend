import { describe, expect, it } from "vitest";
import { exploreVocabulary } from "../../../../test/helpers/explore-vocabulary.js";
import { MESSAGES as PARSE_MESSAGES } from "./parse.js";
import { readQuery } from "./query.js";
import { READ_MESSAGES } from "./read.js";

const vocabulary = exploreVocabulary();
const readOf = (text) => readQuery(text, vocabulary);
const queryOf = (text) => {
  const result = readOf(text);

  expect(result.error).toBeUndefined();

  return result.query;
};
const whereOf = (filter) =>
  queryOf(`db.gas.applications.find(${filter})`).where;
const errorOf = (text) => readOf(text).error;
const test = (path, op, values = []) => ({ path, op, values });

const NAME = "phases.answers.applicant.business.name";
const AREA = "phases.answers.parcels.areaHa";

// The error and the text it points at.
const pointed = (text) => {
  const error = errorOf(text);

  return error && [error.message, text.slice(error.at, error.end)];
};

describe("read", () => {
  describe("find", () => {
    it("reads find() as rows with the source's default columns", () => {
      expect(queryOf("db.gas.applications.find()")).toEqual({
        v: 4,
        source: "applications",
        mode: "rows",
        columns: [
          { path: "clientRef" },
          { path: "code" },
          { path: "currentStatus" },
          { path: "createdAt" },
        ],
        where: null,
        unwind: [],
        groupBy: null,
        orderBy: null,
        limit: 50,
        positions: null,
      });
    });

    it("reads a projection to columns: paths, renamed paths and worked out ones", () => {
      expect(
        queryOf(
          `db.gas.applications.find({}, { _id: 0, clientRef: 1, 'identifiers.sbi': true, name: '$${NAME}', parcels: { $size: '$phases.answers.parcels.parcelId' }, total: { $sum: '$${AREA}' }, first: { $min: '$createdAt' }, last: { $max: '$${NAME}' } })`,
        ).columns,
      ).toEqual([
        { path: "clientRef" },
        { path: "identifiers.sbi" },
        { path: NAME, as: "name" },
        { fn: "count", path: "phases.answers.parcels.parcelId", as: "parcels" },
        { fn: "sum", path: AREA, as: "total" },
        { fn: "min", path: "createdAt", as: "first" },
        { fn: "max", path: NAME, as: "last" },
      ]);
    });

    it("reads a path the vocabulary doesn't suggest, under a root", () => {
      expect(
        queryOf("db.gas.applications.find({}, { 'phases.0.answers.x-y': 1 })")
          .columns,
      ).toEqual([{ path: "phases.0.answers.x-y" }]);
    });

    it("keeps any name as a column's as, never as a key", () => {
      expect(
        queryOf("db.gas.applications.find({}, { __proto__: '$clientRef' })")
          .columns,
      ).toEqual([{ path: "clientRef", as: "__proto__" }]);
    });

    it("reads .sort and .limit, by a path or a column's name", () => {
      expect(
        queryOf(
          "db.gas.agreements.find({}, { n: { $sum: '$totalAmountPence' } }).sort({ n: 1 }).limit(10)",
        ),
      ).toMatchObject({
        orderBy: { path: "totalAmountPence", fn: "sum", desc: false },
        limit: 10,
      });
      expect(
        queryOf("db.gas.applications.find().sort({ createdAt: 1 })").orderBy,
      ).toEqual({ path: "createdAt", fn: null, desc: false });
      expect(
        queryOf("db.gas.applications.find().sort({ currentStatus: -1 })")
          .orderBy,
      ).toEqual({ path: "currentStatus", fn: null, desc: true });
    });

    it("writes newest first, the read's own order, as no sort", () => {
      expect(
        queryOf("db.gas.applications.find().sort({ createdAt: -1 })").orderBy,
      ).toBeNull();
    });

    it("refuses a limit over 5,000 where it is written", () => {
      expect(
        pointed("db.gas.agreements.find({}, { state: 1 }).limit(9000)"),
      ).toEqual([READ_MESSAGES.limitMost, "9000"]);
      expect(
        pointed("db.gas.agreements.aggregate([{ $limit: 5001 }])"),
      ).toEqual([READ_MESSAGES.limitMost, "5001"]);
      expect(
        queryOf("db.gas.agreements.find({}, { state: 1 }).limit(5000)").limit,
      ).toBe(5000);
    });

    it("takes no projection, or an empty one, as the defaults", () => {
      expect(queryOf("db.gas.agreements.find({}, {})").columns).toHaveLength(3);
      expect(
        queryOf("db.gas.agreements.find({}, { _id: 0 })").columns,
      ).toHaveLength(3);
    });
  });

  describe("filters", () => {
    it.each([
      ["{ code: 'woodland' }", test("code", "eq", ["woodland"])],
      ["{ code: { $eq: 'woodland' } }", test("code", "eq", ["woodland"])],
      ["{ code: { $ne: 'woodland' } }", test("code", "ne", ["woodland"])],
      [`{ '${AREA}': { $gt: 4 } }`, test(AREA, "gt", [4])],
      [`{ '${AREA}': { $gte: '4.5' } }`, test(AREA, "gte", ["4.5"])],
      [`{ '${AREA}': { $lt: 4 } }`, test(AREA, "lt", [4])],
      [`{ '${AREA}': { $lte: 4 } }`, test(AREA, "lte", [4])],
      ["{ code: { $in: ['a', 'b'] } }", test("code", "in", ["a", "b"])],
      ["{ code: { $nin: ['a'] } }", test("code", "nin", ["a"])],
      ["{ code: null }", test("code", "eq", [null])],
      ["{ code: { $eq: null } }", test("code", "eq", [null])],
      ["{ code: { $ne: null } }", test("code", "ne", [null])],
      ["{ code: { $exists: false } }", test("code", "empty")],
      ["{ code: { $exists: true } }", test("code", "filled")],
      ["{ code: { $exists: 1 } }", test("code", "filled")],
      ["{ code: { $exists: 0 } }", test("code", "empty")],
      [
        "{ 'phases.answers.agentDeclaration': true }",
        test("phases.answers.agentDeclaration", "eq", [true]),
      ],
      [
        "{ 'phases.answers.agentDeclaration': { $in: [false, null] } }",
        test("phases.answers.agentDeclaration", "in", [false, null]),
      ],
      [
        "{ createdAt: { $gte: ISODate('2026-10-01') } }",
        test("createdAt", "gte", [{ date: "2026-10-01" }]),
      ],
      [
        "{ createdAt: Date('2026-10-01T09:00:00Z') }",
        test("createdAt", "eq", [{ date: "2026-10-01T09:00:00Z" }]),
      ],
      [
        "{ createdAt: { $lt: '2026-10-01' } }",
        test("createdAt", "lt", ["2026-10-01"]),
      ],
      [
        `{ '${NAME}': /hill/i }`,
        test(NAME, "regex", [{ pattern: "hill", flags: "i" }]),
      ],
      [
        `{ '${NAME}': { $regex: 'hi.l' } }`,
        test(NAME, "regex", [{ pattern: "hi.l", flags: "" }]),
      ],
      [
        `{ '${NAME}': { $regex: 'hill', $options: 'im' } }`,
        test(NAME, "regex", [{ pattern: "hill", flags: "im" }]),
      ],
      [
        `{ '${NAME}': { $regex: /hill/s } }`,
        test(NAME, "regex", [{ pattern: "hill", flags: "s" }]),
      ],
      [
        `{ '${NAME}': { $not: /hill/ } }`,
        { not: test(NAME, "regex", [{ pattern: "hill", flags: "" }]) },
      ],
      [`{ '${AREA}': { $not: { $gt: 4 } } }`, { not: test(AREA, "gt", [4]) }],
      [
        `{ '${AREA}': { $gt: 1, $lt: 9 } }`,
        { all: [test(AREA, "gt", [1]), test(AREA, "lt", [9])] },
      ],
      [
        "{ code: 'a', 'identifiers.sbi': '1' }",
        {
          all: [
            test("code", "eq", ["a"]),
            test("identifiers.sbi", "eq", ["1"]),
          ],
        },
      ],
      [
        "{ $and: [{ code: 'a' }, { refs: 'sbi:1' }] }",
        { all: [test("code", "eq", ["a"]), test("refs", "eq", ["sbi:1"])] },
      ],
      [
        "{ $or: [{ code: 'a' }, { 'identifiers.sbi': '1' }] }",
        {
          any: [
            test("code", "eq", ["a"]),
            test("identifiers.sbi", "eq", ["1"]),
          ],
        },
      ],
      [
        "{ $nor: [{ code: 'a' }] }",
        { not: { any: [test("code", "eq", ["a"])] } },
      ],
      ["{ code: { $in: ['a', null] } }", test("code", "in", ["a", null])],
      ["{ code: { $nin: [null, 'a'] } }", test("code", "nin", [null, "a"])],
      ["{ 'phases.0.code': 'x' }", test("phases.0.code", "eq", ["x"])],
      ["{}", null],
    ])("reads %s", (filter, where) => {
      expect(whereOf(filter)).toEqual(where);
    });

    it("reads a bare key and a quoted one alike", () => {
      expect(whereOf("{ 'code': 'a' }")).toEqual(test("code", "eq", ["a"]));
    });

    it("reads an answer of a case", () => {
      expect(
        queryOf(
          "db.cw.cases.find({ 'payload.answers.applicant.business.name': /x/ })",
        ).where.path,
      ).toBe("payload.answers.applicant.business.name");
    });
  });

  describe("aggregate", () => {
    it("reads $unwind in both forms, each in turn, then $group", () => {
      expect(
        queryOf(
          "db.gas.applications.aggregate([{ $match: { code: 'woodland' } }, { $unwind: '$phases' }, { $unwind: { path: '$phases.answers.parcels', preserveNullAndEmptyArrays: true } }, { $group: { _id: '$phases.answers.parcels.parcelId', n: { $sum: 1 } } }])",
        ),
      ).toMatchObject({
        mode: "groups",
        unwind: [
          { path: "phases", preserve: false },
          { path: "phases.answers.parcels", preserve: true },
        ],
        groupBy: { path: "phases.answers.parcels.parcelId" },
      });
    });

    it("reads $unwind then $project, $sort and $limit as rows", () => {
      expect(
        queryOf(
          "db.gas.applications.aggregate([{ $unwind: { path: '$phases', preserveNullAndEmptyArrays: false } }, { $project: { clientRef: 1, phase: '$phases.code' } }, { $sort: { phase: 1 } }, { $limit: 10 }])",
        ),
      ).toMatchObject({
        mode: "rows",
        unwind: [{ path: "phases", preserve: false }],
        columns: [{ path: "clientRef" }, { path: "phases.code", as: "phase" }],
        orderBy: { path: "phases.code", fn: null, desc: false },
        limit: 10,
      });
    });

    it.each([
      [
        "db.gas.applications.aggregate([{ $unwind: 'phases' }])",
        READ_MESSAGES.ref("$unwind"),
        "'phases'",
      ],
      [
        "db.gas.applications.aggregate([{ $unwind: { preserveNullAndEmptyArrays: true } }])",
        READ_MESSAGES.unwind,
        "{ preserveNullAndEmptyArrays: true }",
      ],
      [
        "db.gas.applications.aggregate([{ $unwind: { path: '$phases', includeArrayIndex: 'n' } }])",
        READ_MESSAGES.unwindKey("includeArrayIndex"),
        "includeArrayIndex",
      ],
      [
        "db.gas.applications.aggregate([{ $unwind: { path: '$phases', preserveNullAndEmptyArrays: 'yes' } }])",
        READ_MESSAGES.preserve,
        "'yes'",
      ],
      [
        "db.gas.applications.aggregate([{ $group: { _id: '$code' } }, { $unwind: '$phases' }])",
        READ_MESSAGES.order,
        "$unwind",
      ],
      [
        "db.gas.applications.aggregate([{ $unwind: '$phases' }, { $match: {} }])",
        READ_MESSAGES.order,
        "$match",
      ],
      [
        "db.gas.applications.aggregate([{ $unwind: '$phases' }, { $unwind: '$phases' }, { $unwind: '$phases' }, { $unwind: '$phases' }, { $unwind: '$phases' }, { $limit: 1 }])",
        READ_MESSAGES.stages,
        "{ $limit: 1 }",
      ],
      [
        "db.gas.applications.aggregate([{ $unwind: '$phases' }, { $unwind: '$phases' }, { $unwind: '$phases' }, { $unwind: '$phases' }, { $unwind: '$events' }])",
        READ_MESSAGES.unwinds,
        "$unwind",
      ],
      [
        "db.gas.applications.aggregate([{ $group: { _id: '$code', $match: { $sum: 1 } } }])",
        READ_MESSAGES.dollarName("$match"),
        "$match",
      ],
    ])("refuses %s", (text, message, at) => {
      const [said, pointedAt] = pointed(text);

      if (message) {
        expect(said).toBe(message);
      }

      expect(pointedAt).toBe(at);
    });

    it("reads $match and $group as groups", () => {
      expect(
        queryOf(
          "db.gas.events.aggregate([{ $match: { status: 'DEAD_LETTER' } }, { $group: { _id: '$eventType', events: { $sum: 1 }, n: { $count: {} }, latest: { $max: '$publicationDate' } } }, { $sort: { events: -1 } }, { $limit: 20 }])",
        ),
      ).toMatchObject({
        mode: "groups",
        where: test("status", "eq", ["DEAD_LETTER"]),
        groupBy: { path: "eventType" },
        columns: [
          { path: "eventType" },
          { fn: "count", path: "*", as: "events" },
          { fn: "count", path: "*", as: "n" },
          { fn: "max", path: "publicationDate", as: "latest" },
        ],
        orderBy: { path: "*", fn: "count", desc: true },
        limit: 20,
      });
    });

    it("sorts groups by _id or the group's path, newest first too", () => {
      expect(
        queryOf(
          "db.gas.agreements.aggregate([{ $group: { _id: '$state', total: { $sum: '$totalAmountPence' } } }, { $sort: { _id: 1 } }])",
        ).orderBy,
      ).toEqual({ path: "state", fn: null, desc: false });
      expect(
        queryOf(
          "db.gas.events.aggregate([{ $group: { _id: '$publicationDate' } }, { $sort: { _id: -1 } }])",
        ).orderBy,
      ).toEqual({ path: "publicationDate", fn: null, desc: true });
    });

    it("reads $project as find's projection", () => {
      expect(
        queryOf(
          "db.gas.agreements.aggregate([{ $match: { state: 'x' } }, { $project: { agreementNumber: 1 } }, { $limit: 3 }])",
        ),
      ).toMatchObject({
        mode: "rows",
        columns: [{ path: "agreementNumber" }],
        limit: 3,
      });
    });

    it("reads a pipeline without $project or $group as the default rows", () => {
      expect(
        queryOf("db.gas.agreements.aggregate([{ $match: {} }])").columns,
      ).toHaveLength(3);
    });

    it("sums and takes the extremes of any path, whatever it holds", () => {
      expect(
        queryOf(
          "db.gas.agreements.aggregate([{ $group: { _id: '$state', a: { $sum: '$agreementNumber' }, b: { $min: '$state' } } }])",
        ).columns,
      ).toEqual([
        { path: "state" },
        { fn: "sum", path: "agreementNumber", as: "a" },
        { fn: "min", path: "state", as: "b" },
      ]);
    });
  });

  describe("countDocuments and distinct", () => {
    it("reads countDocuments as a count", () => {
      expect(
        queryOf("db.gas.payments.countDocuments({ sbi: '1' })"),
      ).toMatchObject({
        mode: "count",
        columns: [{ fn: "count", path: "*" }],
        where: test("sbi", "eq", ["1"]),
        groupBy: null,
      });
      expect(queryOf("db.gas.payments.countDocuments()").where).toBeNull();
    });

    it("reads distinct as one column grouped by its path", () => {
      expect(
        queryOf("db.gas.agreements.distinct('state', { totalAmountPence: 3 })"),
      ).toMatchObject({
        mode: "distinct",
        columns: [{ path: "state" }],
        groupBy: { path: "state" },
        where: test("totalAmountPence", "eq", [3]),
        limit: 5000,
      });
    });
  });

  describe("every field, _id and ObjectId('…')", () => {
    const HEX = "6741a0c2e4b0f1a2b3c4d5e6";
    const ID = `ObjectId('${HEX}')`;
    const oid = { oid: HEX };
    const SCHEMA = "phases.questions.$schema";

    it("reads any well-formed path, wherever it is", () => {
      expect(
        queryOf(
          "db.cw.cases.find({ 'comments.text': /x/, 'payload.answers.sortCode': 'x', 'a._b': 1 }, { timeline: 1, n: '$payload.bank.iban' })",
        ),
      ).toMatchObject({
        columns: [{ path: "timeline" }, { path: "payload.bank.iban", as: "n" }],
      });
      expect(
        queryOf("db.gas.agreements.find().sort({ colour: 1 })").orderBy,
      ).toMatchObject({ path: "colour" });
      expect(
        queryOf("db.cw.cases.aggregate([{ $unwind: '$comments' }])").unwind,
      ).toEqual([{ path: "comments", preserve: false }]);
      expect(queryOf("db.gas.payments.distinct('bank.iban')").groupBy).toEqual({
        path: "bank.iban",
      });
    });

    it.each([
      [`{ _id: ${ID} }`, test("_id", "eq", [oid])],
      [`{ _id: { $eq: ${ID} } }`, test("_id", "eq", [oid])],
      [`{ _id: { $ne: ${ID} } }`, test("_id", "ne", [oid])],
      [`{ _id: { $in: [${ID}, null] } }`, test("_id", "in", [oid, null])],
      [`{ _id: { $nin: [${ID}] } }`, test("_id", "nin", [oid])],
      [`{ _id: { $gt: ${ID} } }`, test("_id", "gt", [oid])],
      [`{ _id: { $lte: ${ID} } }`, test("_id", "lte", [oid])],
      [`{ refs: ${ID} }`, test("refs", "eq", [oid])],
      [`{ _id: ObjectId("${HEX.toUpperCase()}") }`, test("_id", "eq", [oid])],
    ])("reads %s", (filter, where) => {
      expect(whereOf(filter)).toEqual(where);
    });

    it.each([
      [`{ _id: ObjectId('${HEX.slice(1)}') }`, `'${HEX.slice(1)}'`],
      [`{ _id: ObjectId('${HEX.slice(1)}g') }`, `'${HEX.slice(1)}g'`],
      ["{ _id: ObjectId(6741) }", "6741"],
      [`{ _id: ObjectId('${HEX}', 1) }`, ","],
      ["{ _id: ObjectId() }", ")"],
    ])("refuses %s where it goes wrong", (filter, at) => {
      expect(pointed(`db.gas.applications.find(${filter})`)).toEqual([
        PARSE_MESSAGES.objectId,
        at,
      ]);
    });

    it("refuses new ObjectId(…) at new", () => {
      expect(pointed(`db.gas.applications.find({ _id: new ${ID} })`)).toEqual([
        PARSE_MESSAGES.objectIdNew,
        "new",
      ]);
    });

    it("refuses text on a path stored as an ObjectId, as mongosh would match nothing", () => {
      expect(
        pointed(
          `db.gas.applications.find({ _id: { $in: [${ID}, '${HEX}'] } })`,
        ),
      ).toEqual([READ_MESSAGES.objectIdStored("_id"), `'${HEX}'`]);
      expect(
        queryOf(`db.gas.agreements.find({ _id: '${HEX}' })`).where,
      ).toEqual(test("_id", "eq", [HEX]));
    });

    it("shows _id first with 1, leaves it out with 0, and the defaults with 0 alone", () => {
      expect(
        queryOf("db.gas.applications.find({}, { clientRef: 1, _id: 1 })")
          .columns,
      ).toEqual([{ path: "_id" }, { path: "clientRef" }]);
      expect(
        queryOf("db.gas.applications.find({}, { clientRef: 1, _id: 0 })")
          .columns,
      ).toEqual([{ path: "clientRef" }]);
      expect(
        queryOf("db.gas.applications.find({}, { _id: 0 })").columns,
      ).toHaveLength(4);
    });

    it.each([["{ _id: '$code' }"], ["{ _id: { $size: '$phases' } }"]])(
      "refuses _id named otherwise: %s",
      (projection) => {
        expect(pointed(`db.gas.applications.find({}, ${projection})`)).toEqual([
          READ_MESSAGES.ownId,
          "_id",
        ]);
      },
    );

    it("reads _id in a sort, a group, distinct and a reference", () => {
      expect(
        queryOf(`db.gas.applications.find({ _id: ${ID} }).sort({ _id: -1 })`)
          .orderBy,
      ).toEqual({ path: "_id", fn: null, desc: true });
      expect(
        queryOf(
          `db.gas.applications.aggregate([{ $match: { _id: ${ID} } }, { $group: { _id: '$_id', n: { $sum: 1 } } }])`,
        ).groupBy,
      ).toEqual({ path: "_id" });
      expect(
        queryOf(`db.gas.applications.distinct('_id', { _id: ${ID} })`).groupBy,
      ).toEqual({ path: "_id" });
      expect(
        queryOf("db.gas.applications.find({}, { id: '$_id' })").columns,
      ).toEqual([{ path: "_id", as: "id" }]);
    });

    it("reads by ObjectIds exactly, whatever else the query tests", () => {
      expect(
        errorOf(
          `db.gas.applications.find({ _id: { $in: [${ID}] }, currentStatus: 'x' }).sort({ clientRef: 1 })`,
        ),
      ).toBeUndefined();
      expect(
        errorOf(
          "db.gas.applications.find({ currentStatus: 'x' }).sort({ clientRef: 1 })",
        ),
      ).toBeDefined();
    });

    it("reads keys starting $ after the first in filters, sorts and groups", () => {
      expect(
        queryOf(
          `db.gas.agreements.find({ '${SCHEMA}': 'x' }).sort({ '${SCHEMA}': 1 })`,
        ),
      ).toMatchObject({
        where: test(SCHEMA, "eq", ["x"]),
        orderBy: { path: SCHEMA },
      });
      expect(
        queryOf(`db.gas.agreements.distinct('${SCHEMA}')`).groupBy,
      ).toEqual({
        path: SCHEMA,
      });
      expect(
        queryOf(
          `db.gas.agreements.aggregate([{ $group: { _id: '$${SCHEMA}', n: { $sum: 1 } } }])`,
        ).groupBy,
      ).toEqual({ path: SCHEMA });
    });

    it.each([
      ["db.gas.applications.find({ 'a.$': 1 })", "'a.$'"],
      ["db.gas.applications.find({ 'a.$[]': 1 })", "'a.$[]'"],
      ["db.gas.applications.find({ 'a.$schema.$': 1 })", "'a.$schema.$'"],
    ])("refuses %s, a $ alone", (text, at) => {
      expect(pointed(text)?.[1]).toBe(at);
    });

    it.each([
      [`db.gas.agreements.find({}, { '${SCHEMA}': 1 })`, `'${SCHEMA}'`],
      [`db.gas.agreements.find({}, { s: '$${SCHEMA}' })`, `'$${SCHEMA}'`],
      [
        `db.gas.agreements.find({}, { s: { $size: '$${SCHEMA}' } })`,
        `'$${SCHEMA}'`,
      ],
      [
        `db.gas.agreements.aggregate([{ $unwind: '$${SCHEMA}' }])`,
        `'$${SCHEMA}'`,
      ],
      [
        `db.gas.agreements.aggregate([{ $group: { _id: '$state', s: { $max: '$${SCHEMA}' } } }])`,
        `'$${SCHEMA}'`,
      ],
    ])("refuses %s with mongod's words", (text, at) => {
      expect(pointed(text)).toEqual([
        READ_MESSAGES.dollarKey("$schema", "phases.questions"),
        at,
      ]);
    });

    it.each([
      [
        "db.gas.agreements.find({}, { state: 1, 'state.x': 1 })",
        ["state", "state.x"],
        "'state.x'",
      ],
      [
        "db.gas.agreements.find({}, { 'state.x': 1, state: 1 })",
        ["state", "state.x"],
        "state",
      ],
      [
        "db.gas.agreements.find({}, { 'items.code': 1, items: { $size: '$items' } })",
        ["items", "items.code"],
        "items",
      ],
    ])("refuses the path collision %s", (text, [shorter, longer], at) => {
      expect(pointed(text)).toEqual([
        READ_MESSAGES.collision(shorter, longer),
        at,
      ]);
    });

    it("reads an error key by its code points", () => {
      const wide = String.fromCodePoint(0x1f600);

      expect(
        errorOf(`db.gas.events.find({ errorKey: '${wide.repeat(120)}' })`),
      ).toBeUndefined();
      expect(
        pointed(`db.gas.events.find({ errorKey: '${"e".repeat(121)}' })`)?.[0],
      ).toBe(READ_MESSAGES.valueLength("errorKey"));
      expect(READ_MESSAGES.valueLength("errorKey")).toBe(
        "A value is at most 120 characters",
      );
    });
  });

  it("throws the failure of a source whose service didn't answer", () => {
    expect(() => readOf("db.cw.workflows.find()")).toThrow(
      "not in this vocabulary",
    );
  });

  it.each([
    [
      "db.gas.applications.find({ 'phases..x': 1 })",
      READ_MESSAGES.MALFORMED("phases..x"),
      "'phases..x'",
    ],
    [
      "db.gas.applications.find({ 'phases.__proto__': 1 })",
      READ_MESSAGES.MALFORMED("phases.__proto__"),
      "'phases.__proto__'",
    ],
    [
      "db.gas.applications.find({ 'phases.$': 1 })",
      READ_MESSAGES.MALFORMED("phases.$"),
      "'phases.$'",
    ],
    [
      "db.gas.applications.find({}, { n: { $size: 'phases' } })",
      READ_MESSAGES.ref("$size"),
      "'phases'",
    ],
    [
      "db.gas.applications.find({}, { clientRef: 0 })",
      READ_MESSAGES.zero,
      "clientRef",
    ],
    [
      "db.gas.applications.find({}, { clientRef: 2 })",
      READ_MESSAGES.show,
      "clientRef",
    ],
    [
      `db.gas.applications.find({}, { n: { $gt: '$${AREA}' } })`,
      READ_MESSAGES.show,
      "n",
    ],
    ["db.gas.applications.find({}, [1])", READ_MESSAGES.fields, "[1]"],
    ["db.gas.applications.find([])", READ_MESSAGES.filter, "[]"],
    [
      "db.gas.applications.find({ $gt: 4 })",
      READ_MESSAGES.notHere("$gt"),
      "$gt",
    ],
    [
      "db.gas.applications.find({ '$where': 4 })",
      "$where isn’t one of the operators you can use",
      "'$where'",
    ],
    [
      "db.gas.applications.find({ code: { $and: [] } })",
      READ_MESSAGES.notAnOp("$and"),
      "$and",
    ],
    [
      "db.gas.applications.find({ code: { big: 1 } })",
      READ_MESSAGES.notAnOp("big"),
      "big",
    ],
    [
      "db.gas.applications.find({ code: { $in: 'a' } })",
      READ_MESSAGES.inList("$in"),
      "$in",
    ],
    [
      "db.gas.applications.find({ code: { $nin: [] } })",
      READ_MESSAGES.inList("$nin"),
      "$nin",
    ],
    [
      "db.gas.applications.find({ code: ['a'] })",
      READ_MESSAGES.list("code"),
      "['a']",
    ],
    [
      "db.gas.applications.find({ code: { $exists: 2 } })",
      READ_MESSAGES.exists,
      "2",
    ],
    [
      "db.gas.applications.find({ code: { $regex: 4 } })",
      READ_MESSAGES.regex,
      "4",
    ],
    [
      "db.gas.applications.find({ code: { $options: 'i' } })",
      READ_MESSAGES.options,
      "$options",
    ],
    [
      "db.gas.applications.find({ code: { $regex: /a/i, $options: 'i' } })",
      READ_MESSAGES.flagsTwice,
      "$options",
    ],
    [
      "db.gas.applications.find({ code: { $regex: 'a', $options: 1 } })",
      READ_MESSAGES.optionsText,
      "1",
    ],
    ["db.gas.applications.find({ code: { $not: 4 } })", READ_MESSAGES.not, "4"],
    [
      "db.gas.applications.find({ code: /(?=a)/ })",
      "This pattern uses a look-ahead, which isn’t supported",
      "/(?=a)/",
    ],
    [
      "db.gas.applications.find({ code: /a/g })",
      "Patterns take the flags i, m, s and u, each once",
      "/a/g",
    ],
    [
      `db.gas.applications.find({ code: { $regex: '${"a".repeat(65)}' } })`,
      "Keep the pattern to at most 64 characters",
      `'${"a".repeat(65)}'`,
    ],
    [
      `db.gas.applications.find({ '${AREA}': { $gt: null } })`,
      READ_MESSAGES.compared,
      "null",
    ],
    [
      "db.gas.applications.find({ createdAt: ISODate('2026-02-30') })",
      READ_MESSAGES.date,
      "'2026-02-30'",
    ],
    [
      "db.cw.cases.find({ createdAt: { $gte: '2026-10-01' } })",
      READ_MESSAGES.dateStored("createdAt"),
      "'2026-10-01'",
    ],
    [
      "db.gas.events.find({ publicationDate: { $in: ['2026-10-01'] } })",
      READ_MESSAGES.dateStored("publicationDate"),
      "'2026-10-01'",
    ],
    [
      "db.gas.events.find({ service: 'Caseworking' })",
      READ_MESSAGES.service,
      "'Caseworking'",
    ],
    [
      "db.gas.events.find({ box: 'sideways' })",
      READ_MESSAGES.box,
      "'sideways'",
    ],
    [
      `db.gas.applications.find({ '${NAME}': '${"x".repeat(201)}' })`,
      READ_MESSAGES.valueLength(NAME),
      `'${"x".repeat(201)}'`,
    ],
    [
      `db.gas.applications.find({ code: { $in: [${"'a',".repeat(51)}] } })`,
      READ_MESSAGES.values,
      "'a'",
    ],
    [
      "db.gas.applications.find({ $or: {} })",
      READ_MESSAGES.logic("$or"),
      "$or",
    ],
    [
      "db.gas.applications.find({ $or: [{}] })",
      READ_MESSAGES.emptyFilter,
      "{}",
    ],
    [
      "db.gas.applications.find().sort({ createdAt: -1, clientRef: 1 })",
      READ_MESSAGES.sortOne,
      "{ createdAt: -1, clientRef: 1 }",
    ],
    [
      "db.gas.applications.find().sort({ createdAt: 'desc' })",
      READ_MESSAGES.sortWay,
      "'desc'",
    ],
    ["db.gas.applications.find().limit(0)", READ_MESSAGES.limit, "0"],
    ["db.gas.applications.find().limit(2.5)", READ_MESSAGES.limit, "2.5"],
    ["db.gas.applications.find({}, {}, {})", READ_MESSAGES.find, "{}"],
    [
      "db.gas.payments.countDocuments().limit(3)",
      READ_MESSAGES.ends("countDocuments"),
      "limit",
    ],
    [
      "db.gas.payments.countDocuments({}, {})",
      READ_MESSAGES.countDocuments,
      "{}",
    ],
    ["db.gas.payments.distinct()", READ_MESSAGES.distinct, "distinct"],
    [
      "db.gas.payments.distinct(sbi)",
      "A value goes here: 'text', a number, /pattern/i, true, ObjectId('…'), or { … }",
      "sbi",
    ],
    ["db.gas.payments.distinct(1)", READ_MESSAGES.distinct, "1"],
    ["db.gas.agreements.aggregate([])", READ_MESSAGES.aggregate, "[]"],
    ["db.gas.agreements.aggregate({})", READ_MESSAGES.aggregate, "{}"],
    [
      "db.gas.agreements.aggregate([{ $match: {} }]).limit(3)",
      READ_MESSAGES.afterFind("limit"),
      "limit",
    ],
    [
      "db.gas.agreements.aggregate([{ $match: {}, $limit: 1 }])",
      READ_MESSAGES.stage,
      "{ $match: {}, $limit: 1 }",
    ],
    [
      "db.gas.agreements.aggregate([{ $in: [] }])",
      READ_MESSAGES.stageNotAllowed("$in"),
      "$in",
    ],
    [
      "db.gas.agreements.aggregate([{ '$lookup': {} }])",
      "$lookup isn’t one of the operators you can use",
      "'$lookup'",
    ],
    [
      "db.gas.agreements.aggregate([{ $limit: 1 }, { $match: {} }])",
      READ_MESSAGES.order,
      "$match",
    ],
    [
      "db.gas.agreements.aggregate([{ $group: { _id: '$state' } }, { $project: { state: 1 } }])",
      READ_MESSAGES.order,
      "$project",
    ],
    [
      "db.gas.agreements.aggregate([{ $group: { n: { $sum: 1 } } }])",
      READ_MESSAGES.groupId,
      "$group",
    ],
    [
      "db.gas.agreements.aggregate([{ $group: { _id: 'state' } }])",
      READ_MESSAGES.ref("_id"),
      "'state'",
    ],
    ["db.gas.agreements.aggregate([{ $group: 1 }])", READ_MESSAGES.group, "1"],
    [
      "db.gas.agreements.aggregate([{ $group: { _id: '$state', n: { $gt: '$totalAmountPence' } } }])",
      READ_MESSAGES.work("n"),
      "n",
    ],
    [
      "db.gas.agreements.aggregate([{ $group: { _id: '$state', n: { $sum: 2 } } }])",
      READ_MESSAGES.sumOne,
      "2",
    ],
    [
      "db.gas.agreements.aggregate([{ $group: { _id: '$state', n: { $count: 1 } } }])",
      READ_MESSAGES.count,
      "1",
    ],
    [
      "db.gas.agreements.aggregate([{ $group: { _id: '$state' } }, { $sort: { agreementNumber: 1 } }])",
      READ_MESSAGES.sortGroups,
      "agreementNumber",
    ],
    [
      "db.gas.agreements.aggregate([{ $limit: 'x' }])",
      READ_MESSAGES.stageLimit,
      "'x'",
    ],
    [
      `db.gas.agreements.find({}, { ${"x".repeat(65)}: '$state' })`,
      READ_MESSAGES.name,
      "x".repeat(65),
    ],
    [
      "db.gas.agreements.find({}, { '': '$state' })",
      READ_MESSAGES.emptyName,
      "''",
    ],
    [
      "db.gas.agreements.find({}, { 'a..b': '$state' })",
      READ_MESSAGES.emptyName,
      "'a..b'",
    ],
    [
      "db.gas.agreements.find({}, { 'a.$b': '$state' })",
      READ_MESSAGES.dollarName("a.$b"),
      "'a.$b'",
    ],
    [
      "db.gas.agreements.aggregate([{ $group: { _id: '$state', '': { $sum: 1 } } }])",
      READ_MESSAGES.emptyName,
      "''",
    ],
    [
      `db.gas.agreements.find({}, { ${Array.from({ length: 21 }, (_, n) => `c${n}: '$state'`).join(", ")} })`,
      READ_MESSAGES.columns,
      "c20",
    ],
    [
      "db.gas.agreements.find({}, { agreementNumber: 1, state: 1, totalAmountPence: 1, a: '$state', b: '$state' }).limit(5000)",
      READ_MESSAGES.cells(5, 5000),
      "5000",
    ],
  ])("refuses %s", (text, message, at) => {
    expect(pointed(text)).toEqual([message, at]);
  });

  it("refuses more than 30 conditions", () => {
    const tests = Array.from({ length: 31 }, (_, n) => `{ code: '${n}' }`);

    expect(
      pointed(`db.gas.applications.find({ $or: [${tests.join(", ")}] })`),
    ).toEqual([READ_MESSAGES.tests, "'30'"]);
  });

  describe("what a document is", () => {
    const shapeOf = (text) => readOf(text).shape;

    it.each([
      ["db.gas.applications.find()", { whole: true, id: true }],
      ["db.gas.applications.find({}, {})", { whole: true, id: true }],
      ["db.gas.applications.find({}, { _id: 0 })", { whole: true, id: false }],
      [
        "db.gas.applications.find({}, { _id: 0, clientRef: 1 })",
        { whole: false, id: false },
      ],
      [
        "db.gas.applications.find({}, { clientRef: 1 })",
        { whole: false, id: true },
      ],
      [
        "db.gas.applications.aggregate([{ $project: { clientRef: 1 } }])",
        { whole: false, id: true },
      ],
      [
        "db.gas.applications.aggregate([{ $match: { code: 'x' } }])",
        { whole: true, id: true },
      ],
    ])("reads %s as %j", (text, shape) => {
      expect(shapeOf(text)).toEqual(shape);
    });
  });

  describe("where each column was written", () => {
    it("keeps each column's value, in the columns' order, _id first", () => {
      const text =
        "db.gas.applications.find({}, { clientRef: 1, n: { $size: '$phases.answers.parcels' }, _id: 1 })";
      const { query, spans } = readOf(text);
      const written = spans.columns.map(({ at, end }) => text.slice(at, end));

      expect(query.columns.map(({ path }) => path)).toEqual([
        "_id",
        "clientRef",
        "phases.answers.parcels",
      ]);
      expect(written).toEqual([
        "1",
        "1",
        "{ $size: '$phases.answers.parcels' }",
      ]);
    });
  });
});
