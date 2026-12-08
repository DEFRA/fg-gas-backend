import { describe, expect, it } from "vitest";
import {
  defaultParameterValues,
  wordRequirement,
  resolveParameterValues,
  wordParameterValues,
} from "./word-requirement.js";

const paragraph = (text) => [{ component: "paragraph", text }];
const templateWith = (text, parameters) => ({
  components: paragraph(text),
  parameters,
});
const required = (type, label, extra = {}) => ({
  type,
  label,
  required: true,
  ...extra,
});
const optional = (type, label, extra = {}) => ({
  ...required(type, label, extra),
  required: false,
});
const refused = (key, problem, extra) =>
  expect.objectContaining({ key, problem, ...extra });
const choice = (value, label) => ({ value, label, text: value });
const multiselect = (label, options) =>
  required("multiselect", label, { lastSeparator: " and ", options });

const timing = {
  type: "select",
  label: "Timing",
  options: [
    {
      value: "within",
      label: "Within a period",
      text: "within {{days}} days",
      parameters: { days: required("number", "Days", { defaultValue: 30 }) },
    },
    {
      value: "before",
      label: "Before a date",
      text: "before {{date}}",
      parameters: { date: required("dayMonth", "Date") },
    },
    choice("promptly", "Promptly"),
  ],
};

const keepStockOff = templateWith("Keep stock off{{until}}.", {
  until: optional("date", "Until", { prefix: " until ", suffix: " inclusive" }),
});
const cutHedges = templateWith("Cut hedges {{timing}}.", { timing });
const byDate = templateWith("By {{date}}", { date: required("date", "Date") });
const optionalSite = { site: optional("text", "Site") };

describe("wordRequirement", () => {
  it("words a complete requirement from its values", () => {
    expect(
      wordRequirement(
        templateWith("Fence {{length}} of {{site}}.", {
          length: required("number", "Length", { suffix: " m" }),
          site: required("text", "Site"),
        }),
        { length: 120, site: "North field" },
      ),
    ).toEqual({
      parameterValues: { length: 120, site: "North field" },
      errors: [],
      missing: [],
      status: "complete",
      text: "Fence 120 m of North field.",
      components: paragraph("Fence 120 m of North field."),
    });
  });

  it.each([
    {
      name: "adds a prefix and suffix around a value that is present",
      template: keepStockOff,
      values: { until: "2027-04-01" },
      text: "Keep stock off until 1 April 2027 inclusive.",
    },
    {
      name: "adds no prefix or suffix around a value that is absent",
      template: keepStockOff,
      values: {},
      text: "Keep stock off.",
    },
    {
      name: "collapses runs of spaces left by an empty value, keeping line breaks",
      template: templateWith("Graze {{note}} lightly.\n  Rest in winter.", {
        note: optional("text", "Note"),
      }),
      values: {},
      text: "Graze lightly.\nRest in winter.",
    },
    {
      name: "keeps the line breaks in a textarea value",
      template: templateWith("{{notes}}", {
        notes: required("textarea", "Notes"),
      }),
      values: { notes: "  First   line\r\nSecond line  " },
      text: "First line\nSecond line",
    },
    {
      name: "never interpolates a value again",
      template: templateWith("{{first}} / {{second}}", {
        first: required("text", "First"),
        second: required("text", "Second"),
      }),
      values: { first: "{second}", second: "x" },
      text: "{second} / x",
    },
    {
      name: "words a chosen option with its nested values",
      template: cutHedges,
      values: { timing: "before", date: { day: 1, month: 3 } },
      text: "Cut hedges before 1 March.",
    },
    {
      name: "words a chosen option without nested values",
      template: cutHedges,
      values: { timing: "promptly" },
      text: "Cut hedges promptly.",
    },
  ])("$name", ({ template, values, text }) => {
    expect(wordRequirement(template, values)).toMatchObject({
      text,
      components: paragraph(text),
    });
  });

  it.each([
    {
      name: "refuses a value carrying a placeholder",
      template: templateWith("Site {{site}}", {
        site: required("text", "Site"),
      }),
      values: { site: "{{other}}" },
      errors: [refused("site", "must not contain {{ or }}", { field: "site" })],
      missing: [],
    },
    {
      name: "is incomplete while a required value is missing",
      template: byDate,
      values: { date: "" },
      parameterValues: {},
      errors: [],
      missing: [
        { key: "date", field: "date", parameter: byDate.parameters.date },
      ],
    },
    {
      name: "is incomplete with an invalid value",
      template: byDate,
      values: { date: "2027-02-30" },
      errors: [refused("date", "must be a real date")],
      missing: [],
    },
  ])(
    "$name",
    ({ template, values, parameterValues = values, errors, missing }) => {
      expect(wordRequirement(template, values)).toEqual({
        parameterValues,
        errors,
        missing,
        status: "incomplete",
        text: null,
        components: null,
      });
    },
  );

  it("requires the nested values of the chosen option only", () => {
    expect(wordRequirement(cutHedges, { timing: "within" }).missing).toEqual([
      {
        key: "days",
        field: "timing.days",
        parameter: timing.options[0].parameters.days,
      },
    ]);
  });

  it("words multiselect choices in option order", () => {
    const template = templateWith("Plant {{species}}.", {
      species: multiselect("Species", [
        choice("oak", "Oak"),
        choice("ash", "Ash"),
        choice("elm", "Elm"),
      ]),
    });

    expect(
      wordRequirement(template, { species: ["elm", "oak", "ash"] }),
    ).toMatchObject({
      parameterValues: { species: ["oak", "ash", "elm"] },
      text: "Plant oak, ash and elm.",
    });
  });
});

