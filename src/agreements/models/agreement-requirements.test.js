import { beforeEach, describe, expect, it } from "vitest";
import { Agreement } from "./agreement.js";
import { AgreementLifecycle } from "./agreement-lifecycle.js";
import { IncompleteAgreementRequirementsError } from "./incomplete-agreement-requirements.error.js";
import {
  addedAgainOf,
  availableChanges,
  assertValidRequirements,
} from "./agreement-requirements.js";
import { findTemplateAddability } from "./requirement-addability.js";
import { RequirementTemplate } from "./requirement-definitions/requirement-template.js";
import { RequirementsDefinition } from "./requirement-definitions/requirements-definition.js";
import { Requirement } from "./requirement.js";

const actor = { id: "operator-1", name: "Sam Operator" };
const at = "2026-12-01T10:00:00.000Z";

const paragraph = (text) => [{ component: "paragraph", text }];

const templateInput = (code, title, order, text, overrides = {}) => ({
  code,
  category: "GENERAL",
  title,
  order,
  scope: { level: "agreement" },
  mandatory: false,
  includedByDefault: false,
  components: paragraph(text),
  ...overrides,
});

const definitionInput = {
  code: "example-grant",
  schemaVersion: 1,
  configVersion: "1.0.0",
  categories: [{ code: "GENERAL", label: "General", order: 1 }],
  templates: [
    templateInput(
      "AGR_FIXED",
      "Keep records",
      1,
      "Keep records for seven years.",
      {
        mandatory: true,
        includedByDefault: true,
      },
    ),
    templateInput("ACT_RECORDS", "Record each visit", 2, "Record each visit.", {
      scope: {
        level: "action",
        match: { codes: ["CODE_A"] },
        deduplicateByCode: true,
      },
      mandatory: true,
      includedByDefault: true,
    }),
    templateInput(
      "ACT_FENCE",
      "Maintain fencing",
      3,
      "Maintain {{metres}} metres of fencing.",
      {
        scope: { level: "action", deduplicateByCode: true },
        includedByDefault: true,
        parameters: {
          metres: { type: "number", label: "Metres", defaultValue: 10 },
        },
      },
    ),
    templateInput(
      "AGR_NOTICE",
      "Give notice",
      4,
      "Give {{days}} days' notice.",
      {
        parameters: { days: { type: "number", label: "Days" } },
      },
    ),
    templateInput("ACT_EXTRA", "Extra condition", 5, "Also {{detail}}.", {
      scope: { level: "action" },
      allowMultiple: true,
      parameters: { detail: { type: "text", label: "Detail" } },
    }),
    templateInput("AGR_METHOD", "Method", 6, "Work {{method}}{{note}}.", {
      parameters: {
        method: {
          type: "select",
          label: "Working method",
          options: [{ value: "hand", label: "By hand", text: "by hand" }],
        },
        note: { type: "text", label: "Note", required: false },
      },
    }),
  ],
};

const definition = new RequirementsDefinition(definitionInput);

const definitionWith = (templates) =>
  new RequirementsDefinition({ ...definitionInput, templates });

const template = (code) => definition.findTemplate(code);

const fenceWith = (parameters) =>
  new RequirementTemplate({ ...template("ACT_FENCE"), parameters });

const diary = {
  definition: definitionWith([
    templateInput("ACT_DIARY", "Diary", 1, "Keep a diary.", {
      scope: { level: "action" },
    }),
  ]),
  templateCode: "ACT_DIARY",
  subjectRefs: ["action:1"],
  parameterValues: {},
};

const unmatched = {
  definition: definitionWith([
    templateInput("ITEM_INSPECT", "Inspect", 1, "Inspect it.", {
      scope: { level: "item", match: { codes: ["ITEM_Z"] } },
    }),
  ]),
  templateCode: "ITEM_INSPECT",
  parameterValues: {},
};

const unmet = definitionWith(
  definitionInput.templates.map((entry) =>
    entry.code === "AGR_NOTICE"
      ? { ...entry, condition: "jsonata:false" }
      : entry,
  ),
);

const draftFirst = new AgreementLifecycle({
  create: { target: "draft" },
  states: {
    draft: { applicantVisible: false, requirementsEditable: true },
    offered: {},
  },
});

const unseededAgreement = (overrides = {}) =>
  Agreement.create({
    agreementNumber: "EXA900000001",
    code: "example-grant",
    clientRef: "abc-123",
    configVersion: "1.0.0",
    correlationId: "00000000-0000-4000-8000-000000000001",
    identifiers: { sbi: "900000001" },
    values: {
      application: {},
      startDate: "2027-01-01",
      endDate: "2029-12-31",
      actions: [
        { id: "action:1", code: "CODE_A" },
        { id: "action:2", code: "CODE_A" },
        { id: "action:3", code: "CODE_B" },
      ],
      items: [{ id: "item:1", code: "ITEM_A" }],
    },
    state: "draft",
    createdAt: "2026-11-01T09:00:00.000Z",
    lifecycle: draftFirst,
    requirementsDefinition: null,
    ...overrides,
  });

const createAgreement = (overrides = {}) =>
  unseededAgreement({ requirementsDefinition: definition, ...overrides });

const refusal = (statusCode, errorCode) =>
  expect.objectContaining({
    output: expect.objectContaining({
      statusCode,
      payload: expect.objectContaining({ errorCode }),
    }),
  });

const lifecycle = {
  assertRequirementsEditable: () => {},
  assertRequirementsCompleteIn: (agreement, state) =>
    draftFirst.assertRequirementsCompleteIn(agreement, state),
};

const edit = (agreement, overrides = {}) =>
  agreement.changeRequirements(lifecycle, "edit", {
    definition,
    requirementId: "requirement:3",
    revision: 1,
    template: template("ACT_FENCE"),
    parameterValues: { metres: 25 },
    actor,
    at,
    ...overrides,
  });

const add = (agreement, overrides = {}) =>
  agreement.changeRequirements(lifecycle, "add", {
    definition,
    templateCode: "AGR_NOTICE",
    subjectRefs: [],
    parameterValues: { days: 30 },
    actor,
    at,
    ...overrides,
  });

const restore = (agreement, command) =>
  agreement.changeRequirements(lifecycle, "restore", {
    definition,
    actor,
    at,
    ...command,
  });

