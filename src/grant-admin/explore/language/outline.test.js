import { describe, expect, it } from "vitest";
import { lex } from "./lex.js";
import { outlineProblem } from "./outline.js";

const SOURCES = [
  "gas.applications",
  "gas.grants",
  "gas.events",
  "gas.agreements",
  "gas.payments",
  "cw.cases",
  "cw.workflows",
];

const problemOf = (text) => outlineProblem(text, lex(text), SOURCES);

describe("outlineProblem", () => {
  it.each([
    ["db.gas.applications.find({ # })", "“#” isn’t part of a query", "#"],
    [
      "db.gas.applications.find({ business: 'hill })",
      "This text isn’t closed: add '",
      "'hill })",
    ],
    [
      'db.gas.applications.find({ business: "hill })',
      'This text isn’t closed: add "',
      '"hill })',
    ],
    [
      "db.gas.applications.find({ business: /hill })",
      "This pattern isn’t closed: add /",
      "/hill })",
    ],
    ["db.gas.applications.find({ a: 1 }))", "This ) closes nothing", "))"],
    ["db.gas.applications.find({ a: [1 })", "This } closes nothing", "}"],
    ["db.gas.applications.find({ a: 1 ", "This { isn’t closed: add }", "{ a"],
    ["db.gas.applications.find({ a: 1 }", "This ( isn’t closed: add )", "({"],
    ["db.gas.applications.find({ a: { b: 1 })", "This ) closes nothing", ")"],
    [
      "applications.find()",
      "Start with db. and what to look in: db.gas.applications.find({ … })",
      "applications",
    ],
    ["db applications.find()", "Add . after db", "applications"],
    [
      "'db'.applications.find()",
      "Start with db. and what to look in: db.gas.applications.find({ … })",
      "'db'",
    ],
    [
      "/db/.applications.find()",
      "Start with db. and what to look in: db.gas.applications.find({ … })",
      "/db/",
    ],
    [
      "db.users.find()",
      "db.gas.applications, gas.grants, gas.events, gas.agreements, gas.payments, cw.cases or cw.workflows",
      "users",
    ],
    [
      "db.applications.find()",
      "db.gas.applications, gas.grants, gas.events, gas.agreements, gas.payments, cw.cases or cw.workflows",
      "applications",
    ],
    [
      "db.gas.cases.find()",
      "db.gas.applications, gas.grants, gas.events, gas.agreements, gas.payments, cw.cases or cw.workflows",
      "cases",
    ],
    [
      "db.gas.find()",
      "db.gas.applications, gas.grants, gas.events, gas.agreements, gas.payments, cw.cases or cw.workflows",
      "find",
    ],
    [
      "db.gas applications.find()",
      "db.gas.applications, gas.grants, gas.events, gas.agreements, gas.payments, cw.cases or cw.workflows",
      "applications",
    ],
    [
      "db.gas.'applications'.find()",
      "db.gas.applications, gas.grants, gas.events, gas.agreements, gas.payments, cw.cases or cw.workflows",
      "'applications'",
    ],
    [
      "db.cw.cases.findOne({})",
      "A method goes here: find, aggregate, countDocuments or distinct",
      "findOne",
    ],
    ["db.cw.cases.find({}).skip(5)", "Then .sort({ … }) or .limit(…)", "skip"],
    [
      "db.cw.cases.constructor()",
      "A method goes here: find, aggregate, countDocuments or distinct",
      "constructor",
    ],
    [
      "db.gas.applications.find({ area: { $where: 1 } })",
      "$where isn’t one of the operators you can use",
      "$where",
    ],
    [
      "db.gas.events.aggregate([{ $lookup: {} }])",
      "$lookup isn’t one of the operators you can use",
      "$lookup",
    ],
  ])("refuses %j: %s", (text, message, at) => {
    const problem = problemOf(text);
    const start = at === "))" ? text.length - 1 : text.indexOf(at);

    expect(problem).toMatchObject({ message, at: start });
  });

  it("points past the end when something is missing", () => {
    expect(problemOf("db.cw.cases")).toEqual({
      message:
        "Add a method: .find(…), .aggregate(…), .countDocuments(…) or .distinct(…)",
      at: 11,
      end: 12,
    });
    expect(problemOf("db.cw")).toEqual({
      message:
        "db.gas.applications, gas.grants, gas.events, gas.agreements, gas.payments, cw.cases or cw.workflows",
      at: 5,
      end: 6,
    });
    expect(problemOf("db.cw.")).toEqual({
      message:
        "db.gas.applications, gas.grants, gas.events, gas.agreements, gas.payments, cw.cases or cw.workflows",
      at: 6,
      end: 7,
    });
    expect(problemOf("db")).toEqual({
      message: "Add . after db",
      at: 2,
      end: 3,
    });
    expect(problemOf("db.")).toMatchObject({ at: 3, end: 4 });
  });

  it("asks for a query when there is none, comments aside", () => {
    expect(problemOf(" // nothing")).toMatchObject({
      message:
        "Start with db. and what to look in: db.gas.applications.find({ … })",
    });
  });

  it("lists the sources it is given, in their order", () => {
    expect(
      outlineProblem("db.x.find()", lex("db.x.find()"), [
        "cw.cases",
        "gas.events",
      ]),
    ).toMatchObject({ message: "db.cw.cases or gas.events" });
  });

  it("names a source only by its whole name", () => {
    expect(
      outlineProblem("db.cw.events.find()", lex("db.cw.events.find()"), [
        "cw.cases",
        "gas.events",
      ]),
    ).toMatchObject({ message: "db.cw.cases or gas.events", at: 6 });
  });

  it("accepts $options, which the editor doesn't know yet", () => {
    expect(
      problemOf(
        "db.gas.applications.find({ b: { $regex: 'h', $options: 'i' } })",
      ),
    ).toBeNull();
  });

  it("finds nothing wrong with a well-formed query", () => {
    expect(
      problemOf(
        "db.cw.cases.find({ status: 'In review' }, { ref: 1 }).sort({ created: -1 }).limit(5);",
      ),
    ).toBeNull();
  });
});
