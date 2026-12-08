import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RequirementTemplate } from "./requirement-definitions/requirement-template.js";
import { Requirement } from "./requirement.js";

const stored = JSON.parse(
  readFileSync(
    new URL(
      "../../../test/fixtures/requirements/stored-agreement.json",
      import.meta.url,
    ),
  ),
);

const actor = { id: "operator-1", name: "Sam Operator" };
const at = "2026-12-01T10:00:00.000Z";
const fencing = (metres) => `Maintain ${metres} metres of fencing.`;

const template = new RequirementTemplate({
  code: "ACT_FENCE",
  components: [
    { component: "paragraph", text: "Maintain {{metres}} metres of fencing." },
  ],
  parameters: { metres: { type: "number", label: "Metres", required: true } },
});

const methodTemplate = new RequirementTemplate({
  code: "ACT_METHOD",
  components: [{ component: "paragraph", text: "Work {{method}}." }],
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
          parameters: { tool: { type: "text", label: "Tool", required: true } },
        },
        {
          value: "machine",
          label: "By machine",
          text: "by machine on {{fuel}}",
          parameters: { fuel: { type: "text", label: "Fuel", required: true } },
        },
      ],
    },
  },
});

const document = (overrides = {}) => ({
  id: "requirement:2",
  revision: 1,
  templateCode: "ACT_FENCE",
  templateConfigVersion: "1.0.0",
  subjectRefs: ["action:1", "action:2"],
  origin: "seeded",
  mandatory: false,
  allowMultiple: false,
  editable: true,
  included: true,
  status: "complete",
  parameterValues: { metres: 20 },
  lastModifiedBy: null,
  lastModifiedAt: null,
  changeHistory: [],
  ...overrides,
});

const requirement = (overrides) =>
  Requirement.fromDocument(document(overrides));

const entry = (overrides) => ({
  revision: 2,
  action: "edited",
  actor,
  timestamp: at,
  ...overrides,
});

const NULLABLE = [
  /^lastModifiedBy$/,
  /^lastModifiedAt$/,
  /^changeHistory\.\d+\.values\.before$/,
];

const pathsWhere = (value, test, path = []) => {
  if (test(value)) {
    return [path.join(".")];
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, nested]) =>
      pathsWhere(nested, test, [...path, key]),
    );
  }
  return [];
};

const worded = (metres) => ({
  status: "complete",
  parameterValues: { metres },
});

const edited = (revision, before, after) =>
  entry({ revision, values: { before, after } });