const remove = (agreement, overrides = {}) =>
  agreement.changeRequirements(lifecycle, "remove", {
    definition,
    requirementId: "requirement:3",
    revision: 1,
    actor,
    at,
    ...overrides,
  });

const split = (agreement, overrides = {}) =>
  agreement.changeRequirements(lifecycle, "split", {
    definition,
    requirementId: "requirement:3",
    revision: 1,
    subjectRefs: ["action:2"],
    template: template("ACT_FENCE"),
    parameterValues: { metres: 40 },
    actor,
    at,
    ...overrides,
  });

const removedFrom = async (agreement, overrides) =>
  (await remove(agreement, overrides)).agreement;

const addedTo = async (agreement, overrides) =>
  (await add(agreement, overrides)).agreement;

const editedFrom = async (agreement) => (await edit(agreement)).agreement;

const longNote = "x".repeat(501);

const afterRemoval =
  (change, revision, overrides = {}) =>
  async (agreement) =>
    change(await removedFrom(agreement), { revision, ...overrides });

const staleEdit = (overrides) => async (agreement) =>
  edit(await editedFrom(agreement), {
    revision: 1,
    startedFrom: agreement.findRequirement("requirement:3").parameterValues,
    ...overrides,
  });

const cutting = definitionWith([
  templateInput(
    "AGR_CUT",
    "Cutting",
    1,
    "Cut from month {{from}} until month {{until}}.",
    {
      includedByDefault: true,
      parameters: {
        from: { type: "number", label: "From", defaultValue: 3 },
        until: { type: "number", label: "Until", defaultValue: 9 },
      },
    },
  ),
]);

// Someone else saves `theirs` over the seeded values, then the operator, who
// started from the seeded values, saves `yours`.
const editAfterTheirs = async (theirs, yours, overrides = {}) => {
  const seeded = await createAgreement({ requirementsDefinition: cutting });
  const command = {
    requirementId: "requirement:1",
    revision: 1,
    template: cutting.findTemplate("AGR_CUT"),
  };
  const { agreement: saved } = await edit(seeded, {
    ...command,
    parameterValues: theirs,
  });

  return edit(saved, {
    ...command,
    startedFrom: seeded.findRequirement("requirement:1").parameterValues,
    parameterValues: yours,
    ...overrides,
  });
};

const addOn = (templateCode, subjectRefs) => (agreement) =>
  add(agreement, {
    templateCode,
    subjectRefs,
    parameterValues: { detail: "x", days: 1 },
  });

const splitOff = (requirementId, subjectRefs) => (agreement) =>
  split(agreement, { requirementId, subjectRefs });

const missing = (field, label, type) => ({
  field,
  problem: "missing",
  label,
  type,
});

const subjectsError = (problem) => ({ field: "subjectRefs", problem });

