import { describe, expect, it } from "vitest";
import { wordFieldErrors } from "./word-field-errors.js";

const TREES = { one: "tree", other: "trees" };

const REQUIREMENT_PAGE = { requirement: { subjectNoun: TREES } };

const ADD_PAGE = { template: { subjectNoun: TREES } };

const wordOne = (error, page = REQUIREMENT_PAGE) =>
  wordFieldErrors([error], page)[0].message;

describe("wordFieldErrors", () => {
  it.each([
    [{ type: "text", label: "A name" }, "Enter a name"],
    [{ type: "text", label: "SSSI unit" }, "Enter SSSI unit"],
    [{ type: "number", label: "Metres" }, "Enter metres"],
    [{ type: "select", label: "Working method" }, "Select working method"],
    [
      { type: "multiselect", label: "Features" },
      "Select at least one features",
    ],
    [
      { type: "multiselect", label: "Features", minSelected: 0 },
      "Select at least one features",
    ],
    [
      { type: "multiselect", label: "Features", minSelected: 3 },
      "Select at least 3 features",
    ],
  ])("asks for a missing %j as %j", (parameter, message) => {
    expect(wordOne({ field: "f", problem: "missing", ...parameter })).toBe(
      message,
    );
  });

  it.each([
    [
      { field: "metres", label: "Metres", reason: "must be a whole number" },
      "Metres must be a whole number",
    ],
    [
      { field: "colour", reason: "is not a parameter of this requirement" },
      '"colour" is not a parameter of this requirement',
    ],
  ])("words a refused value %j as %j", (error, message) => {
    expect(wordOne({ problem: "invalid", ...error })).toBe(message);
  });

  it.each([
    [
      { problem: "tooLong", maxLength: 500 },
      "Reason must be 500 characters or fewer",
    ],
    [{ problem: "required" }, "Enter a reason"],
  ])("words %j as %j", (error, message) => {
    expect(wordOne({ field: "x", ...error })).toBe(message);
  });

  it.each([
    [
      { problem: "alreadyApplies", scopeLevel: "action" },
      "This requirement already applies to some of the selected trees",
    ],
    [
      { problem: "chooseSubjects", scopeLevel: "item" },
      "Select the trees this requirement applies to",
    ],
    [
      { problem: "subjectsForAgreementWide" },
      "This requirement covers the whole agreement, so do not select trees",
    ],
  ])(
    "words %j for the template being added, as the grant names its subjects",
    (error, message) => {
      expect(wordOne({ field: "subjectRefs", ...error }, ADD_PAGE)).toBe(
        message,
      );
    },
  );

  it.each([
    ["chooseSubjectsToRemove", "Select the trees to remove it from"],
    ["keepSomeSubjects", "Leave at least one tree on the original requirement"],
    ["chooseSubjectsToSplit", "Select the trees that need different values"],
    [
      "unchangedValues",
      "Change at least one value for the trees you split off",
    ],
  ])(
    "names the requirement's subjects in %s as the grant does",
    (problem, message) => {
      expect(wordOne({ field: "subjectRefs", problem })).toBe(message);
    },
  );

  it("answers only each field and its sentence, in order", () => {
    expect(
      wordFieldErrors(
        [
          {
            field: "subjectRefs",
            problem: "chooseSubjects",
            scopeLevel: "action",
          },
          { field: "note", problem: "tooLong", maxLength: 500 },
        ],
        ADD_PAGE,
      ),
    ).toEqual([
      {
        field: "subjectRefs",
        message: "Select the trees this requirement applies to",
      },
      {
        field: "note",
        message: "Reason must be 500 characters or fewer",
      },
    ]);
  });
});