describe("Requirement", () => {
  describe("as stored", () => {
    it.each(stored.requirements.map((doc) => [doc.id, doc]))(
      "stores %s exactly as it was read",
      (_id, doc) => {
        expect(JSON.stringify(Requirement.fromDocument(doc).toDocument())).toBe(
          JSON.stringify(doc),
        );
      },
    );

    const changed = requirement()
      .recordAddition({ actor, at })
      .edit(worded(30), { actor, at })
      .removeFrom(["action:2"], { partId: "requirement:9", actor, at });

    it.each([
      ...stored.requirements.map((doc) => [`stored ${doc.id}`, doc]),
      ["a seeded requirement", requirement()],
      ["a source a part was carved out of", changed.source],
      ["the part carved out", changed.part],
      ["a restored part", changed.part.restore({ actor, at })],
    ])(
      "writes no undefined, and null only where a field may be null, for %s",
      (_name, source) => {
        const written = (
          source instanceof Requirement
            ? source
            : Requirement.fromDocument(source)
        ).toDocument();

        expect(pathsWhere(written, (value) => value === undefined)).toEqual([]);
        expect(
          pathsWhere(written, (value) => value === null).filter(
            (path) => !NULLABLE.some((pattern) => pattern.test(path)),
          ),
        ).toEqual([]);
      },
    );

    it.each([
      ["splitFromId", requirement().toDocument()],
      ["note", changed.source.toDocument().changeHistory.at(-1)],
    ])("leaves out an absent %s", (key, written) => {
      expect(Object.hasOwn(written, key)).toBe(false);
    });

    it("writes a copy the requirement does not share", () => {
      const held = requirement();
      const written = held.toDocument();
      written.subjectRefs.push("action:9");
      written.parameterValues.metres = 99;

      expect(held.subjectRefs).toEqual(["action:1", "action:2"]);
      expect(held.parameterValues).toEqual({ metres: 20 });
    });
  });

  describe("standing", () => {
    const none = {
      incomplete: false,
      tailored: false,
      added: false,
      removed: false,
    };

    // A required A and an optional B.
    const pair = new RequirementTemplate({
      code: "ACT_PAIR",
      components: [{ component: "paragraph", text: "{{a}} {{b}}" }],
      parameters: {
        a: { type: "text", label: "A", required: true },
        b: { type: "text", label: "B", required: false },
      },
    });
    // A required A and a required B.
    const both = new RequirementTemplate({
      code: "ACT_BOTH",
      components: [{ component: "paragraph", text: "{{a}} {{b}}" }],
      parameters: {
        a: { type: "text", label: "A", required: true },
        b: { type: "text", label: "B", required: true },
      },
    });

    it.each([
      ["a seeded requirement as drafted", {}, none],
      [
        "an incomplete requirement",
        { status: "incomplete", parameterValues: {} },
        { ...none, incomplete: true },
      ],
      [
        "a seeded requirement whose seeded value someone changed",
        { changeHistory: [edited(2, { metres: 10 }, { metres: 20 })] },
        { ...none, tailored: true },
      ],
      [
        "a seeded requirement someone completed",
        { changeHistory: [edited(2, {}, { metres: 20 })] },
        none,
      ],
      [
        "a completed requirement someone then changed",
        {
          parameterValues: { metres: 30 },
          changeHistory: [
            edited(2, {}, { metres: 20 }),
            edited(3, { metres: 20 }, { metres: 30 }),
          ],
        },
        { ...none, tailored: true },
      ],
      [
        "a completed requirement changed back to its first completion",
        {
          changeHistory: [
            edited(2, {}, { metres: 20 }),
            edited(3, { metres: 20 }, { metres: 30 }),
            edited(4, { metres: 30 }, { metres: 20 }),
          ],
        },
        none,
      ],
      [
        "a seeded requirement changed back to its seeded values",
        {
          changeHistory: [
            edited(2, { metres: 20 }, { metres: 30 }),
            edited(3, { metres: 30 }, { metres: 20 }),
          ],
        },
        none,
      ],
      [
        "a seeded requirement removed and restored unchanged",
        {
          changeHistory: [
            entry({ action: "removed" }),
            entry({ revision: 3, action: "restored" }),
          ],
        },
        none,
      ],
      [
        "a seeded requirement some of whose subjects were split off",
        {
          changeHistory: [
            entry({
              action: "split",
              subjectRefs: ["action:3"],
              splitRequirementId: "requirement:9",
            }),
          ],
        },
        none,
      ],
      [
        "a part split off another",
        {
          splitFromId: "requirement:1",
          changeHistory: [
            entry({
              revision: 1,
              action: "split",
              values: { before: { metres: 10 }, after: { metres: 20 } },
              subjectRefs: ["action:1", "action:2"],
              splitFromId: "requirement:1",
            }),
          ],
        },
        { ...none, tailored: true },
      ],
      [
        "a restored part removed from another requirement",
        {
          splitFromId: "requirement:1",
          changeHistory: [
            entry({
              revision: 1,
              action: "removed",
              subjectRefs: ["action:1", "action:2"],
              splitFromId: "requirement:1",
            }),
            entry({
              action: "restored",
              subjectRefs: ["action:1", "action:2"],
            }),
          ],
        },
        { ...none, tailored: true },
      ],
      ["an added requirement", { origin: "added" }, { ...none, added: true }],
      [
        "an incomplete added requirement",
        { origin: "added", status: "incomplete" },
        { ...none, incomplete: true, added: true },
      ],
      [
        "a removed requirement, whatever it was",
        {
          included: false,
          changeHistory: [edited(2, { metres: 10 }, { metres: 20 })],
        },
        { ...none, removed: true },
      ],
      [
        "a removed added requirement",
        { included: false, origin: "added" },
        { ...none, removed: true },
      ],
    ])("states how %s stands", (_name, overrides, expected) => {
      expect(requirement(overrides).standing(template)).toEqual(expected);
    });

    it.each([
      [
        "seeded complete, an edit filling only an optional value left empty",
        pair,
        { a: "x", b: "y" },
        [edited(2, { a: "x" }, { a: "x", b: "y" })],
        true,
      ],
      [
        "seeded incomplete, the first edit giving the required and the optional value",
        pair,
        { a: "x", b: "y" },
        [edited(2, {}, { a: "x", b: "y" })],
        true,
      ],
      [
        "seeded incomplete, the first edit giving only the required value",
        pair,
        { a: "x" },
        [edited(2, {}, { a: "x" })],
        false,
      ],
      [
        "first completed with a seeded value changed",
        both,
        { a: "z", b: "y" },
        [edited(2, { a: "x" }, { a: "z", b: "y" })],
        true,
      ],
      [
        "an option switched away and back, with its value as seeded",
        methodTemplate,
        { method: "hand", tool: "scythe" },
        [
          edited(
            2,
            { method: "hand", tool: "scythe" },
            { method: "machine", fuel: "diesel" },
          ),
          edited(
            3,
            { method: "machine", fuel: "diesel" },
            { method: "hand", tool: "scythe" },
          ),
        ],
        false,
      ],
      [
        "seeded with no option, the first edit choosing one and its value",
        methodTemplate,
        { method: "machine", fuel: "diesel" },
        [edited(2, {}, { method: "machine", fuel: "diesel" })],
        false,
      ],
      [
        "first completed with a seeded value changed, then changed back",
        both,
        { a: "x", b: "y" },
        [
          edited(2, { a: "x" }, { a: "z", b: "y" }),
          edited(3, { a: "z", b: "y" }, { a: "x", b: "y" }),
        ],
        false,
      ],
    ])(
      "compares values with their baseline when %s",
      (_name, recordedFrom, parameterValues, changeHistory, tailored) => {
        expect(
          requirement({ parameterValues, changeHistory }).standing(recordedFrom)
            .tailored,
        ).toBe(tailored);
      },
    );

    it.each([
      ["an included complete requirement", {}, false],
      ["an included incomplete requirement", { status: "incomplete" }, true],
      [
        "an included requirement in any other status",
        { status: "pending" },
        true,
      ],
      [
        "a removed incomplete requirement",
        { included: false, status: "incomplete" },
        false,
      ],
    ])("answers whether %s is incomplete", (_name, overrides, expected) => {
      expect(requirement(overrides).isIncomplete).toBe(expected);
    });
  });

  describe("wordingWith", () => {
    it("words a complete requirement's values", () => {
      expect(requirement().wordingWith(template)).toEqual({
        text: fencing(20),
        components: [{ component: "paragraph", text: fencing(20) }],
      });
    });

    it("has no wording while incomplete", () => {
      expect(
        requirement({
          status: "incomplete",
          parameterValues: {},
        }).wordingWith(template),
      ).toEqual({ text: null, components: null });
    });

    it("refuses as a server fault a complete requirement its values no longer word", () => {
      expect(() =>
        requirement({ parameterValues: {} }).wordingWith(template),
      ).toThrow(
        expect.objectContaining({
          isBoom: true,
          message:
            'Requirement "requirement:2" is complete, but its values do not word',
        }),
      );
    });
  });

  it.each([
    ["an included requirement", {}, { metres: 20 }, false],
    ["a removed requirement", { included: false }, null, false],
    [
      "an agreement-wide requirement",
      { subjectRefs: [] },
      { metres: 20 },
      true,
    ],
  ])(
    "says what values %s holds and whether it is agreement-wide",
    (_name, overrides, includedValues, isAgreementWide) => {
      expect(requirement(overrides)).toMatchObject({
        includedValues,
        isAgreementWide,
      });
    },
  );

  describe("valuesAt", () => {
    const held = requirement({
      revision: 4,
      parameterValues: { metres: 30 },
      changeHistory: [
        entry({ action: "removed" }),
        edited(3, { metres: 10 }, { metres: 20 }),
        edited(4, { metres: 20 }, { metres: 30 }),
      ],
    });

    it.each([
      [1, { metres: 10 }],
      [2, { metres: 10 }],
      [3, { metres: 20 }],
      [4, { metres: 30 }],
    ])("answers the values held at revision %i", (revision, values) => {
      expect(held.valuesAt(revision)).toEqual(values);
    });

    it("answers the values it holds when no change set any", () => {
      expect(requirement().valuesAt(1)).toEqual({ metres: 20 });
    });
  });

  it.each([
    ["one not carved out", {}, null],
    [
      "one split off another",
      {
        splitFromId: "requirement:1",
        changeHistory: [entry({ revision: 1, action: "split" })],
      },
      "split",
    ],
    [
      "one removed from some of another's subjects",
      {
        splitFromId: "requirement:1",
        changeHistory: [entry({ revision: 1, action: "removed" })],
      },
      "removed",
    ],
  ])("says how %s was carved out", (_name, overrides, carvedOutAs) => {
    expect(requirement(overrides).carvedOutAs).toBe(carvedOutAs);
  });

  describe("mergeEdit", () => {
    const cutTemplate = new RequirementTemplate({
      code: "ACT_CUT",
      components: [{ component: "paragraph", text: "{{from}} {{until}}" }],
      parameters: {
        from: { type: "number", label: "From" },
        until: { type: "number", label: "Until", required: false },
      },
    });
    const startedFrom = { from: 3, until: 9 };
    const latest = requirement({
      revision: 2,
      parameterValues: { from: 4, until: 9 },
    });

    it.each([
      {
        name: "the latest value where the operator changed none",
        given: { from: 3, until: 9 },
        merged: { from: 4, until: 9 },
      },
      {
        name: "the operator's changed value beside the latest",
        given: { from: 3, until: 10 },
        merged: { from: 4, until: 10 },
      },
      {
        name: "the operator's value where both changed it",
        given: { from: 5, until: 9 },
        merged: { from: 5, until: 9 },
      },
      {
        name: "a value the operator cleared, cleared",
        given: { from: 3, until: "" },
        merged: { from: 4, until: "" },
      },
      {
        name: "a key no parameter has, for the edit to refuse",
        given: { from: 3, until: 9, colour: "red" },
        merged: { from: 4, until: 9, colour: "red" },
      },
    ])("gives $name", ({ given, merged }) => {
      expect(latest.mergeEdit(startedFrom, cutTemplate, given)).toEqual(merged);
    });

    it("keeps the operator's option when they changed a value under it and someone else chose another", () => {
      const switched = requirement({
        revision: 2,
        parameterValues: { method: "machine", fuel: "diesel" },
      });

      expect(
        switched.mergeEdit({ method: "hand", tool: "scythe" }, methodTemplate, {
          method: "hand",
          tool: "saw",
        }),
      ).toEqual({ method: "hand", tool: "saw" });
    });
  });

  describe("hasValues", () => {
    it.each([
      ["the values it holds, complete", worded(20), true],
      ["other values", worded(30), false],
      [
        "its values, incomplete",
        { status: "incomplete", parameterValues: { metres: 20 } },
        false,
      ],
    ])("answers whether worded values are %s", (_name, given, expected) => {
      expect(requirement().hasValues(given)).toBe(expected);
    });
  });

  describe("changeRecords", () => {
    const recordsOf = (changeHistory, overrides = {}) =>
      requirement({ changeHistory, ...overrides }).changeRecords(template);
    const reads = (text) => ({ incomplete: false, text });
    const INCOMPLETE = { incomplete: true, text: null };

    it("answers each change as recorded, with its wording either side", () => {
      expect(
        recordsOf([
          entry({
            values: { before: { metres: 10 }, after: { metres: 20 } },
            note: "Longer run",
          }),
          entry({
            revision: 3,
            action: "split",
            subjectRefs: ["action:3"],
            splitRequirementId: "requirement:9",
          }),
        ]),
      ).toEqual([
        {
          ...entry({ note: "Longer run" }),
          wording: { before: reads(fencing(10)), after: reads(fencing(20)) },
          partial: false,
          concernedSubjectRefs: ["action:1", "action:2", "action:3"],
        },
        {
          ...entry({ revision: 3, action: "split" }),
          wording: { before: null, after: null },
          partial: false,
          concernedSubjectRefs: ["action:1", "action:2"],
          subjectRefs: ["action:3"],
        },
      ]);
    });

    it.each([
      [
        "an addition",
        {},
        [
          entry({
            revision: 1,
            action: "added",
            values: { before: null, after: { metres: 20 } },
          }),
        ],
        { before: null, after: reads(fencing(20)) },
      ],
      [
        "an edit",
        {},
        [edited(2, { metres: 10 }, { metres: 20 })],
        { before: reads(fencing(10)), after: reads(fencing(20)) },
      ],
      [
        "an edit completing it",
        {},
        [edited(2, {}, { metres: 20 })],
        { before: INCOMPLETE, after: reads(fencing(20)) },
      ],
      [
        "a part's split",
        { splitFromId: "requirement:1" },
        [
          entry({
            revision: 1,
            action: "split",
            values: { before: { metres: 10 }, after: { metres: 20 } },
            subjectRefs: ["action:1"],
            splitFromId: "requirement:1",
          }),
        ],
        { before: reads(fencing(10)), after: reads(fencing(20)) },
      ],
      [
        "a split's source",
        {},
        [
          entry({
            action: "split",
            subjectRefs: ["action:3"],
            splitRequirementId: "requirement:9",
          }),
        ],
        { before: null, after: null },
      ],
      [
        "a whole removal",
        { included: false },
        [entry({ action: "removed" })],
        { before: reads(fencing(20)), after: null },
      ],
      [
        "a whole removal of an incomplete requirement",
        { included: false, status: "incomplete", parameterValues: {} },
        [entry({ action: "removed" })],
        { before: null, after: null },
      ],
      [
        "a removal from some subjects, by its source",
        {},
        [
          entry({
            action: "removed",
            subjectRefs: ["action:3"],
            splitRequirementId: "requirement:9",
          }),
        ],
        { before: reads(fencing(20)), after: null },
      ],
      [
        "a part's first removal",
        { included: false, splitFromId: "requirement:1" },
        [
          entry({
            revision: 1,
            action: "removed",
            subjectRefs: ["action:1"],
            splitFromId: "requirement:1",
          }),
        ],
        { before: reads(fencing(20)), after: null },
      ],
      [
        "a restore",
        {},
        [
          entry({ action: "removed" }),
          entry({ revision: 3, action: "restored" }),
        ],
        { before: null, after: reads(fencing(20)) },
      ],
    ])("words both sides of %s", (_name, overrides, changeHistory, wording) => {
      expect(recordsOf(changeHistory, overrides).at(-1).wording).toEqual(
        wording,
      );
    });

    it("words a removal as the values held then, a restore as those held when restored", () => {
      const [removed, , , restored] = recordsOf(
        [
          entry({ action: "removed" }),
          entry({ revision: 3, action: "restored" }),
          edited(4, { metres: 10 }, { metres: 20 }),
          entry({ revision: 5, action: "restored" }),
        ],
        { revision: 5 },
      );

      expect(removed.wording.before).toEqual(reads(fencing(10)));
      expect(restored.wording.after).toEqual(reads(fencing(20)));
    });

    it("names the subjects each change concerned, as they were then", () => {
      const records = requirement({
        subjectRefs: ["action:1"],
        changeHistory: [
          entry({
            revision: 1,
            action: "added",
            values: { before: null, after: { metres: 10 } },
          }),
          entry({
            action: "removed",
            subjectRefs: ["action:3"],
            splitRequirementId: "requirement:8",
          }),
          edited(3, { metres: 10 }, { metres: 20 }),
          entry({
            revision: 4,
            action: "split",
            subjectRefs: ["action:2"],
            splitRequirementId: "requirement:9",
          }),
        ],
      }).changeRecords(template);

      expect(
        records.map(({ concernedSubjectRefs }) => concernedSubjectRefs),
      ).toEqual([
        ["action:1", "action:3", "action:2"],
        ["action:3"],
        ["action:1", "action:2"],
        ["action:1"],
      ]);
    });

    it("names the subjects a split's source kept, and those its part took", () => {
      const { source, part } = requirement({
        subjectRefs: ["action:1", "action:2", "action:3"],
      }).splitOff(["action:2"], worded(30), {
        partId: "requirement:9",
        actor,
        at,
      });

      expect(source.changeRecords(template)[0].concernedSubjectRefs).toEqual([
        "action:1",
        "action:3",
      ]);
      expect(part.changeRecords(template)[0]).toMatchObject({
        concernedSubjectRefs: ["action:2"],
        wording: { before: reads(fencing(20)), after: reads(fencing(30)) },
      });
    });

    it("names the subjects a split's source kept then, between other carve-outs", () => {
      const { source } = requirement({
        subjectRefs: ["action:1", "action:2", "action:3", "action:4"],
      })
        .removeFrom(["action:4"], { partId: "requirement:8", actor, at })
        .source.splitOff(["action:2"], worded(30), {
          partId: "requirement:9",
          actor,
          at,
        })
        .source.removeFrom(["action:3"], {
          partId: "requirement:10",
          actor,
          at,
        });

      expect(
        source
          .changeRecords(template)
          .map(({ concernedSubjectRefs }) => concernedSubjectRefs),
      ).toEqual([["action:4"], ["action:1", "action:3"], ["action:3"]]);
    });

    it.each([
      ["some subjects", { subjectRefs: ["action:2"] }, true],
      ["the whole requirement", {}, false],
    ])("marks a restore of %s as partial or not", (_name, details, partial) => {
      const [restored] = recordsOf([entry({ action: "restored", ...details })]);

      expect(restored.partial).toBe(partial);
    });
  });

  describe("history recorded by changes", () => {
    it("records the values either side of an addition, an edit and a split, and none for the rest", () => {
      const added = requirement({ origin: "added" }).recordAddition({
        actor,
        at,
      });
      const { source, part } = added
        .edit(worded(30), { actor, at })
        .splitOff(["action:2"], worded(40), {
          partId: "requirement:9",
          actor,
          at,
        });
      const removed = source.remove({ actor, at });

      expect(removed.changeHistory.map(({ values }) => values)).toEqual([
        { before: null, after: { metres: 20 } },
        { before: { metres: 20 }, after: { metres: 30 } },
        undefined,
        undefined,
      ]);
      expect(part.changeHistory[0].values).toEqual({
        before: { metres: 30 },
        after: { metres: 40 },
      });
      expect(
        source.removeFrom(["action:1"], { partId: "requirement:10", actor, at })
          .part.changeHistory[0].values,
      ).toBeUndefined();
    });
  });

  it("is worded by the template it was recorded from", () => {
    expect(() =>
      requirement().assertRecordedFrom({ code: "ACT_FENCE" }),
    ).not.toThrow();
  });

  it("refuses as a server fault to be worded by another template", () => {
    expect(() =>
      requirement().assertRecordedFrom({ code: "ACT_OTHER" }),
    ).toThrow(
      expect.objectContaining({
        isBoom: true,
        message:
          'Requirement "requirement:2" was recorded from "ACT_FENCE", not "ACT_OTHER"',
      }),
    );
  });
});