describe("agreement requirements", () => {
  let agreement;

  beforeEach(async () => {
    agreement = await createAgreement();
  });

  it("adds the first requirement to an agreement its grant gave none", async () => {
    const { agreement: updated } = await add(await unseededAgreement());

    expect(updated.requirements.map(({ id }) => id)).toEqual(["requirement:1"]);
  });

  it("seeds the requirements the tests change", async () => {
    expect(
      agreement.requirements.map(({ id, templateCode, subjectRefs }) => [
        id,
        templateCode,
        subjectRefs,
      ]),
    ).toEqual([
      ["requirement:1", "AGR_FIXED", []],
      ["requirement:2", "ACT_RECORDS", ["action:1", "action:2"]],
      ["requirement:3", "ACT_FENCE", ["action:1", "action:2"]],
      ["requirement:4", "ACT_FENCE", ["action:3"]],
    ]);
  });

  describe.each([
    {
      statusCode: 404,
      errorCode: "REQUIREMENT_NOT_FOUND",
      cases: {
        "finding an unknown requirement": async (a) =>
          a.findRequirement("requirement:99"),
        "finding on an agreement with no requirements": async () =>
          (await unseededAgreement()).findRequirement("requirement:1"),
        "an edit of an unknown requirement": (a) =>
          edit(a, { requirementId: "requirement:99" }),
      },
    },
    {
      statusCode: 409,
      errorCode: "REQUIREMENT_NOT_EDITABLE",
      cases: {
        "an edit of fixed text": (a) =>
          edit(a, {
            requirementId: "requirement:1",
            template: template("AGR_FIXED"),
            parameterValues: {},
          }),
        "a split editing part of fixed text": (a) =>
          split(a, {
            requirementId: "requirement:2",
            template: template("ACT_RECORDS"),
            parameterValues: {},
          }),
      },
    },
    {
      statusCode: 409,
      errorCode: "MANDATORY_REQUIREMENT_NOT_REMOVABLE",
      cases: {
        "a removal of a mandatory requirement": (a) =>
          remove(a, { requirementId: "requirement:1" }),
        "a removal of a mandatory requirement from some subjects": (a) =>
          remove(a, {
            requirementId: "requirement:2",
            subjectRefs: ["action:2"],
          }),
      },
    },
    {
      statusCode: 412,
      errorCode: "REQUIREMENT_REVISION_CONFLICT",
      cases: {
        "a removal on a stale revision": (a) => remove(a, { revision: 3 }),
        "a split on a stale revision": (a) => split(a, { revision: 2 }),
      },
    },
    {
      statusCode: 409,
      errorCode: "REQUIREMENT_ALREADY_REMOVED",
      cases: {
        "a removal of one already removed": afterRemoval(remove, 2),
        "a stale removal of one someone else removed": afterRemoval(remove, 1),
        "a stale edit of one someone else removed": afterRemoval(edit, 1),
        "a stale split of one someone else removed": afterRemoval(split, 1),
        "an edit of a removed requirement until it is restored": afterRemoval(
          edit,
          2,
        ),
        "a tailored split of a removed requirement until it is restored":
          afterRemoval(split, 2),
        "a removal from some subjects of a removed requirement until it is restored":
          afterRemoval(remove, 2, { subjectRefs: ["action:2"] }),
      },
    },
    {
      statusCode: 409,
      errorCode: "REQUIREMENT_NOT_REMOVED",
      cases: {
        "a restore of one someone else restored, not as stale": async (a) => {
          const command = { requirementId: "requirement:3", revision: 2 };
          const { agreement: restored } = await restore(
            await removedFrom(a),
            command,
          );

          return restore(restored, command);
        },
        "a restore of one that is not removed": (a) =>
          restore(a, { requirementId: "requirement:3", revision: 1 }),
      },
    },
    {
      statusCode: 422,
      errorCode: "INVALID_REQUIREMENT_TEMPLATE",
      cases: {
        "an add of an unknown template": (a) =>
          add(a, { templateCode: "UNKNOWN" }),
        "an add of a mandatory template": (a) =>
          add(a, { templateCode: "AGR_FIXED" }),
        "an add of a template already seeded by default": (a) =>
          add(a, { templateCode: "ACT_FENCE" }),
      },
    },
    {
      statusCode: 422,
      errorCode: "INVALID_REQUIREMENT_SUBJECTS",
      cases: {
        "an add of subjects for an agreement-wide template": addOn(
          "AGR_NOTICE",
          ["action:1"],
        ),
        "an add of no subjects for an action template": addOn("ACT_EXTRA", []),
        "an add of a repeated subject": addOn("ACT_EXTRA", [
          "action:1",
          "action:1",
        ]),
        "an add of an item for an action template": addOn("ACT_EXTRA", [
          "item:1",
        ]),
        "an add of an unknown action": addOn("ACT_EXTRA", ["action:9"]),
      },
    },
    {
      statusCode: 422,
      errorCode: "INVALID_SPLIT_SUBJECTS",
      cases: {
        "a split of every subject": splitOff("requirement:3", [
          "action:1",
          "action:2",
        ]),
        "a split of no subject": splitOff("requirement:3", []),
        "a split of a repeated subject": splitOff("requirement:3", [
          "action:2",
          "action:2",
        ]),
        "a split of a subject it does not cover": splitOff("requirement:3", [
          "action:3",
        ]),
        "a split of the subject of a single-subject requirement": splitOff(
          "requirement:4",
          ["action:3"],
        ),
      },
    },
    {
      statusCode: 422,
      errorCode: "INVALID_REQUIREMENT_PARAMETERS",
      cases: {
        "invalid values for the split part": (a) =>
          split(a, { parameterValues: { metres: "many" } }),
      },
    },
  ])("refusing with $errorCode", ({ statusCode, errorCode, cases }) => {
    it.each(Object.entries(cases))(
      `refuses %s with a ${statusCode}`,
      async (_name, change) => {
        await expect(change(agreement)).rejects.toThrow(
          refusal(statusCode, errorCode),
        );
      },
    );
  });

  describe.each([
    {
      statusCode: 412,
      errorCode: "REQUIREMENT_REVISION_CONFLICT",
      cases: {
        "a stale edit, giving the wording and values saving it would have": {
          change: staleEdit({ parameterValues: { metres: 30 } }),
          payload: {
            mergedText: "Maintain 30 metres of fencing.",
            mergedValues: { metres: 30 },
          },
        },
        "a stale edit whose values are not complete, giving no wording": {
          change: staleEdit({ parameterValues: { metres: "many" } }),
          payload: { mergedText: null, mergedValues: { metres: "many" } },
        },
      },
    },
    {
      statusCode: 422,
      errorCode: "INVALID_REQUIREMENT_PARAMETERS",
      cases: {
        "an edit leaving values incomplete": {
          change: (a) => edit(a, { parameterValues: {} }),
          fieldErrors: [missing("metres", "Metres", "number")],
        },
        "an edit with values the parameters do not accept": {
          change: (a) =>
            edit(a, { parameterValues: { metres: 25, colour: "red" } }),
          fieldErrors: [
            {
              field: "colour",
              problem: "invalid",
              reason: "is not a parameter of this requirement",
            },
          ],
        },
        "a refused value, naming the parameter it belongs to": {
          change: (a) => edit(a, { parameterValues: { metres: "many" } }),
          fieldErrors: [
            {
              field: "metres",
              problem: "invalid",
              label: "Metres",
              reason: expect.any(String),
            },
          ],
        },
        "a missing choice, asking for it to be selected": {
          change: (a) =>
            add(a, { templateCode: "AGR_METHOD", parameterValues: {} }),
          fieldErrors: [missing("method", "Working method", "select")],
        },
        "a missing multiselect, giving the least it needs": {
          change: (a) =>
            edit(a, {
              template: fenceWith({
                metres: {
                  type: "multiselect",
                  label: "Features",
                  required: true,
                  minSelected: 3,
                  options: [{ value: "x", label: "X", text: "x" }],
                },
              }),
              parameterValues: {},
            }),
          fieldErrors: [
            { ...missing("metres", "Features", "multiselect"), minSelected: 3 },
          ],
        },
        "an add with incomplete values": {
          change: (a) => add(a, { parameterValues: {} }),
          fieldErrors: [missing("days", "Days", "number")],
        },
        "a split with values that store as the source's, on its first value": {
          change: (a) => split(a, { parameterValues: { metres: 10 } }),
          fieldErrors: [{ field: "metres", problem: "unchangedValues" }],
        },
      },
    },
    {
      statusCode: 422,
      errorCode: "INVALID_REQUIREMENT_SUBJECTS",
      cases: {
        "a removal from no subject": {
          change: (a) => remove(a, { subjectRefs: [] }),
          fieldErrors: [subjectsError("chooseSubjectsToRemove")],
        },
        "a removal from a repeated subject": {
          change: (a) => remove(a, { subjectRefs: ["action:2", "action:2"] }),
          fieldErrors: [subjectsError("chooseSubjectsToRemove")],
        },
        "a removal from a subject it does not cover": {
          change: (a) => remove(a, { subjectRefs: ["action:3"] }),
          fieldErrors: [subjectsError("chooseSubjectsToRemove")],
        },
        "an add without the actions an action template applies to": {
          change: (a) =>
            add(a, {
              templateCode: "ACT_EXTRA",
              subjectRefs: [],
              parameterValues: { detail: "x" },
            }),
          fieldErrors: [subjectsError("chooseSubjects")],
        },
      },
    },
    {
      statusCode: 409,
      errorCode: "REQUIREMENT_TEMPLATE_NOT_ADDABLE",
      cases: {
        "a second agreement-wide requirement from the same template": {
          change: async (a) => add(await addedTo(a)),
          payload: {
            title: "Give notice",
            reason: "already-included",
            subjectNoun: null,
          },
        },
        "a template whose every subject someone else has just covered": {
          change: async (a) =>
            add(
              await addedTo(a, {
                ...diary,
                subjectRefs: ["action:1", "action:2", "action:3"],
              }),
              { ...diary, subjectRefs: ["action:3"] },
            ),
          payload: {
            title: "Diary",
            reason: "all-subjects-covered",
            subjectNoun: { one: "action", other: "actions" },
          },
        },
        "an agreement-wide template whose condition does not hold": {
          change: (a) => add(a, { definition: unmet }),
          payload: {
            title: "Give notice",
            reason: "not-applicable",
            subjectNoun: null,
          },
        },
        "a template no subject of the agreement is eligible for": {
          change: (a) => add(a, { ...unmatched, subjectRefs: ["item:1"] }),
          payload: {
            title: "Inspect",
            reason: "not-applicable",
            subjectNoun: null,
          },
        },
      },
    },
    {
      statusCode: 409,
      errorCode: "REQUIREMENT_ALREADY_EXISTS",
      cases: {
        "subjects another requirement from the template already covers": {
          change: async (a) => add(await addedTo(a, diary), diary),
          fieldErrors: [subjectsError("alreadyApplies")],
        },
      },
    },
    {
      statusCode: 422,
      errorCode: "INVALID_REQUIREMENT_NOTE",
      cases: {
        "a note longer than 500 characters": {
          change: (a) => edit(a, { note: longNote }),
          fieldErrors: [{ field: "note", problem: "tooLong", maxLength: 500 }],
        },
      },
    },
    {
      statusCode: 422,
      errorCode: "INVALID_SPLIT_SUBJECTS",
      cases: {
        "a split taking every subject": {
          change: splitOff("requirement:3", ["action:1", "action:2"]),
          fieldErrors: [subjectsError("keepSomeSubjects")],
        },
        "a split taking no subject": {
          change: splitOff("requirement:3", []),
          fieldErrors: [subjectsError("chooseSubjectsToSplit")],
        },
      },
    },
  ])(
    "refusing with $errorCode and its field errors",
    ({ statusCode, errorCode, cases }) => {
      it.each(Object.entries(cases))(
        `refuses %s with a ${statusCode} and its field errors`,
        async (_name, { change, payload, fieldErrors }) => {
          const thrown = await change(agreement).catch((error) => error);

          expect(thrown.output).toMatchObject({
            statusCode,
            payload: { errorCode, ...payload },
          });
          expect(thrown.output.payload.fieldErrors).toEqual(fieldErrors);
          expect(thrown.data).toMatchObject({ logLevel: "info" });
        },
      );
    },
  );

  it.each([
    {
      name: "an edit's values in template order, then the note, under the first problem's code",
      change: (a) =>
        edit(a, {
          template: fenceWith({
            width: { type: "number", label: "Width", required: true, min: 1 },
            colour: { type: "text", label: "Colour", required: true },
          }),
          parameterValues: { width: 0, unknown: "x" },
          note: longNote,
        }),
      errorCode: "INVALID_REQUIREMENT_PARAMETERS",
      fields: ["width", "colour", "unknown", "note"],
    },
    {
      name: "a nested value straight after the select that offers it",
      change: (a) =>
        edit(a, {
          template: fenceWith({
            method: {
              type: "select",
              label: "Method",
              options: [
                {
                  value: "post",
                  label: "Post and rail",
                  text: "post and rail {{posts}}",
                  parameters: {
                    posts: { type: "number", label: "Posts", min: 1 },
                  },
                },
              ],
            },
            colour: { type: "text", label: "Colour", required: true },
          }),
          parameterValues: { method: "post", posts: 0 },
        }),
      errorCode: "INVALID_REQUIREMENT_PARAMETERS",
      fields: ["method.posts", "colour"],
    },
    {
      name: "an add's subjects, then its values, then its note",
      change: (a) =>
        add(a, {
          templateCode: "ACT_EXTRA",
          subjectRefs: [],
          parameterValues: {},
          note: longNote,
        }),
      errorCode: "INVALID_REQUIREMENT_SUBJECTS",
      fields: ["subjectRefs", "detail", "note"],
    },
    {
      name: "a split's subjects with its unchanged values and its note",
      change: (a) =>
        split(a, {
          subjectRefs: ["action:1", "action:2"],
          parameterValues: { metres: 10 },
          note: longNote,
        }),
      errorCode: "INVALID_SPLIT_SUBJECTS",
      fields: ["subjectRefs", "metres", "note"],
    },
    {
      name: "a removal's subjects with its note",
      change: (a) => remove(a, { subjectRefs: [], note: longNote }),
      errorCode: "INVALID_REQUIREMENT_SUBJECTS",
      fields: ["subjectRefs", "note"],
    },
  ])(
    "reports every problem at once, listing $name",
    async ({ change, errorCode, fields }) => {
      const thrown = await change(agreement).catch((error) => error);

      expect(thrown.output.payload.errorCode).toBe(errorCode);
      expect(
        thrown.output.payload.fieldErrors.map(({ field }) => field),
      ).toEqual(fields);
    },
  );

  it.each([
    { code: "AGR_METHOD", values: {}, missing: ["method"] },
    { code: "AGR_METHOD", values: { method: "hand" }, missing: [] },
    { code: "AGR_METHOD", values: { method: "" }, missing: ["method"] },
    { code: "AGR_METHOD", values: { note: "optional" }, missing: ["method"] },
    { code: "AGR_NOTICE", values: {}, missing: ["days"] },
    { code: "AGR_FIXED", values: {}, missing: [] },
  ])(
    "names and counts the required values $values leaves out of $code",
    ({ code, values, missing: absent }) => {
      expect(template(code).missingFields(values)).toEqual(absent);
      expect(template(code).countMissing(values)).toBe(absent.length);
    },
  );

  describe("editRequirement", () => {
    it("words the new values, bumps the revision and records the change", async () => {
      const result = await edit(agreement, { note: "Agreed on site" });

      expect(result.before).toBe(
        agreement.requirements.find(({ id }) => id === "requirement:3"),
      );
      expect(result.after).toMatchObject({
        id: "requirement:3",
        revision: 2,
        status: "complete",
        parameterValues: { metres: 25 },
        lastModifiedBy: actor,
        lastModifiedAt: at,
        changeHistory: [
          {
            revision: 2,
            action: "edited",
            actor,
            timestamp: at,
            values: { before: { metres: 10 }, after: { metres: 25 } },
            note: "Agreed on site",
          },
        ],
      });
      expect(result.agreement.findRequirement("requirement:3")).toStrictEqual(
        result.after,
      );
    });

    it.each([
      {
        name: "values that store as they already are",
        prepare: async (a) => a,
        overrides: { parameterValues: { metres: 10 } },
      },
      {
        name: "a stale save of the values the latest revision has",
        prepare: editedFrom,
        overrides: { revision: 1 },
      },
    ])("records nothing for $name", async ({ prepare, overrides }) => {
      const base = await prepare(agreement);

      const result = await edit(base, overrides);

      expect(result.unchanged).toBe(true);
      expect(result.after).toBe(result.before);
      expect(result.agreement).toBe(base);
    });

    it.each([
      {
        name: "unchanged values",
        prepare: async (a) => a,
        overrides: { parameterValues: { metres: 10 }, note: "Checked on site" },
        revision: 2,
        values: { metres: 10 },
      },
      {
        name: "a stale save of the latest values on the latest revision",
        prepare: editedFrom,
        overrides: { revision: 1, note: "Confirmed with the applicant" },
        revision: 3,
        values: { metres: 25 },
      },
    ])(
      "records a note given with $name",
      async ({ prepare, overrides, revision, values }) => {
        const base = await prepare(agreement);

        const result = await edit(base, overrides);

        expect(result.unchanged).toBeUndefined();
        expect(result.agreement.version).toBe(base.version + 1);
        expect(result.after.revision).toBe(revision);
        expect(result.after.changeHistory.at(-1)).toMatchObject({
          revision,
          action: "edited",
          values: { before: values, after: values },
          note: overrides.note,
        });
      },
    );

    describe("begun at an earlier revision", () => {
      it("keeps the other person's change to a value the operator left alone", async () => {
        const thrown = await editAfterTheirs(
          { from: 4, until: 9 },
          { from: 3, until: 10 },
        ).catch((error) => error);

        expect(thrown.output).toMatchObject({
          statusCode: 412,
          payload: {
            errorCode: "REQUIREMENT_REVISION_CONFLICT",
            mergedText: "Cut from month 4 until month 10.",
            mergedValues: { from: 4, until: 10 },
          },
        });
      });

      it("keeps the operator's value where both changed it", async () => {
        const thrown = await editAfterTheirs(
          { from: 4, until: 9 },
          { from: 5, until: 9 },
        ).catch((error) => error);

        expect(thrown.output.payload).toMatchObject({
          mergedText: "Cut from month 5 until month 9.",
          mergedValues: { from: 5, until: 9 },
        });
      });

      it("keeps the operator's clearing of a value", async () => {
        const thrown = await editAfterTheirs(
          { from: 4, until: 9 },
          { from: 3, until: "" },
        ).catch((error) => error);

        expect(thrown.output.payload).toMatchObject({
          mergedText: null,
          mergedValues: { from: 4 },
        });
      });

      it("is no conflict when the merged values are the other person's", async () => {
        const result = await editAfterTheirs(
          { from: 4, until: 10 },
          { from: 3, until: 10 },
        );

        expect(result.unchanged).toBe(true);
      });

      it("saves the merged values with a note when they are the other person's", async () => {
        const result = await editAfterTheirs(
          { from: 4, until: 10 },
          { from: 3, until: 10 },
          { note: "Agreed" },
        );

        expect(result.after).toMatchObject({
          revision: 3,
          parameterValues: { from: 4, until: 10 },
          changeHistory: [{}, { revision: 3, note: "Agreed" }],
        });
      });
    });

    it("leaves the note out of the change when none is given", async () => {
      const { after } = await edit(agreement);

      expect(after.changeHistory[0]).not.toHaveProperty("note");
    });

    it("moves the agreement on a version without changing its state", async () => {
      const { agreement: updated } = await edit(agreement);

      expect(updated).toBeInstanceOf(Agreement);
      expect(updated.version).toBe(agreement.version + 1);
      expect(updated.state).toBe("draft");
      expect(updated.updatedAt).toBe(at);
      expect(updated.actions).toEqual(agreement.actions);
    });

    it("does not change the agreement it was given", async () => {
      const before = structuredClone(agreement.requirements);

      await edit(agreement);

      expect(agreement.requirements).toEqual(before);
    });
  });

  describe("removeRequirement", () => {
    it("excludes it, keeping its content, and records the removal", async () => {
      const { agreement: updated, after } = await remove(agreement, {
        note: "Not needed",
      });

      expect(after).toMatchObject({
        included: false,
        revision: 2,
        parameterValues: { metres: 10 },
        changeHistory: [{ revision: 2, action: "removed", note: "Not needed" }],
      });
      expect(after.changeHistory.at(-1)).not.toHaveProperty("values");
      expect(updated.version).toBe(agreement.version + 1);
      expect(updated.state).toBe("draft");
      expect(updated.requirements).toHaveLength(4);
    });
  });

  describe("removing a requirement from some of its subjects", () => {
    it("moves those subjects to a new removed requirement, naming them in both histories", async () => {
      const result = await remove(agreement, { subjectRefs: ["action:2"] });

      expect(result.after).toMatchObject({
        id: "requirement:3",
        revision: 2,
        included: true,
        subjectRefs: ["action:1"],
        parameterValues: { metres: 10 },
      });
      expect(result.after.changeHistory.at(-1)).toEqual({
        revision: 2,
        action: "removed",
        actor,
        timestamp: at,
        subjectRefs: ["action:2"],
        splitRequirementId: "requirement:5",
      });
      expect(result.split).toMatchObject({
        id: "requirement:5",
        revision: 1,
        included: false,
        subjectRefs: ["action:2"],
        splitFromId: "requirement:3",
        parameterValues: { metres: 10 },
        changeHistory: [
          {
            revision: 1,
            action: "removed",
            actor,
            timestamp: at,
            subjectRefs: ["action:2"],
            splitFromId: "requirement:3",
          },
        ],
      });
      expect(result.agreement.requirements).toHaveLength(
        agreement.requirements.length + 1,
      );
    });

    it("removes the whole requirement when every subject is named", async () => {
      const result = await remove(agreement, {
        subjectRefs: ["action:2", "action:1"],
      });

      expect(result.split).toBeUndefined();
      expect(result.after).toMatchObject({
        included: false,
        subjectRefs: ["action:1", "action:2"],
      });
    });

    it("restores the removed part as its own requirement, for its own subjects", async () => {
      const { after } = await restore(
        await removedFrom(agreement, { subjectRefs: ["action:2"] }),
        { requirementId: "requirement:5", revision: 1 },
      );

      expect(after).toMatchObject({
        id: "requirement:5",
        included: true,
        subjectRefs: ["action:2"],
      });
      expect(after.changeHistory.at(-1)).toMatchObject({
        revision: 2,
        action: "restored",
        subjectRefs: ["action:2"],
      });
      expect(after.changeHistory.at(-1)).not.toHaveProperty("values");
    });
  });

  describe("restoreRequirement", () => {
    it("includes it again and records the restore", async () => {
      const { agreement: restored, after } = await restore(
        await removedFrom(agreement),
        { requirementId: "requirement:3", revision: 2 },
      );

      expect(after).toMatchObject({ included: true, revision: 3 });
      expect(after.changeHistory.at(-1)).toEqual({
        revision: 3,
        action: "restored",
        actor,
        timestamp: at,
      });
      expect(restored.version).toBe(agreement.version + 2);
    });

    it("is neither offered nor done once its template covers its subjects again", async () => {
      const removed = await removedFrom(await addedTo(agreement), {
        requirementId: "requirement:5",
      });
      const readded = await addedTo(removed);
      const removedRequirement = readded.requirements.find(
        ({ id }) => id === "requirement:5",
      );

      expect(
        availableChanges(removedRequirement, readded.requirements).restore,
      ).toBe(false);
      expect(addedAgainOf(removedRequirement, readded.requirements)).toEqual({
        requirementId: "requirement:6",
        subjectRefs: [],
      });
      await expect(
        restore(readded, { requirementId: "requirement:5", revision: 2 }),
      ).rejects.toThrow(refusal(409, "REQUIREMENT_ALREADY_COVERED"));
    });
  });

  describe("addedAgainOf", () => {
    it("names the requirement covering a removed one again, and the subjects it covers", async () => {
      const added = await addedTo(agreement, {
        ...diary,
        subjectRefs: ["action:1", "action:2"],
      });
      const readded = await addedTo(
        await removedFrom(added, { requirementId: "requirement:5" }),
        { ...diary, subjectRefs: ["action:2", "action:3"] },
      );
      const find = (id) =>
        readded.requirements.find((requirement) => requirement.id === id);

      expect(addedAgainOf(find("requirement:5"), readded.requirements)).toEqual(
        { requirementId: "requirement:6", subjectRefs: ["action:2"] },
      );
      expect(
        addedAgainOf(find("requirement:6"), readded.requirements),
      ).toBeNull();
    });

    it("answers null for a removed requirement nothing covers again", async () => {
      const removed = await removedFrom(agreement);

      expect(
        addedAgainOf(
          removed.requirements.find(({ id }) => id === "requirement:3"),
          removed.requirements,
        ),
      ).toBeNull();
    });
  });

  describe("addRequirement", () => {
    it.each([
      ["another grant", { code: "another-grant" }],
      ["another major version", { configVersion: "2.0.0" }],
    ])(
      "refuses requirements from the definition of %s",
      async (_name, overrides) => {
        await expect(
          add(agreement, {
            definition: new RequirementsDefinition({
              ...definitionInput,
              ...overrides,
            }),
          }),
        ).rejects.toThrow(
          "(example-grant 1.0.0) cannot take requirements from",
        );
      },
    );

    it("adds from a later definition of its major version", async () => {
      const { after } = await add(agreement, {
        definition: new RequirementsDefinition({
          ...definitionInput,
          configVersion: "1.3.0",
        }),
      });

      expect(after.templateConfigVersion).toBe("1.3.0");
    });

    it("adds a complete requirement with the next identity", async () => {
      const { agreement: updated, after } = await add(agreement, {
        note: "Requested by applicant",
      });

      expect(after).toMatchObject({
        id: "requirement:5",
        revision: 1,
        templateCode: "AGR_NOTICE",
        origin: "added",
        subjectRefs: [],
        included: true,
        status: "complete",
        parameterValues: { days: 30 },
        lastModifiedBy: actor,
        lastModifiedAt: at,
        changeHistory: [
          {
            revision: 1,
            action: "added",
            actor,
            timestamp: at,
            values: { before: null, after: { days: 30 } },
            note: "Requested by applicant",
          },
        ],
      });
      expect(updated.requirements.at(-1)).toStrictEqual(after);
      expect(updated.version).toBe(agreement.version + 1);
      expect(updated.state).toBe("draft");
    });

    it("never reuses the identity of a removed requirement", async () => {
      const removed = await removedFrom(await addedTo(agreement), {
        requirementId: "requirement:5",
      });

      const { after } = await add(removed);

      expect(after.id).toBe("requirement:6");
    });

    it("numbers on from its requirements, not a requirement sequence it once stored", async () => {
      const document = agreement.toDocument();
      const stored = Agreement.fromDocument({
        ...document,
        identitySequence: { ...document.identitySequence, requirement: 9 },
      });

      const { agreement: added, after } = await add(stored);

      expect(after.id).toBe("requirement:5");
      expect(added.toDocument().identitySequence).toStrictEqual(
        document.identitySequence,
      );
    });

    it("never reuses an identity across removes, restores, splits and adds", async () => {
      const stored = (changed) => Agreement.fromDocument(changed.toDocument());
      const { agreement: added, after: notice } = await add(agreement);
      const removed = stored(
        await removedFrom(added, { requirementId: notice.id }),
      );
      const { agreement: splitUp, split: part } = await split(removed);
      const restored = stored(
        (await restore(splitUp, { requirementId: notice.id, revision: 2 }))
          .agreement,
      );
      const partRemoved = stored(
        await removedFrom(restored, { requirementId: part.id }),
      );
      const { agreement: final, after: extra } = await add(partRemoved, {
        templateCode: "ACT_EXTRA",
        subjectRefs: ["action:1"],
        parameterValues: { detail: "clear the ditch" },
      });

      expect([notice.id, part.id, extra.id]).toEqual([
        "requirement:5",
        "requirement:6",
        "requirement:7",
      ]);
      const ids = final.requirements.map(({ id }) => id);
      expect(new Set(ids).size).toBe(ids.length);
    });

    it("adds a template that allows many more than once for a subject", async () => {
      const options = {
        templateCode: "ACT_EXTRA",
        subjectRefs: ["action:1"],
        parameterValues: { detail: "clear the ditch" },
      };
      const { agreement: twice, after } = await add(
        await addedTo(agreement, options),
        options,
      );

      expect(after).toMatchObject({
        id: "requirement:6",
        subjectRefs: ["action:1"],
        parameterValues: { detail: "clear the ditch" },
      });
      expect(twice.requirements).toHaveLength(6);
    });
  });

  describe("splitRequirement", () => {
    it("splits the chosen subjects into a new requirement with new values", async () => {
      const result = await split(agreement, { note: "Different length" });

      expect(result.before.subjectRefs).toEqual(["action:1", "action:2"]);
      expect(result.after).toMatchObject({
        id: "requirement:3",
        revision: 2,
        subjectRefs: ["action:1"],
        parameterValues: { metres: 10 },
        changeHistory: [
          {
            revision: 2,
            action: "split",
            note: "Different length",
            subjectRefs: ["action:2"],
            splitRequirementId: "requirement:5",
          },
        ],
      });
      expect(result.after.changeHistory.at(-1)).not.toHaveProperty("values");
      expect(result.split).toMatchObject({
        id: "requirement:5",
        revision: 1,
        splitFromId: "requirement:3",
        templateCode: "ACT_FENCE",
        origin: "seeded",
        subjectRefs: ["action:2"],
        included: true,
        status: "complete",
        parameterValues: { metres: 40 },
        lastModifiedBy: actor,
        lastModifiedAt: at,
        changeHistory: [
          {
            revision: 1,
            action: "split",
            actor,
            timestamp: at,
            values: { before: { metres: 10 }, after: { metres: 40 } },
            note: "Different length",
            subjectRefs: ["action:2"],
            splitFromId: "requirement:3",
          },
        ],
      });
      expect(result.agreement.requirements.map(({ id }) => id)).toEqual([
        "requirement:1",
        "requirement:2",
        "requirement:3",
        "requirement:4",
        "requirement:5",
      ]);
      expect(result.agreement.version).toBe(agreement.version + 1);
      expect(result.agreement.state).toBe("draft");
    });
  });

  describe("findTemplateAddability", () => {
    const addable = async (target) =>
      (await findTemplateAddability(target, definition)).addable.map(
        ({ template: { code }, eligibleSubjectRefs }) => ({
          code,
          eligibleSubjectRefs,
        }),
      );

    it("offers only optional templates, each with the subjects it may cover", async () => {
      await expect(addable(agreement)).resolves.toEqual([
        { code: "AGR_NOTICE", eligibleSubjectRefs: [] },
        {
          code: "ACT_EXTRA",
          eligibleSubjectRefs: ["action:1", "action:2", "action:3"],
        },
        { code: "AGR_METHOD", eligibleSubjectRefs: [] },
      ]);
    });

    it("does not offer an agreement-wide template whose condition does not hold", async () => {
      const { addable: offered, notAddable } = await findTemplateAddability(
        agreement,
        unmet,
      );

      expect(offered.map(({ template: { code } }) => code)).not.toContain(
        "AGR_NOTICE",
      );
      expect(notAddable).toContainEqual({
        code: "AGR_NOTICE",
        title: "Give notice",
        reason: "not-applicable",
        subjectNoun: null,
      });
    });

    it("stops offering an agreement-wide template once included, until removed", async () => {
      const added = await addedTo(agreement);
      const removed = await removedFrom(added, {
        requirementId: "requirement:5",
      });

      await expect(addable(added)).resolves.toEqual([
        expect.objectContaining({ code: "ACT_EXTRA" }),
        expect.objectContaining({ code: "AGR_METHOD" }),
      ]);
      await expect(addable(removed)).resolves.toEqual([
        expect.objectContaining({ code: "AGR_NOTICE" }),
        expect.objectContaining({ code: "ACT_EXTRA" }),
        expect.objectContaining({ code: "AGR_METHOD" }),
      ]);
    });

    it("keeps offering every subject to a template that allows many", async () => {
      const added = await addedTo(agreement, {
        templateCode: "ACT_EXTRA",
        subjectRefs: ["action:1"],
        parameterValues: { detail: "clear the ditch" },
      });

      await expect(addable(added)).resolves.toContainEqual({
        code: "ACT_EXTRA",
        eligibleSubjectRefs: ["action:1", "action:2", "action:3"],
      });
    });
  });

  describe("assertValidRequirements", () => {
    it("answers a valid agreement", async () => {
      expect(assertValidRequirements(agreement)).toBe(agreement);
    });

    it("raises a server error for a requirement covering an unknown subject", async () => {
      const invalid = new Agreement({
        ...agreement,
        requirements: agreement.requirements.map((requirement) =>
          requirement.id === "requirement:4"
            ? new Requirement({ ...requirement, subjectRefs: ["action:9"] })
            : requirement,
        ),
      });

      expect(() => assertValidRequirements(invalid)).toThrow(
        expect.objectContaining({
          message: expect.stringContaining(
            'Agreement "EXA900000001" requirements are invalid',
          ),
          output: expect.objectContaining({ statusCode: 500 }),
        }),
      );
    });
  });

  describe("the reason each change asks for", () => {
    const asking = (comment) =>
      new RequirementsDefinition({
        ...definitionInput,
        comments: {
          edit: comment,
          add: comment,
          split: comment,
          remove: comment,
          restore: comment,
        },
      });
    const mandatory = asking({ label: "Explain this change", mandatory: true });
    const optional = asking({
      label: "Comment",
      helpText: "Say why.",
      mandatory: false,
    });
    const none = asking(null);

    const changes = {
      edit,
      add,
      split,
      remove,
      restore: async (a, overrides) =>
        restore(await removedFrom(a), {
          requirementId: "requirement:3",
          revision: 2,
          ...overrides,
        }),
    };
    const kinds = Object.keys(changes);
    const reasonRefused = (problem) =>
      expect.objectContaining({
        output: expect.objectContaining({
          statusCode: 422,
          payload: expect.objectContaining({
            errorCode: "INVALID_REQUIREMENT_NOTE",
            fieldErrors: [expect.objectContaining({ field: "note", problem })],
          }),
        }),
      });

    it.each(kinds)("refuses a %s without a mandatory reason", async (kind) => {
      await expect(
        changes[kind](agreement, { definition: mandatory }),
      ).rejects.toEqual(reasonRefused("required"));
    });

    it.each(kinds)(
      "refuses a %s with a blank mandatory reason",
      async (kind) => {
        await expect(
          changes[kind](agreement, { definition: mandatory, note: "  " }),
        ).rejects.toEqual(reasonRefused("required"));
      },
    );

    it.each(kinds)("records a %s with its mandatory reason", async (kind) => {
      const { after, split: part } = await changes[kind](agreement, {
        definition: mandatory,
        note: "Agreed on site",
      });

      expect((part ?? after).changeHistory.at(-1).note).toBe("Agreed on site");
    });

    it.each(kinds)("makes a %s without an optional reason", async (kind) => {
      const { after } = await changes[kind](agreement, {
        definition: optional,
      });

      expect(after.changeHistory.at(-1)).not.toHaveProperty("note");
    });

    it.each(kinds)(
      "refuses a %s with a mandatory reason too long",
      async (kind) => {
        await expect(
          changes[kind](agreement, { definition: mandatory, note: longNote }),
        ).rejects.toEqual(reasonRefused("tooLong"));
      },
    );

    it.each(kinds)("makes a %s asking no reason", async (kind) => {
      const { after } = await changes[kind](agreement, { definition: none });

      expect(after.changeHistory.at(-1)).not.toHaveProperty("note");
    });

    it.each(kinds)("refuses a reason for a %s that asks none", async (kind) => {
      await expect(
        changes[kind](agreement, { definition: none, note: "Agreed" }),
      ).rejects.toMatchObject({
        output: {
          statusCode: 422,
          payload: { errorCode: "INVALID_REQUIREMENT_NOTE" },
        },
      });
    });

    it("records nothing for an edit changing nothing, before asking its mandatory reason", async () => {
      const result = await edit(agreement, {
        definition: mandatory,
        parameterValues: { metres: 10 },
      });

      expect(result.unchanged).toBe(true);
    });

    it("records a mandatory reason given with unchanged values", async () => {
      const result = await edit(agreement, {
        definition: mandatory,
        parameterValues: { metres: 10 },
        note: "Checked on site",
      });

      expect(result.after.changeHistory.at(-1)).toMatchObject({
        action: "edited",
        note: "Checked on site",
      });
    });

    it("answers a missing mandatory reason with the values' problems", async () => {
      const error = await edit(agreement, {
        definition: mandatory,
        parameterValues: {},
      }).catch((refused) => refused);

      expect(
        error.output.payload.fieldErrors.map(({ field }) => field),
      ).toEqual(["metres", "note"]);
    });
  });

  describe("changeRequirements", () => {
    it("changes nothing while the lifecycle refuses requirement changes", async () => {
      const locked = new Error("not editable");
      const refusing = {
        assertRequirementsEditable: () => {
          throw locked;
        },
      };

      await expect(
        agreement.changeRequirements(refusing, "remove", {
          requirementId: "requirement:3",
          revision: 1,
          actor,
          at,
        }),
      ).rejects.toBe(locked);
    });

    it("accepts a note of 500 characters", async () => {
      const { after } = await edit(agreement, { note: "x".repeat(500) });

      expect(after.changeHistory.at(-1).note).toHaveLength(500);
    });

    describe("created into a state the applicant sees", () => {
      const withoutDefault = definitionWith([
        {
          ...definitionInput.templates.find(({ code }) => code === "ACT_FENCE"),
          parameters: { metres: { type: "number", label: "Metres" } },
        },
      ]);
      const seedInto = (state, requirementsDefinition) =>
        unseededAgreement({ state, requirementsDefinition });

      it("refuses requirements seeded incomplete", async () => {
        await expect(seedInto("offered", withoutDefault)).rejects.toThrow(
          IncompleteAgreementRequirementsError,
        );
      });

      it("seeds requirements that are complete", async () => {
        const seeded = await seedInto("offered", definition);

        expect(seeded.state).toBe("offered");
        expect(seeded.requirements.length).toBeGreaterThan(0);
      });

      it("refuses a change that leaves it with an incomplete requirement", async () => {
        const draft = await seedInto("draft", withoutDefault);
        const shown = new Agreement({ ...draft, state: "offered" });

        await expect(
          remove(shown, { requirementId: "requirement:1" }),
        ).rejects.toThrow(IncompleteAgreementRequirementsError);
      });

      it("seeds incomplete requirements into a hidden state", async () => {
        const seeded = await seedInto("draft", withoutDefault);

        expect(seeded.requirements.map(({ status }) => status)).toContain(
          "incomplete",
        );
      });
    });
  });

  const changeKinds = ["edit", "remove", "removeSome", "restore", "split"];
  const both = ["action:1", "action:2"];

  it.each([
    {
      name: "an included editable optional requirement on two subjects",
      requirement: { included: true, editable: true, mandatory: false },
      allowed: ["edit", "remove", "removeSome", "split"],
    },
    {
      name: "included fixed mandatory text",
      requirement: { included: true, editable: false, mandatory: true },
      allowed: [],
    },
    {
      name: "included fixed optional text, which may only be removed",
      requirement: { included: true, editable: false, mandatory: false },
      allowed: ["remove", "removeSome"],
    },
    {
      name: "a removed requirement",
      requirement: { included: false, editable: true, mandatory: false },
      allowed: ["restore"],
    },
    {
      name: "a requirement on one subject",
      requirement: {
        included: true,
        editable: true,
        mandatory: false,
        subjectRefs: ["action:1"],
      },
      allowed: ["edit", "remove"],
    },
  ])("answers what may change on $name", ({ requirement, allowed }) => {
    const subject = new Requirement({ subjectRefs: both, ...requirement });

    expect(availableChanges(subject, [subject])).toEqual(
      Object.fromEntries(
        changeKinds.map((kind) => [kind, allowed.includes(kind)]),
      ),
    );
  });

  it.each([
    ["an edit", edit],
    ["a split", split],
  ])(
    "refuses as a server fault %s worded by another template",
    async (_name, change) => {
      await expect(
        change(agreement, { template: template("ACT_EXTRA") }),
      ).rejects.toThrow(
        expect.objectContaining({
          message:
            'Requirement "requirement:3" was recorded from "ACT_FENCE", not "ACT_EXTRA"',
          output: expect.objectContaining({ statusCode: 500 }),
        }),
      );
    },
  );
});
