import { describe, expect, it } from "vitest";
import { Requirement } from "../requirement.js";
import { RequirementsDefinition } from "./requirements-definition.js";

const paragraph = (text) => [{ component: "paragraph", text }];

const template = (overrides = {}) => ({
  code: "GENERAL",
  category: "GENERAL",
  title: "General conditions",
  order: 1,
  scope: { level: "agreement" },
  mandatory: false,
  includedByDefault: true,
  components: paragraph("Keep records."),
  ...overrides,
});

const definitionWith = (templates, overrides = {}) =>
  new RequirementsDefinition({
    code: "example-grant",
    schemaVersion: 1,
    categories: [
      { code: "LAND", label: "Land", order: 2 },
      { code: "GENERAL", label: "General", order: 1 },
    ],
    templates,
    ...overrides,
    configVersion: "1.0.0",
  });

const agreement = {
  actions: [
    { id: "action:1", code: "CH1", description: "Hedgerow", quantity: 120 },
    { id: "action:2", code: "CH1", description: "Hedgerow", quantity: 40 },
    { id: "action:3", code: "WD2", description: "Woodland", quantity: 3 },
  ],
  items: [],
};

const hasWoodland = "jsonata:$count(agreement.actions[code = 'WD2']) > 0";

const seededIds = (requirements) =>
  requirements.map(({ id, templateCode, subjectRefs }) => ({
    id,
    templateCode,
    subjectRefs,
  }));

