import { describe, expect, it } from "vitest";
import {
  compileAnswersSchema,
  validateAnswersAgainstSchema,
} from "./schema-validation.service.js";

const baseSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    field1: { type: "number" },
    field2: { type: "number" },
    total: { type: "number" },
  },
};

describe("validateAnswersAgainstSchema", () => {
  describe("fgSumEquals", () => {
    const schema = {
      ...baseSchema,
      fgSumEquals: {
        fields: ["field1", "field2"],
        targetField: "total",
      },
    };

    it("passes when sum of fields equals the target field", () => {
      const result = validateAnswersAgainstSchema("ref-1", schema, {
        field1: 10,
        field2: 20,
        total: 30,
      });

      expect(result).toEqual({ field1: 10, field2: 20, total: 30 });
    });

    it("throws when sum of fields does not equal the target field", () => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, {
          field1: 10,
          field2: 20,
          total: 50,
        }),
      ).toThrow(
        'Application with clientRef "ref-1" has invalid answers: data fgSumEquals validation failed: sum of fields field1, field2 must equal total',
      );
    });

    it("tolerates floating-point rounding at magnitude ~200", () => {
      // 25.3874 + 169.8586 stores as 195.24599999999998 in IEEE 754
      const result = validateAnswersAgainstSchema("ref-1", schema, {
        field1: 25.3874,
        field2: 169.8586,
        total: 195.246,
      });

      expect(result).toMatchObject({ total: 195.246 });
    });
  });

  describe("fgSumEquals with array path syntax", () => {
    const schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { area: { type: "number" } },
          },
        },
        total: { type: "number" },
      },
      fgSumEquals: {
        fields: ["items[].area"],
        targetField: "total",
      },
    };

    it("passes when sum of array item field equals the target", () => {
      const result = validateAnswersAgainstSchema("ref-1", schema, {
        items: [{ area: 10 }, { area: 20.5 }],
        total: 30.5,
      });

      expect(result).toEqual({
        items: [{ area: 10 }, { area: 20.5 }],
        total: 30.5,
      });
    });

    it("throws when sum of array item field does not equal the target", () => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, {
          items: [{ area: 10 }, { area: 20 }],
          total: 50,
        }),
      ).toThrow(
        'Application with clientRef "ref-1" has invalid answers: data fgSumEquals validation failed: sum of fields items[].area must equal total',
      );
    });

    it("treats a missing array as empty (sum 0)", () => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, { total: 10 }),
      ).toThrow(
        'Application with clientRef "ref-1" has invalid answers: data fgSumEquals validation failed',
      );
    });
  });

  describe("fgSumMin", () => {
    const schema = {
      ...baseSchema,
      fgSumMin: {
        fields: ["field1", "field2"],
        minimum: 0.5,
      },
    };

    it("passes when sum of fields equals the minimum", () => {
      const result = validateAnswersAgainstSchema("ref-1", schema, {
        field1: 0.3,
        field2: 0.2,
      });

      expect(result).toMatchObject({ field1: 0.3, field2: 0.2 });
    });

    it("passes when sum of fields exceeds the minimum", () => {
      const result = validateAnswersAgainstSchema("ref-1", schema, {
        field1: 1,
        field2: 2,
      });

      expect(result).toMatchObject({ field1: 1, field2: 2 });
    });

    it("throws when sum of fields is below the minimum", () => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, {
          field1: 0.1,
          field2: 0.1,
        }),
      ).toThrow(
        'Application with clientRef "ref-1" has invalid answers: data fgSumMin validation failed: sum of fields field1, field2 must be greater than or equal to 0.5',
      );
    });
  });

  describe("fgSumMax", () => {
    const schema = {
      ...baseSchema,
      fgSumMax: {
        fields: ["field1", "field2"],
        targetField: "total",
      },
    };

    it("passes when sum of fields does not exceed the target field", () => {
      const result = validateAnswersAgainstSchema("ref-1", schema, {
        field1: 10,
        field2: 20,
        total: 50,
      });

      expect(result).toEqual({ field1: 10, field2: 20, total: 50 });
    });

    it("passes when sum of fields equals the target field exactly", () => {
      const result = validateAnswersAgainstSchema("ref-1", schema, {
        field1: 10,
        field2: 20,
        total: 30,
      });

      expect(result).toEqual({ field1: 10, field2: 20, total: 30 });
    });

    it("throws when sum of fields exceeds the target field", () => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, {
          field1: 30,
          field2: 25,
          total: 50,
        }),
      ).toThrow(
        'Application with clientRef "ref-1" has invalid answers: data fgSumMax validation failed: sum of fields field1, field2 must be less than or equal to total',
      );
    });

    it("tolerates floating-point rounding at the boundary", () => {
      // 8.5 + 4.2 stores as 12.700000000000001 in IEEE 754; must still pass when total = 12.7
      const result = validateAnswersAgainstSchema("ref-1", schema, {
        field1: 8.5,
        field2: 4.2,
        total: 12.7,
      });

      expect(result).toMatchObject({ total: 12.7 });
    });
  });

  describe("fgMaxDecimalPlaces", () => {
    const schema = {
      ...baseSchema,
      properties: {
        hectares: { type: "number", fgMaxDecimalPlaces: 4 },
      },
    };

    const compileWith = (hectares) =>
      compileAnswersSchema({ ...baseSchema, properties: { hectares } });

    it.each([270, 0.5, 1.2345, 270.5473, 0.3])(
      "passes %d, which has no more than the decimal places allowed",
      (hectares) => {
        expect(
          validateAnswersAgainstSchema("ref-1", schema, { hectares }),
        ).toEqual({ hectares });
      },
    );

    it.each([4.12345, 270.54729999999995, 0.1 + 0.2])(
      "throws for %d, which has more decimal places than allowed",
      (hectares) => {
        expect(() =>
          validateAnswersAgainstSchema("ref-1", schema, { hectares }),
        ).toThrow(
          'Application with clientRef "ref-1" has invalid answers: hectares must have at most 4 decimal places',
        );
      },
    );

    it("caps an integer question too", () => {
      expect(() =>
        compileWith({ type: "integer", fgMaxDecimalPlaces: 0 }),
      ).not.toThrow();
    });

    it("refuses to compile the cap on a question that is not a number", () => {
      expect(() =>
        compileWith({ type: "string", fgMaxDecimalPlaces: 4 }),
      ).toThrow(/fgMaxDecimalPlaces/);
    });

    it.each([-1, 1.5, "4"])(
      "refuses to compile a cap of %j decimal places",
      (maximum) => {
        expect(() =>
          compileWith({ type: "number", fgMaxDecimalPlaces: maximum }),
        ).toThrow();
      },
    );
  });

  describe("fgUniqueBy", () => {
    const listSchema = (fgUniqueBy) => ({
      ...baseSchema,
      properties: {
        parcels: {
          type: "array",
          fgUniqueBy,
          items: {
            type: "object",
            properties: {
              sheetId: { type: "string" },
              parcelId: { type: "string" },
              area: { type: "number" },
            },
          },
        },
      },
    });
    const schema = listSchema(["sheetId", "parcelId"]);

    it.each([
      ["no entries", []],
      [
        "entries that differ by one of the fields",
        [
          { sheetId: "AA0001", parcelId: "9238" },
          { sheetId: "AA0001", parcelId: "9239" },
          { sheetId: "AA0002", parcelId: "9238" },
        ],
      ],
      [
        "entries whose values only match when joined together",
        [
          { sheetId: "AA00", parcelId: "019238" },
          { sheetId: "AA0001", parcelId: "9238" },
        ],
      ],
    ])("passes for %s", (_, parcels) => {
      expect(
        validateAnswersAgainstSchema("ref-1", schema, { parcels }),
      ).toEqual({ parcels });
    });

    it("throws when entries share the fields, whatever else differs", () => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, {
          parcels: [
            { sheetId: "AA0001", parcelId: "9238", area: 12 },
            { sheetId: "AA0001", parcelId: "9238", area: 22 },
          ],
        }),
      ).toThrow(
        'Application with clientRef "ref-1" has invalid answers: parcels must not have entries with the same sheetId, parcelId',
      );
    });

    it("throws a validation error for entries that are not objects", () => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, {
          parcels: [null, "AA0001"],
        }),
      ).toThrow(/parcels\/0 must be object, parcels\/1 must be object/);
    });

    it.each([[[]], [["sheetId", "sheetId"]], [[1]], ["sheetId"]])(
      "refuses to compile the fields %j",
      (fields) => {
        expect(() => compileAnswersSchema(listSchema(fields))).toThrow(
          /fgUniqueBy/,
        );
      },
    );

    it("refuses to compile a field its entries do not declare", () => {
      expect(() =>
        compileAnswersSchema(listSchema(["sheetId", "parcel"])),
      ).toThrow(
        "fgUniqueBy names fields that parcels entries do not declare: parcel",
      );
    });

    describe("when entries are described by a $ref", () => {
      const refSchema = (fgUniqueBy) => ({
        ...baseSchema,
        properties: {
          parcels: {
            type: "array",
            fgUniqueBy,
            items: { $ref: "#/$defs/land~1parcel" },
          },
        },
        $defs: {
          "land/parcel": { $ref: "#/$defs/parcel" },
          parcel: schema.properties.parcels.items,
        },
      });

      it("throws when entries share the fields", () => {
        const parcel = { sheetId: "AA0001", parcelId: "9238" };

        expect(() =>
          validateAnswersAgainstSchema(
            "ref-1",
            refSchema(["sheetId", "parcelId"]),
            { parcels: [parcel, parcel] },
          ),
        ).toThrow(/must not have entries with the same sheetId, parcelId/);
      });

      it("refuses to compile a field its entries do not declare", () => {
        expect(() =>
          compileAnswersSchema(refSchema(["sheetId", "parcel"])),
        ).toThrow(
          "fgUniqueBy names fields that parcels entries do not declare: parcel",
        );
      });
    });

    it.each(["parcel.json", "parcel.json#/$defs/parcel"])(
      "refuses to compile entries described by the $ref %s",
      (ref) => {
        const entry = schema.properties.parcels.items;

        expect(() =>
          compileAnswersSchema({
            ...baseSchema,
            properties: {
              parcels: {
                type: "array",
                fgUniqueBy: ["sheetId"],
                items: { $ref: ref },
              },
            },
            $defs: {
              file: {
                ...entry,
                $id: "parcel.json",
                $defs: { parcel: entry },
              },
            },
          }),
        ).toThrow(`cannot resolve $ref: ${ref}`);
      },
    );

    it("refuses to compile entries described by a $ref to nothing", () => {
      expect(() =>
        compileAnswersSchema({
          ...baseSchema,
          properties: {
            parcels: {
              type: "array",
              fgUniqueBy: ["sheetId"],
              items: { $ref: "#/$defs/parcel" },
            },
          },
        }),
      ).toThrow("can't resolve reference #/$defs/parcel");
    });

    it.each([[{}], [{ items: { type: "object" } }]])(
      "refuses to compile a list that declares no entry fields: %j",
      (list) => {
        expect(() =>
          compileAnswersSchema({
            ...baseSchema,
            properties: {
              parcels: { type: "array", fgUniqueBy: ["sheetId"], ...list },
            },
          }),
        ).toThrow(
          "fgUniqueBy names fields that parcels entries do not declare: sheetId",
        );
      },
    );

    it("refuses to compile on a question that is not a list", () => {
      expect(() =>
        compileAnswersSchema({
          ...baseSchema,
          properties: { name: { type: "string", fgUniqueBy: ["sheetId"] } },
        }),
      ).toThrow(/fgUniqueBy/);
    });
  });

  describe("fgReferences", () => {
    const fields = { actionSheetId: "sheetId", actionParcelId: "parcelId" };
    const itemFields = { itemSheetId: "sheetId", itemParcelId: "parcelId" };
    const listOf = (...names) => ({
      type: "array",
      items: {
        type: "object",
        properties: Object.fromEntries(
          names.map((name) => [name, { type: "string" }]),
        ),
      },
    });
    const lists = {
      parcels: listOf("sheetId", "parcelId"),
      actions: listOf("actionSheetId", "actionParcelId"),
      capitalItems: listOf("itemSheetId", "itemParcelId"),
    };
    const schemaWith = (fgReferences) => ({
      ...baseSchema,
      properties: lists,
      fgReferences,
    });
    const schema = schemaWith([
      { from: "actions", to: "parcels", fields },
      { from: "capitalItems", to: "parcels", fields: itemFields },
    ]);
    const parcel = (parcelId, sheetId = "AA0001") => ({ sheetId, parcelId });
    const action = (actionParcelId, actionSheetId = "AA0001") => ({
      actionSheetId,
      actionParcelId,
    });
    const item = (itemParcelId, itemSheetId = "AA0001") => ({
      itemSheetId,
      itemParcelId,
    });

    it("passes when every entry matches one in the other list", () => {
      const answers = {
        parcels: [parcel("9238"), parcel("1001")],
        actions: [action("9238"), action("9238")],
        capitalItems: [item("1001")],
      };

      expect(validateAnswersAgainstSchema("ref-1", schema, answers)).toEqual(
        answers,
      );
    });

    it("matches fields that have the same name in both lists", () => {
      const sameNames = {
        ...baseSchema,
        properties: { parcels: lists.parcels, actions: lists.parcels },
        fgReferences: [
          { from: "actions", to: "parcels", fields: { parcelId: "parcelId" } },
        ],
      };

      expect(() =>
        validateAnswersAgainstSchema("ref-1", sameNames, {
          parcels: [parcel("9238")],
          actions: [parcel("9238")],
        }),
      ).not.toThrow();
    });

    it("passes when the referring lists are empty or missing", () => {
      expect(
        validateAnswersAgainstSchema("ref-1", schema, { actions: [] }),
      ).toEqual({ actions: [] });
    });

    it("throws naming only the list that has an unmatched entry", () => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, {
          parcels: [parcel("9238")],
          actions: [action("9238"), action("1001")],
          capitalItems: [item("9238")],
        }),
      ).toThrow(
        /has invalid answers: data fgReferences validation failed: every entry in actions must match an entry in parcels by actionSheetId = sheetId, actionParcelId = parcelId$/,
      );
    });

    it("throws for each list that has an unmatched entry", () => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, {
          parcels: [parcel("9238")],
          actions: [action("1001")],
          capitalItems: [item("1001")],
        }),
      ).toThrow(/every entry in actions .* every entry in capitalItems /);
    });

    it("throws when an entry matches on only some of the fields", () => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, {
          parcels: [parcel("9238")],
          actions: [action("9238", "AA0002")],
        }),
      ).toThrow(/every entry in actions/);
    });

    it.each([
      ["both lists", [{ sheetId: "AA0001" }], [{ actionSheetId: "AA0001" }]],
      ["the referring list", [parcel("9238")], [{ actionSheetId: "AA0001" }]],
      ["the other list", [{ sheetId: "AA0001" }], [action("9238")]],
    ])("throws when entries in %s lack a field", (_, parcels, actions) => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, { parcels, actions }),
      ).toThrow(/every entry in actions/);
    });

    it("throws when the other list is missing", () => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, {
          actions: [action("9238")],
        }),
      ).toThrow(/every entry in actions/);
    });

    it("throws a validation error for answers that are not lists", () => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, {
          parcels: "none",
          actions: [null],
        }),
      ).toThrow(/parcels must be array, actions\/0 must be object/);
    });

    it.each([
      [[]],
      [[{ from: "actions", to: "parcels" }]],
      [[{ from: "actions", to: "parcels", fields: {} }]],
      [[{ from: "actions", to: "parcels", fields: ["parcelId"] }]],
      [[{ from: "actions", to: "parcels", fields: { actionParcelId: 1 } }]],
      [[{ from: "actions", to: "parcels", fields, by: "id" }]],
      [{ from: "actions", to: "parcels", fields }],
    ])("refuses to compile the references %j", (references) => {
      expect(() => compileAnswersSchema(schemaWith(references))).toThrow(
        /fgReferences/,
      );
    });

    it.each([
      { from: "action", to: "parcels" },
      { from: "actions", to: "action" },
    ])("refuses to compile an undeclared list in %j", (named) => {
      expect(() =>
        compileAnswersSchema(schemaWith([{ ...named, fields }])),
      ).toThrow("fgReferences names an undeclared list: action");
    });

    it.each([
      [
        { parcelId: "parcelId" },
        "fgReferences names fields that actions entries do not declare: parcelId",
      ],
      [
        { actionParcelId: "actionParcelId" },
        "fgReferences names fields that parcels entries do not declare: actionParcelId",
      ],
    ])("refuses to compile the undeclared field in %j", (named, message) => {
      expect(() =>
        compileAnswersSchema(
          schemaWith([{ from: "actions", to: "parcels", fields: named }]),
        ),
      ).toThrow(message);
    });

    it.each([
      ["from", { actions: { type: "string" } }, "actions"],
      ["to", { parcels: lists.parcels.items }, "parcels"],
    ])("refuses to compile a %s that is not a list", (_, question, name) => {
      expect(() =>
        compileAnswersSchema({
          ...schemaWith([{ from: "actions", to: "parcels", fields }]),
          properties: { ...lists, ...question },
        }),
      ).toThrow(`fgReferences names a question that is not a list: ${name}`);
    });

    it("refuses to compile a list that declares no entry fields", () => {
      expect(() =>
        compileAnswersSchema({
          ...schemaWith([{ from: "actions", to: "parcels", fields }]),
          properties: { ...lists, parcels: { type: "array" } },
        }),
      ).toThrow(
        "fgReferences names fields that parcels entries do not declare: sheetId, parcelId",
      );
    });

    describe("when lists and entries are described by a $ref", () => {
      const refSchema = (named) => ({
        ...schemaWith([{ from: "actions", to: "parcels", fields: named }]),
        properties: {
          parcels: { $ref: "#/$defs/parcels" },
          actions: { type: "array", items: { $ref: "#/$defs/action" } },
        },
        $defs: {
          parcels: { type: "array", items: { $ref: "#/$defs/parcel" } },
          parcel: lists.parcels.items,
          action: lists.actions.items,
        },
      });

      it("matches their entries", () => {
        const answers = {
          parcels: [parcel("9238")],
          actions: [action("9238")],
        };

        expect(
          validateAnswersAgainstSchema("ref-1", refSchema(fields), answers),
        ).toEqual(answers);
      });

      it("refuses to compile a field they do not declare", () => {
        expect(() =>
          compileAnswersSchema(refSchema({ actionParcelId: "parcel" })),
        ).toThrow(
          "fgReferences names fields that parcels entries do not declare: parcel",
        );
      });
    });
  });

  describe("standard schema validation", () => {
    it("strips additional properties not in the schema", () => {
      const schema = {
        ...baseSchema,
        additionalProperties: false,
        properties: {
          name: { type: "string" },
        },
      };

      const result = validateAnswersAgainstSchema("ref-1", schema, {
        name: "test",
        extraField: "should be removed",
      });

      expect(result).toEqual({ name: "test" });
    });

    it("throws when required fields are missing", () => {
      const schema = {
        ...baseSchema,
        required: ["field1", "field2"],
      };

      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, { field1: 10 }),
      ).toThrow('Application with clientRef "ref-1" has invalid answers');
    });
  });

  describe("conditional schema (if/then/else)", () => {
    const schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        hasItems: { type: "boolean" },
        items: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
        },
      },
      required: ["hasItems"],
      if: {
        properties: { hasItems: { const: true } },
      },
      then: {
        required: ["items"],
        properties: {
          items: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
          },
        },
      },
      else: {
        properties: { items: false },
      },
    };

    it("passes when condition is true and required field is provided", () => {
      const result = validateAnswersAgainstSchema("ref-1", schema, {
        hasItems: true,
        items: ["item-1"],
      });

      expect(result).toEqual({ hasItems: true, items: ["item-1"] });
    });

    it("throws when condition is true but required field is missing", () => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, {
          hasItems: true,
        }),
      ).toThrow('Application with clientRef "ref-1" has invalid answers');
    });

    it("throws when condition is false but forbidden field is provided", () => {
      expect(() =>
        validateAnswersAgainstSchema("ref-1", schema, {
          hasItems: false,
          items: ["item-1"],
        }),
      ).toThrow('Application with clientRef "ref-1" has invalid answers');
    });
  });

  describe("error handling", () => {
    it("throws when schema cannot be compiled", () => {
      const invalidSchema = {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "invalid-type",
      };

      expect(() =>
        validateAnswersAgainstSchema("ref-1", invalidSchema, {}),
      ).toThrow('Application with clientRef "ref-1" cannot be validated');
    });
  });
});
