import { describe, expect, it } from "vitest";
import {
  findParameterValueProblem,
  formatParameterValue,
  isEmptyValue,
  normaliseParameterValue,
} from "./requirement-parameters.js";

const multiselect = {
  type: "multiselect",
  label: "Species",
  options: [
    { value: "oak", label: "Oak", text: "oak" },
    { value: "ash", label: "Ash", text: "ash" },
    { value: "elm", label: "Elm", text: "elm" },
  ],
};

describe("requirement parameters", () => {
  it.each([undefined, null, "", []])("treats %j as empty", (value) => {
    expect(isEmptyValue(value)).toBe(true);
  });

  it.each([0, false, " ", ["oak"]])("treats %j as present", (value) => {
    expect(isEmptyValue(value)).toBe(false);
  });

  describe("text", () => {
    const text = {
      type: "text",
      minLength: 2,
      maxLength: 5,
      pattern: "^[a-z]+$",
    };

    it("trims and normalises line endings", () => {
      expect(normaliseParameterValue(text, "  a\r\nb\rc  ")).toBe("a\nb\nc");
    });

    it.each([
      ["abc", null],
      [3, "must be text"],
      ["a", "must be 2 characters or more"],
      ["abcdef", "must be 5 characters or fewer"],
      ["AB", "is not in the expected format"],
      ["{{ab", "must not contain {{ or }}"],
      ["ab}}", "must not contain {{ or }}"],
    ])("answers %j with %j", (value, problem) => {
      expect(findParameterValueProblem(text, value)).toBe(problem);
    });
  });

  describe("number", () => {
    const number = { type: "number", min: 1, max: 10, decimalPlaces: 2 };

    it.each([
      [5.25, null],
      [1, null],
      [10, null],
      ["5", "must be a number"],
      [Number.NaN, "must be a number"],
      [0.99, "must be between 1 and 10"],
      [10.01, "must be between 1 and 10"],
      [5.125, "must have 2 decimal places or fewer"],
    ])("answers %j with %j", (value, problem) => {
      expect(findParameterValueProblem(number, value)).toBe(problem);
    });

    it.each([
      [{ min: 1, max: 50, unit: "%" }, 51, "must be between 1 and 50%"],
      [{ min: 1, max: 20, unit: "weeks" }, 0, "must be between 1 and 20 weeks"],
      [{ min: 2, unit: "cm" }, 1, "must be 2 cm or more"],
      [{ max: 5 }, 6, "must be 5 or less"],
      [{ decimalPlaces: 0 }, 1.5, "must be a whole number"],
    ])("words %j for %j as %j", (bounds, value, problem) => {
      expect(
        findParameterValueProblem({ type: "number", ...bounds }, value),
      ).toBe(problem);
    });

    it("formats as written", () => {
      expect(formatParameterValue(number, 2.5)).toBe("2.5");
    });
  });

  describe("date", () => {
    const date = { type: "date", min: "2027-01-01", max: "2027-12-31" };

    it.each([
      ["2027-06-15", null],
      ["2027-02-30", "must be a real date"],
      ["2027-6-15", "must be a real date"],
      [20270615, "must be a real date"],
      ["2026-12-31", "must be between 1 January 2027 and 31 December 2027"],
      ["2028-01-01", "must be between 1 January 2027 and 31 December 2027"],
    ])("answers %j with %j", (value, problem) => {
      expect(findParameterValueProblem(date, value)).toBe(problem);
    });

    it.each([
      [
        { min: "2027-01-01" },
        "2026-12-31",
        "must be on or after 1 January 2027",
      ],
      [
        { max: "2027-12-31" },
        "2028-01-01",
        "must be on or before 31 December 2027",
      ],
    ])("words a one-sided range %j", (bounds, value, problem) => {
      expect(
        findParameterValueProblem({ type: "date", ...bounds }, value),
      ).toBe(problem);
    });

    it("formats as a long date", () => {
      expect(formatParameterValue(date, "2027-03-05")).toBe("5 March 2027");
    });
  });

  describe("dayMonth", () => {
    const dayMonth = { type: "dayMonth" };

    it.each([
      [{ day: 29, month: 2 }, null],
      [{ day: 31, month: 12 }, null],
      [{ day: 30, month: 2 }, "must be a real date"],
      [{ day: 31, month: 4 }, "must be a real date"],
      [{ day: 1, month: 13 }, "must be a real date"],
      [{ day: 0, month: 1 }, "must be a real date"],
      [{ day: 1.5, month: 1 }, "must be a real date"],
      ["1 March", "must be a real date"],
    ])("answers %j with %j", (value, problem) => {
      expect(findParameterValueProblem(dayMonth, value)).toBe(problem);
    });

    it("keeps only the day and month", () => {
      expect(
        normaliseParameterValue(dayMonth, { day: 1, month: 3, year: 2025 }),
      ).toEqual({ day: 1, month: 3 });
    });

    it("formats as day and month", () => {
      expect(formatParameterValue(dayMonth, { day: 1, month: 3 })).toBe(
        "1 March",
      );
    });
  });

  describe("select", () => {
    const select = {
      type: "select",
      options: [
        { value: "cut", label: "Cut", text: "cut back" },
        { value: "lay", label: "Lay" },
      ],
    };

    it("refuses a value that is not an option", () => {
      expect(findParameterValueProblem(select, "burn")).toBe(
        "must be one of the options",
      );
    });

    it("formats as the option text, or its label without one", () => {
      expect(formatParameterValue(select, "cut")).toBe("cut back");
      expect(formatParameterValue(select, "lay")).toBe("Lay");
    });
  });

  describe("multiselect", () => {
    it("orders a selection by option order", () => {
      expect(normaliseParameterValue(multiselect, ["elm", "oak"])).toEqual([
        "oak",
        "elm",
      ]);
    });

    it.each([
      [["oak"], {}, null],
      ["oak", {}, "must be a selection of the options"],
      [["oak", "oak"], {}, "must be a selection of the options"],
      [["pine"], {}, "must be a selection of the options"],
      [["oak"], { minSelected: 2 }, "must have 2 or more selected"],
      [["oak", "ash"], { maxSelected: 1 }, "must have 1 or fewer selected"],
    ])("answers %j under %j with %j", (value, limits, problem) => {
      expect(
        findParameterValueProblem({ ...multiselect, ...limits }, value),
      ).toBe(problem);
    });

    it.each([
      [{}, ["oak", "ash"], "oak and ash"],
      [{}, ["oak", "ash", "elm"], "oak, ash and elm"],
      [{ separator: "/" }, ["oak", "ash", "elm"], "oak/ash/elm"],
      [
        { separator: "; ", lastSeparator: " and " },
        ["oak", "ash", "elm"],
        "oak; ash and elm",
      ],
      [{ lastSeparator: " and " }, ["oak"], "oak"],
    ])("joins with separators %j: %j as %j", (separators, values, text) => {
      expect(
        formatParameterValue({ ...multiselect, ...separators }, values),
      ).toBe(text);
    });
  });
});