describe("wordParameterValues", () => {
  it("words each top-level value given as the wording does, without the words around it", () => {
    const template = templateWith(
      "Graze {{livestock}} {{timing}}{{landName}}.",
      {
        livestock: multiselect("Livestock", [
          choice("cattle", "Cattle"),
          choice("sheep", "Sheep"),
        ]),
        timing,
        landName: { type: "text", label: "Land", prefix: " on " },
      },
    );

    expect(
      wordParameterValues(template, {
        livestock: ["sheep", "cattle"],
        timing: "within",
        days: 14,
      }),
    ).toEqual([
      { key: "livestock", text: "cattle and sheep" },
      { key: "timing", text: "within 14 days" },
    ]);
  });

  it("words an option with no nested parameters and no text by its label", () => {
    const template = templateWith("Cut {{when}}.", {
      when: {
        type: "select",
        label: "When",
        options: [{ value: "late", label: "late in the year", parameters: {} }],
      },
    });

    expect(wordParameterValues(template, { when: "late" })).toEqual([
      { key: "when", text: "late in the year" },
    ]);
  });
});

describe("resolveParameterValues", () => {
  it.each([
    {
      name: "drops the nested values of an option no longer chosen",
      parameters: { timing },
      values: { timing: "before", days: 14, date: { day: 1, month: 3 } },
      resolved: { timing: "before", date: { day: 1, month: 3 } },
      errors: [],
    },
    {
      name: "refuses a key that is not a parameter",
      parameters: optionalSite,
      values: { site: "x", colour: "red" },
      resolved: { site: "x" },
      errors: [
        {
          key: "colour",
          field: "colour",
          parameter: null,
          problem: "is not a parameter of this requirement",
        },
      ],
    },
    {
      name: "does not treat an optional empty parameter as missing",
      parameters: optionalSite,
      values: { site: "   " },
      resolved: {},
      errors: [],
    },
  ])("$name", ({ parameters, values, resolved, errors }) => {
    expect(resolveParameterValues(parameters, values)).toEqual({
      values: resolved,
      errors,
      missing: [],
    });
  });
});

describe("defaultParameterValues", () => {
  it.each([
    {
      name: "answers the defaults, with those of a defaulted option's parameters",
      parameters: {
        timing: { ...timing, defaultValue: "within" },
        site: { type: "text", label: "Site", defaultValue: "Yard" },
        note: { type: "text", label: "Note", defaultValue: "" },
      },
      defaults: { timing: "within", days: 30, site: "Yard" },
    },
    {
      name: "leaves out the defaults of an option not defaulted to",
      parameters: { timing: { ...timing, defaultValue: "promptly" } },
      defaults: { timing: "promptly" },
    },
  ])("$name", ({ parameters, defaults }) => {
    expect(defaultParameterValues(parameters)).toEqual(defaults);
  });
});
