import { describe, expect, it } from "vitest";
import {
  addRequirementRequestSchema,
  changeRequirementRequestSchema,
  editRequirementRequestSchema,
  removeRequirementRequestSchema,
  splitRequirementRequestSchema,
} from "./requirements.schema.js";

const REQUESTS = [
  [
    "an addition",
    addRequirementRequestSchema,
    { templateCode: "SPECIAL_CONDITION", subjectRefs: [], parameterValues: {} },
  ],
  [
    "an edit",
    editRequirementRequestSchema,
    { revision: 1, parameterValues: {} },
  ],
  ["a restore", changeRequirementRequestSchema, { revision: 1 }],
  ["a removal", removeRequirementRequestSchema, { revision: 1 }],
  [
    "a split",
    splitRequirementRequestSchema,
    { revision: 1, subjectRefs: ["action:1"], parameterValues: {} },
  ],
];

describe("requirement change requests", () => {
  describe.each(REQUESTS)("%s", (_name, schema, body) => {
    it.each(["", "   ", null])(
      "takes a note of %j as no note, for the grant's reason rules to judge",
      (note) => {
        const { error, value } = schema.validate({ ...body, note });

        expect(error).toBeUndefined();
        expect(value).not.toHaveProperty("note");
      },
    );

    it("takes a note trimmed, leaving its length for the grant's reason rules", () => {
      const long = "x".repeat(10001);

      expect(schema.validate({ ...body, note: "  Agreed. " }).value.note).toBe(
        "Agreed.",
      );
      expect(schema.validate({ ...body, note: long }).value.note).toBe(long);
    });

    it("refuses a note that is not text", () => {
      expect(schema.validate({ ...body, note: 5 }).error).toBeDefined();
    });
  });
});
