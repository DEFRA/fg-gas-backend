import { describe, expect, it } from "vitest";
import { validateRequirementsDefinition } from "./validate-requirements-definition.js";

const template = (overrides = {}) => ({
  code: "HEDGE_CUT",
  category: "LAND",
  title: "Hedge cutting",
  order: 1,
  scope: { level: "agreement" },
  mandatory: false,
  includedByDefault: true,
  components: [
    { component: "paragraph", text: "Do not cut hedges before {{date}}." },
  ],
  parameters: { date: { type: "date", label: "Earliest date" } },
  ...overrides,
});

const definitionWith = (templates, overrides = {}) => ({
  code: "example-grant",
  schemaVersion: 1,
  categories: [{ code: "LAND", label: "Land management", order: 1 }],
  templates,
  configVersion: "1.0.0",
  ...overrides,
});

const withTemplate = (overrides) => definitionWith([template(overrides)]);

const withComponents = (components) =>
  withTemplate({ components, parameters: {} });

const withParameter = (parameter) =>
  withTemplate({ parameters: { date: parameter } });

const withOption = (option) =>
  withTemplate({
    components: [{ component: "paragraph", text: "Graze {{method}}." }],
    parameters: {
      method: {
        type: "select",
        label: "Method",
        options: [{ value: "a", label: "A", ...option }],
      },
    },
  });

const days = { type: "number", label: "Days" };

const nestingDays = {
  type: "select",
  label: "Method",
  options: [
    {
      value: "a",
      label: "A",
      text: "within {{days}}",
      parameters: { days },
    },
  ],
};

const species = (bounds) => ({
  type: "multiselect",
  label: "Species",
  ...bounds,
  options: [
    { value: "a", label: "A", text: "a" },
    { value: "b", label: "B", text: "b" },
  ],
});

const invalid = (message) =>
  expect.objectContaining({
    message: expect.stringMatching(message),
    output: expect.objectContaining({ statusCode: 500 }),
  });