describe("RequirementsDefinition", () => {
  it("refuses an invalid definition", () => {
    expect(() => definitionWith([])).toThrow(
      /Invalid requirements definition "example-grant"/,
    );
  });

  it("answers its config version and categories in order", () => {
    const definition = definitionWith([template()]);

    expect(definition.configVersion).toBe("1.0.0");
    expect(definition.categories.map(({ code }) => code)).toEqual([
      "GENERAL",
      "LAND",
    ]);
  });

  it("orders templates by category order, then template order, then code", () => {
    const definition = definitionWith([
      template({ code: "L1", category: "LAND", order: 1 }),
      template({ code: "G_B", order: 2 }),
      template({ code: "G_A", order: 2 }),
      template({ code: "G_C", order: 1 }),
    ]);

    expect(definition.templates.map(({ code }) => code)).toEqual([
      "G_C",
      "G_A",
      "G_B",
      "L1",
    ]);
    expect(definition.findTemplate("G_A").code).toBe("G_A");
    expect(definition.findTemplate("MISSING")).toBeNull();
  });

  describe("fromPublished", () => {
    const published = {
      code: "example-grant",
      schemaVersion: 1,
      categories: [{ code: "GENERAL", label: "General", order: 1 }],
      templates: [template()],
    };

    it("takes its config version from the catalog", () => {
      const definition = RequirementsDefinition.fromPublished(
        published,
        "example-grant",
        "1.2.0",
      );

      expect(definition.configVersion).toBe("1.2.0");
    });

    it.each([
      [
        "a code that is not the grant's",
        { ...published, code: "other-grant" },
        'Requirements definition code "other-grant" does not match "example-grant"',
      ],
      [
        "no file at all",
        null,
        'Requirements definition code "undefined" does not match "example-grant"',
      ],
      [
        "a declared configVersion",
        { ...published, configVersion: "9.9.9" },
        'Requirements definition "example-grant" must not declare configVersion; it is applied from the config catalog',
      ],
      [
        "an invalid definition",
        { ...published, templates: [] },
        expect.stringMatching(
          /^Invalid requirements definition "example-grant"/,
        ),
      ],
    ])("refuses %s as a server fault", (_case, raw, message) => {
      expect(() =>
        RequirementsDefinition.fromPublished(raw, "example-grant", "1.2.0"),
      ).toThrow(expect.objectContaining({ message, isBoom: true }));
    });
  });

  it("freezes the definition it holds", () => {
    const definition = definitionWith([template()]);

    expect(Object.isFrozen(definition.findTemplate("GENERAL").components)).toBe(
      true,
    );
  });

  describe("seedRequirements", () => {
    it("seeds an agreement-wide template once, numbered from the first ordinal", async () => {
      const [requirement] = await definitionWith([
        template({ referenceCode: "GEN-1" }),
      ]).seedRequirements(agreement, 4);

      expect(requirement).toEqual({
        id: "requirement:4",
        revision: 1,
        templateCode: "GENERAL",
        templateConfigVersion: "1.0.0",
        subjectRefs: [],
        origin: "seeded",
        mandatory: false,
        allowMultiple: false,
        editable: false,
        included: true,
        status: "complete",
        parameterValues: {},
        lastModifiedBy: null,
        lastModifiedAt: null,
        changeHistory: [],
      });
    });

    it.each([
      {
        name: "an action-level template once for each action",
        overrides: { scope: { level: "action" } },
        cohorts: [["action:1"], ["action:2"], ["action:3"]],
      },
      {
        name: "actions sharing a code together when deduplicating by code",
        overrides: { scope: { level: "action", deduplicateByCode: true } },
        cohorts: [["action:1", "action:2"], ["action:3"]],
      },
      {
        name: "only the actions whose codes the scope matches",
        overrides: { scope: { level: "action", match: { codes: ["WD2"] } } },
        cohorts: [["action:3"]],
      },
      {
        name: "only the subjects meeting the condition",
        overrides: {
          scope: { level: "action" },
          condition: "jsonata:subject.quantity > 100",
        },
        cohorts: [["action:1"]],
      },
      {
        name: "an agreement-wide template when its condition holds",
        overrides: { condition: hasWoodland },
        cohorts: [[]],
      },
      {
        name: "no agreement-wide template when its condition fails",
        overrides: { condition: hasWoodland },
        subjects: { actions: agreement.actions.slice(0, 2) },
        cohorts: [],
      },
    ])("seeds $name", async ({ overrides, subjects = agreement, cohorts }) => {
      const requirements = await definitionWith([
        template(overrides),
      ]).seedRequirements(subjects, 1);

      expect(seededIds(requirements)).toEqual(
        cohorts.map((subjectRefs, index) => ({
          id: `requirement:${index + 1}`,
          templateCode: "GENERAL",
          subjectRefs,
        })),
      );
    });

    it("skips templates not included by default", async () => {
      const requirements = await definitionWith([
        template({ code: "OPTIONAL", includedByDefault: false }),
        template({ code: "DEFAULT" }),
      ]).seedRequirements(agreement, 1);

      expect(requirements.map(({ templateCode }) => templateCode)).toEqual([
        "DEFAULT",
      ]);
    });

    it("seeds in template order, numbering on across templates", async () => {
      const requirements = await definitionWith([
        template({
          code: "LAND_ACTION",
          category: "LAND",
          scope: { level: "action", match: { codes: ["CH1"] } },
        }),
        template({ code: "GENERAL" }),
      ]).seedRequirements(agreement, 7);

      expect(seededIds(requirements)).toEqual([
        { id: "requirement:7", templateCode: "GENERAL", subjectRefs: [] },
        {
          id: "requirement:8",
          templateCode: "LAND_ACTION",
          subjectRefs: ["action:1"],
        },
        {
          id: "requirement:9",
          templateCode: "LAND_ACTION",
          subjectRefs: ["action:2"],
        },
      ]);
    });

    it("words defaults, leaving a requirement without a required default incomplete", async () => {
      const requirements = await definitionWith([
        template({
          code: "DEFAULTED",
          components: paragraph("Cut after {{date}}."),
          parameters: {
            date: {
              type: "dayMonth",
              label: "Date",
              defaultValue: { day: 1, month: 9 },
            },
          },
        }),
        template({
          code: "UNSET",
          order: 2,
          components: paragraph("Cut after {{date}}."),
          parameters: { date: { type: "dayMonth", label: "Date" } },
        }),
      ]).seedRequirements(agreement, 1);

      expect(requirements).toMatchObject([
        {
          templateCode: "DEFAULTED",
          editable: true,
          status: "complete",
          parameterValues: { date: { day: 1, month: 9 } },
        },
        {
          templateCode: "UNSET",
          status: "incomplete",
          parameterValues: {},
        },
      ]);
    });
  });

  it("answers the subjects a template may cover, in agreement order", async () => {
    const definition = definitionWith([
      template({
        scope: { level: "action", match: { codes: ["CH1"] } },
        condition: "jsonata:subject.quantity >= 40",
      }),
    ]);

    await expect(
      definition.eligibleSubjects(
        definition.findTemplate("GENERAL"),
        agreement,
      ),
    ).resolves.toEqual([agreement.actions[0], agreement.actions[1]]);
  });

  describe("templates", () => {
    it.each([
      {
        name: "an agreement-wide optional template with parameters",
        overrides: {
          components: paragraph("Give {{days}} days' notice."),
          parameters: { days: { type: "number", label: "Days" } },
        },
        answers: {
          scopeLevel: "agreement",
          isAgreementWide: true,
          isEditable: true,
          isAddable: false,
        },
      },
      {
        name: "fixed text for actions, not given by default",
        overrides: { scope: { level: "action" }, includedByDefault: false },
        answers: {
          scopeLevel: "action",
          isAgreementWide: false,
          isEditable: false,
          isAddable: true,
        },
      },
      {
        name: "fixed text declared editable, given by default but repeatable",
        overrides: { editable: true, allowMultiple: true },
        answers: { isEditable: true, isAddable: true },
      },
      {
        name: "a mandatory template",
        overrides: { mandatory: true },
        answers: { isAddable: false },
      },
    ])("answers what $name is", ({ overrides, answers }) => {
      expect(
        definitionWith([template(overrides)]).findTemplate("GENERAL"),
      ).toMatchObject(answers);
    });

    it("words values, names what is missing and lists fields in order", () => {
      const definition = definitionWith([
        template({
          components: paragraph("Work {{method}} for {{days}} days."),
          parameters: {
            method: {
              type: "select",
              label: "Method",
              defaultValue: "hand",
              options: [
                {
                  value: "hand",
                  label: "By hand",
                  text: "by hand with {{tool}}",
                  parameters: { tool: { type: "text", label: "Tool" } },
                },
              ],
            },
            days: { type: "number", label: "Days" },
          },
        }),
      ]);
      const general = definition.findTemplate("GENERAL");
      const values = { method: "hand", tool: "a scythe", days: 3 };

      expect(general.word(values).text).toBe(
        "Work by hand with a scythe for 3 days.",
      );
      expect(general.wordValues(values)).toEqual([
        { key: "method", text: "by hand with a scythe" },
        { key: "days", text: "3" },
      ]);
      expect(general.defaultValues()).toEqual({ method: "hand" });
      expect(general.missingFields({ method: "hand" })).toEqual([
        "method.tool",
        "days",
      ]);
      expect(general.countMissing({ method: "hand" })).toBe(2);
      expect(general.fieldsInOrder()).toEqual([
        "method",
        "method.tool",
        "days",
      ]);
    });

    describe("rendering stored values", () => {
      const general = definitionWith([
        template({
          components: paragraph("Work {{method}} for {{days}} days{{note}}."),
          parameters: {
            method: {
              type: "select",
              label: "Method",
              required: true,
              options: [
                {
                  value: "hand",
                  label: "By hand",
                  text: "by hand with {{tool}}",
                  parameters: {
                    tool: {
                      type: "text",
                      label: "Tool",
                      required: true,
                      maxLength: 5,
                    },
                  },
                },
                { value: "machine", label: "By machine", text: "by machine" },
              ],
            },
            days: { type: "number", label: "Days", required: true },
            note: {
              type: "text",
              label: "Note",
              required: false,
              prefix: ", ",
            },
          },
        }),
      ]).findTemplate("GENERAL");

      it("words valid values as checking them would", () => {
        const values = { method: "machine", days: 3, note: "weather allowing" };
        const { status, text, components } = general.word(values);

        expect(general.render(values)).toEqual({ status, text, components });
        expect(text).toBe("Work by machine for 3 days, weather allowing.");
      });

      it("is incomplete while a required value, nested ones included, is empty", () => {
        expect(general.render({ method: "machine" })).toEqual({
          status: "incomplete",
          text: null,
          components: null,
        });
        expect(general.render({ method: "hand", days: 3 }).status).toBe(
          "incomplete",
        );
      });

      it("does not check the values again", () => {
        const values = { method: "hand", tool: "a long scythe", days: 3 };

        expect(general.word(values).status).toBe("incomplete");
        expect(general.render(values).text).toBe(
          "Work by hand with a long scythe for 3 days.",
        );
      });

      it.each([
        ["every required value when none is given", {}, ["method", "days"]],
        [
          "the required values the chosen option offers",
          { method: "hand", days: 3 },
          ["tool"],
        ],
        [
          "none once all are given",
          { method: "hand", tool: "saw", days: 3 },
          [],
        ],
      ])("names %s as missing", (_name, values, missing) => {
        expect(general.missingKeys(values)).toEqual(missing);
      });

      it("names the select a nested value is offered under", () => {
        expect(general.selectKeyOf("tool")).toBe("method");
        expect(general.selectKeyOf("days")).toBeUndefined();
      });
    });

    it("is frozen", () => {
      expect(
        Object.isFrozen(definitionWith([template()]).findTemplate("GENERAL")),
      ).toBe(true);
    });
  });

  describe("labelSubjects", () => {
    it("labels each action and item by code, description and id", async () => {
      await expect(
        definitionWith([template()]).labelSubjects({
          actions: [agreement.actions[0]],
          items: [{ id: "item:1", code: "FENCE" }],
        }),
      ).resolves.toEqual([
        {
          ref: "action:1",
          code: "CH1",
          description: "Hedgerow",
          label: "CH1 — Hedgerow (action:1)",
          location: null,
        },
        {
          ref: "item:1",
          code: "FENCE",
          description: null,
          label: "FENCE (item:1)",
          location: null,
        },
      ]);
    });

    it("locates each subject with the definition's expression, or not at all when it is blank", async () => {
      const subjects = await definitionWith([template()], {
        subjectLocations: {
          action: {
            location:
              "jsonata:subject.quantity > 50 ? 'Parcel ' & subject.id : ''",
          },
        },
      }).labelSubjects({
        actions: agreement.actions.slice(0, 2),
        items: [],
      });

      expect(subjects.map(({ location }) => location)).toEqual([
        "Parcel action:1",
        null,
      ]);
    });

    it("labels with the definition's expression, falling back when it is blank", async () => {
      const labels = await definitionWith([template()], {
        subjectLabels: {
          action:
            "jsonata:subject.quantity > 50 ? subject.code & ' (' & subject.quantity & ' m)' : ''",
        },
      }).labelSubjects({
        actions: agreement.actions.slice(0, 2),
        items: [],
      });

      expect(labels.map(({ label }) => label)).toEqual([
        "CH1 (120 m)",
        "CH1 — Hedgerow (action:2)",
      ]);
    });
  });

  describe("subjectNoun", () => {
    const parcels = { one: "parcel", other: "parcels" };
    const located = definitionWith([template()], {
      subjectLocations: {
        action: { location: "jsonata:subject.id", noun: parcels },
      },
    });

    const withItem = { ...agreement, items: [{ id: "item:1", code: "T1" }] };
    const trees = { one: "tree", other: "trees" };

    it.each([
      { name: "one action", subjectRefs: ["action:1"], noun: parcels },
      {
        name: "actions of different codes",
        subjectRefs: ["action:1", "action:3"],
        noun: parcels,
      },
      {
        name: "every subject, for the whole agreement",
        subjectRefs: [],
        noun: parcels,
      },
      {
        name: "a kind the grant gives no noun by its own name",
        definition: definitionWith([template()]),
        subjectRefs: ["action:1"],
        noun: { one: "action", other: "actions" },
      },
      {
        name: "kinds called differently, joined",
        agreementWith: withItem,
        subjectRefs: [],
        noun: { one: "parcel or item", other: "parcels or items" },
      },
      {
        name: "kinds called the same, once",
        definition: definitionWith([template()], {
          subjectLocations: {
            action: { location: "jsonata:subject.id", noun: trees },
            item: { location: "jsonata:subject.id", noun: trees },
          },
        }),
        agreementWith: withItem,
        subjectRefs: [],
        noun: trees,
      },
      {
        name: "every kind, with no agreement",
        definition: definitionWith([template()]),
        agreementWith: null,
        subjectRefs: [],
        noun: { one: "action or item", other: "actions or items" },
      },
    ])(
      "names $name",
      ({
        definition = located,
        agreementWith = agreement,
        subjectRefs,
        noun,
      }) => {
        expect(definition.subjectNoun(agreementWith, subjectRefs)).toEqual(
          noun,
        );
      },
    );
  });

  describe("sharedSubjectNoun", () => {
    const parcels = { one: "parcel", other: "parcels" };
    const withItem = { ...agreement, items: [{ id: "item:1", code: "T1" }] };
    const locatedBy = (nouns) =>
      definitionWith([template()], {
        subjectLocations: Object.fromEntries(
          Object.entries(nouns).map(([kind, noun]) => [
            kind,
            { location: "jsonata:subject.id", noun },
          ]),
        ),
      });

    it.each([
      {
        name: "the noun every kind shares",
        definition: locatedBy({ action: parcels, item: parcels }),
        agreementWith: withItem,
        noun: parcels,
      },
      {
        name: "the noun of the only kind the agreement has",
        definition: locatedBy({ action: parcels }),
        agreementWith: agreement,
        noun: parcels,
      },
      {
        name: "nothing when kinds are called differently",
        definition: locatedBy({
          action: parcels,
          item: { one: "tree", other: "trees" },
        }),
        agreementWith: withItem,
        noun: null,
      },
      {
        name: "nothing when a kind is given no noun",
        definition: locatedBy({ action: parcels }),
        agreementWith: withItem,
        noun: null,
      },
      {
        name: "nothing when the grant gives no noun",
        definition: definitionWith([template()]),
        agreementWith: agreement,
        noun: null,
      },
    ])("answers $name", ({ definition, agreementWith, noun }) => {
      expect(definition.sharedSubjectNoun(agreementWith, [])).toEqual(noun);
    });
  });

  describe("reasonComments", () => {
    it("answers what each change asks for its reason, as configured or by default", () => {
      const explain = { label: "Explain this change", mandatory: true };
      const definition = definitionWith([template()], {
        comments: { add: explain, remove: null },
      });
      const byDefault = {
        label: "Reason for change",
        helpText: null,
        mandatory: false,
      };

      expect(definition.reasonComments).toEqual({
        edit: byDefault,
        add: { ...explain, helpText: null },
        split: byDefault,
        remove: null,
        restore: byDefault,
      });
    });

    it("asks every change for an optional reason when nothing is configured", () => {
      expect(
        Object.values(definitionWith([template()]).reasonComments),
      ).toEqual(
        Array(5).fill({
          label: "Reason for change",
          helpText: null,
          mandatory: false,
        }),
      );
    });
  });

  it("answers the category a template is in", () => {
    const definition = definitionWith([template({ category: "LAND" })]);

    expect(definition.categoryOf(definition.findTemplate("GENERAL"))).toEqual({
      code: "LAND",
      label: "Land",
      order: 2,
    });
  });

  describe("newRequirement", () => {
    it("records a requirement from the values given", () => {
      const definition = definitionWith([
        template({
          code: "SITE",
          category: "LAND",
          allowMultiple: true,
          components: paragraph("Fence {{site}}."),
          parameters: { site: { type: "text", label: "Site" } },
        }),
      ]);

      expect(
        definition.newRequirement({
          template: definition.findTemplate("SITE"),
          id: "requirement:12",
          subjectRefs: ["action:3"],
          origin: "added",
          parameterValues: { site: " North field " },
        }),
      ).toEqual(
        expect.objectContaining({
          id: "requirement:12",
          revision: 1,
          subjectRefs: ["action:3"],
          origin: "added",
          allowMultiple: true,
          editable: true,
          status: "complete",
          parameterValues: { site: "North field" },
        }),
      );
      expect(
        definition.newRequirement({
          template: definition.findTemplate("SITE"),
          id: "requirement:12",
          subjectRefs: ["action:3"],
          origin: "added",
          parameterValues: {},
        }),
      ).toBeInstanceOf(Requirement);
    });

    it("honours an explicit editable flag", () => {
      const definition = definitionWith([template({ editable: true })]);

      expect(
        definition.newRequirement({
          template: definition.findTemplate("GENERAL"),
          id: "requirement:1",
          subjectRefs: [],
          origin: "added",
          parameterValues: {},
        }).editable,
      ).toBe(true);
    });
  });
});