describe("validateRequirementsDefinition", () => {
  it("returns the definition with defaults and keeps its config version", () => {
    expect(validateRequirementsDefinition(withTemplate())).toEqual(
      withTemplate({
        allowMultiple: false,
        parameters: {
          date: { type: "date", label: "Earliest date", required: true },
        },
      }),
    );
  });

  it.each([
    {
      name: "every parameter type and nested select parameters",
      definition: withTemplate({
        components: [
          {
            component: "paragraph",
            text: "{{a}} {{b}} {{c}} {{d}} {{e}} {{f}} {{g}}",
          },
        ],
        parameters: {
          a: { type: "text", label: "A" },
          b: { type: "textarea", label: "B" },
          c: {
            type: "number",
            label: "C",
            decimalPlaces: 2,
            defaultValue: 1.5,
          },
          d: { type: "date", label: "D", min: "2027-01-01" },
          e: {
            type: "dayMonth",
            label: "E",
            defaultValue: { day: 29, month: 2 },
          },
          f: {
            type: "select",
            label: "F",
            options: [
              {
                value: "within",
                label: "Within",
                text: "within {{days}} days",
                parameters: { days },
              },
              { value: "never", label: "Never" },
            ],
          },
          g: {
            type: "multiselect",
            label: "G",
            options: [{ value: "x", label: "X", text: "x" }],
          },
        },
      }),
    },
    {
      name: "a non-editable template without parameters",
      definition: withTemplate({
        editable: false,
        components: [{ component: "paragraph", text: "Fixed." }],
        parameters: {},
      }),
    },
    {
      name: "a reference code of 40 characters",
      definition: withTemplate({ referenceCode: "R".repeat(40) }),
    },
    {
      name: "selection bounds a value can meet",
      definition: withParameter(species({ minSelected: 1, maxSelected: 2 })),
    },
    {
      name: "a pattern and length bounds a value can meet",
      definition: withParameter({
        type: "text",
        label: "Site",
        pattern: "^[A-Z]{2}\\d+$",
        minLength: 3,
        maxLength: 3,
      }),
    },
    {
      name: "a comment for each change, or none",
      definition: definitionWith([template()], {
        comments: {
          edit: { label: "Explain this change", mandatory: true },
          add: {
            label: "Explain this change",
            helpText: "You must include an explanation for auditing purposes.",
            mandatory: true,
          },
          split: { label: "Comment", helpText: null, mandatory: false },
          remove: null,
        },
      }),
    },
  ])("accepts $name", ({ definition }) => {
    expect(() => validateRequirementsDefinition(definition)).not.toThrow();
  });

  it.each([
    { label: "Comment" },
    { label: "", mandatory: true },
    { label: "Comment", mandatory: true, classes: "govuk-label--s" },
  ])("refuses the comment %j", (comment) => {
    expect(() =>
      validateRequirementsDefinition(
        definitionWith([template()], { comments: { edit: comment } }),
      ),
    ).toThrow(/Invalid requirements definition/);
  });

  it("refuses a comment for no kind of change", () => {
    expect(() =>
      validateRequirementsDefinition(
        definitionWith([template()], {
          comments: { approve: { label: "Comment", mandatory: false } },
        }),
      ),
    ).toThrow(/Invalid requirements definition/);
  });

  it.each([
    {
      name: "a definition that does not match the schema",
      definition: { code: "broken", schemaVersion: 2 },
      message: /Invalid requirements definition "broken"/,
    },
    {
      name: "a template whose components are missing",
      definition: withTemplate({ components: undefined }),
      message: /components/,
    },
    {
      name: "a template whose components are empty",
      definition: withTemplate({ components: [] }),
      message: /components/,
    },
    ...["form", "button", "checkboxes"].map((component) => ({
      name: `the ${component} component`,
      definition: withComponents([{ component }]),
      message:
        /templates\[0\]\.components\[0\] must be one of the read-only components/,
    })),
    {
      name: "a forbidden component nested in a container",
      definition: withComponents([
        { component: "container", items: [{ component: "button" }] },
      ]),
      message:
        /components\[0\]\.items\[0\] must be one of the read-only components/,
    },
    {
      name: "raw html",
      definition: withComponents([
        { component: "paragraph", html: "<b>x</b>" },
      ]),
      message: /components\.0\.html is not allowed/,
    },
    {
      name: "an event handler",
      definition: withComponents([
        { component: "paragraph", text: "x", onclick: "y" },
      ]),
      message: /components\.0\.onclick is not allowed/,
    },
    {
      name: "a template in an unknown category",
      definition: withTemplate({ category: "WATER" }),
      message:
        /"templates\[0\]\.category" \("WATER"\) does not match any category/,
    },
    {
      name: "a template that allows multiple and is mandatory",
      definition: withTemplate({ allowMultiple: true, mandatory: true }),
      message: /allows multiple, so must not be mandatory/,
    },
    {
      name: "a mandatory template not included by default",
      definition: withTemplate({ mandatory: true, includedByDefault: false }),
      message: /is mandatory, so must be included by default/,
    },
    {
      name: "a non-editable template with parameters",
      definition: withTemplate({ editable: false }),
      message: /is not editable, so must have no parameters/,
    },
    {
      name: "a placeholder that is not a parameter",
      definition: withTemplate({ parameters: {} }),
      message: /uses \{\{date\}\}, which is not a parameter/,
    },
    {
      name: "a parameter the components never use",
      definition: withTemplate({
        parameters: {
          date: { type: "date", label: "Earliest date" },
          spare: { type: "text", label: "Spare" },
        },
      }),
      message: /never uses the parameter "spare"/,
    },
    {
      name: "an option whose text names a parameter it does not have",
      definition: withOption({
        text: "within {{days}} and {{weeks}}",
        parameters: { days },
      }),
      message: /options\[0\]" uses \{\{weeks\}\}, which is not a parameter/,
    },
    {
      name: "an option parameter its text never uses",
      definition: withOption({ text: "promptly", parameters: { days } }),
      message: /options\[0\]" never uses the parameter "days"/,
    },
    {
      name: "an option with parameters but no text to word them in",
      definition: withOption({ parameters: { days } }),
      message: /options\[0\]" never uses the parameter "days"/,
    },
    {
      name: "a nested key that a top-level parameter already names",
      definition: withTemplate({
        components: [{ component: "paragraph", text: "{{method}} {{days}}" }],
        parameters: { days, method: nestingDays },
      }),
      message:
        /"templates\[0\]\.parameters\.method" nests "days", which "days" already names/,
    },
    {
      name: "a nested key that another select already nests",
      definition: withTemplate({
        components: [{ component: "paragraph", text: "{{first}} {{second}}" }],
        parameters: { first: nestingDays, second: nestingDays },
      }),
      message: /parameters\.second" nests "days", which "first" already names/,
    },
    {
      name: "a condition that is not valid JSONata",
      definition: withTemplate({ condition: "jsonata:subject.(" }),
      message: /"templates\[0\]\.condition" is not a valid expression/,
    },
    {
      name: "a subject label that is not valid JSONata",
      definition: definitionWith([template()], {
        subjectLabels: { action: "jsonata:$join([" },
      }),
      message: /"subjectLabels\.action" is not a valid expression/,
    },
    {
      name: "a subject location that is not valid JSONata",
      definition: definitionWith([template()], {
        subjectLocations: { item: { location: "jsonata:$join([" } },
      }),
      message: /"subjectLocations\.item\.location" is not a valid expression/,
    },
    {
      name: "a subject noun without its plural",
      definition: definitionWith([template()], {
        subjectLocations: {
          action: { location: "jsonata:subject.id", noun: { one: "parcel" } },
        },
      }),
      message: /other/,
    },
    {
      name: "a template description over 150 characters",
      definition: withTemplate({ description: "x".repeat(151) }),
      message: /description/,
    },
    {
      name: "an agreement-wide template that matches subjects",
      definition: withTemplate({
        scope: { level: "agreement", match: { codes: ["CH1"] } },
      }),
      message: /must not match subjects for an agreement-wide template/,
    },
    {
      name: "a reference code longer than 40 characters",
      definition: withTemplate({ referenceCode: "R".repeat(41) }),
      message: /referenceCode/,
    },
    ...[
      ["dayMonth", { day: 31, month: 4 }, /must be a real date/],
      ["date", "2027-02-30", /must be a real date/],
      ["number", "ten", /must be a number/],
    ].map(([type, defaultValue, message]) => ({
      name: `a ${type} parameter with an invalid default`,
      definition: withParameter({ type, label: "Value", defaultValue }),
      message,
    })),
    {
      name: "an invalid default on a nested option parameter",
      definition: withOption({
        text: "within {{days}}",
        parameters: { days: { ...days, max: 30, defaultValue: 31 } },
      }),
      message:
        /options\[0\]\.parameters\.days\.defaultValue" must be 30 or less/,
    },
    {
      name: "a pattern that does not compile",
      definition: withParameter({ type: "text", label: "Site", pattern: "[" }),
      message: /parameters\.date\.pattern" is not a valid pattern/,
    },
    {
      name: "a pattern that does not compile, with a default",
      definition: withParameter({
        type: "text",
        label: "Site",
        pattern: "[",
        defaultValue: "north",
      }),
      message: /parameters\.date\.pattern" is not a valid pattern/,
    },
    {
      name: "a number min above its max",
      definition: withParameter({
        type: "number",
        label: "Metres",
        min: 10,
        max: 5,
      }),
      message: /parameters\.date\.min" is above its max/,
    },
    {
      name: "a date min above its max",
      definition: withParameter({
        type: "date",
        label: "From",
        min: "2027-06-01",
        max: "2027-01-01",
      }),
      message: /parameters\.date\.min" is above its max/,
    },
    {
      name: "a minLength above its maxLength",
      definition: withParameter({
        type: "textarea",
        label: "Notes",
        minLength: 20,
        maxLength: 10,
      }),
      message: /parameters\.date\.minLength" is above its maxLength/,
    },
    {
      name: "a minSelected above its maxSelected",
      definition: withParameter(species({ minSelected: 2, maxSelected: 1 })),
      message: /parameters\.date\.minSelected" is above its maxSelected/,
    },
    {
      name: "a minSelected above the options it has",
      definition: withParameter(species({ minSelected: 3 })),
      message: /parameters\.date\.minSelected" is above the 2 options it has/,
    },
    {
      name: "a maxSelected above the options it has",
      definition: withParameter(species({ maxSelected: 3 })),
      message: /parameters\.date\.maxSelected" is above the 2 options it has/,
    },
    {
      name: "bounds no value can meet on a nested option parameter",
      definition: withOption({
        text: "within {{days}}",
        parameters: { days: { ...days, min: 30, max: 7 } },
      }),
      message: /options\[0\]\.parameters\.days\.min" is above its max/,
    },
  ])("refuses $name", ({ definition, message }) => {
    expect(() => validateRequirementsDefinition(definition)).toThrow(
      invalid(message),
    );
  });
});
