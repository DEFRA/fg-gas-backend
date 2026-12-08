import { describe, expect, it } from "vitest";
import {
  categoriesFor,
  inListOrder,
  toRequirementReadModel,
} from "./requirement-read-model.js";
import { RequirementTemplate } from "./requirement-definitions/requirement-template.js";
import { Requirement } from "./requirement.js";

const requirement = (id, overrides = {}) => ({
  id,
  categoryOrder: 1,
  order: 1,
  ...overrides,
});

describe("inListOrder", () => {
  it.each([
    {
      name: "lists by category, then template order, then number",
      requirements: [
        requirement("requirement:3", { categoryOrder: 2 }),
        requirement("requirement:10"),
        requirement("requirement:2", { order: 2 }),
        requirement("requirement:9"),
      ],
      listed: [9, 10, 2, 3],
    },
    {
      name: "puts each part split or removed out of a requirement directly after it",
      requirements: [
        requirement("requirement:1"),
        requirement("requirement:2", { order: 2 }),
        requirement("requirement:3", { order: 3 }),
        requirement("requirement:4", { splitFromId: "requirement:1" }),
        requirement("requirement:5", { splitFromId: "requirement:4" }),
        requirement("requirement:6", { splitFromId: "requirement:1" }),
      ],
      listed: [1, 4, 5, 6, 2, 3],
    },
  ])("$name", ({ requirements, listed }) => {
    expect(inListOrder(requirements).map(({ id }) => id)).toEqual(
      listed.map((number) => `requirement:${number}`),
    );
  });
});

describe("toRequirementReadModel", () => {
  const actor = { id: "operator-1", name: "Sam Operator" };
  const fencing = (metres) => `Maintain ${metres} metres of fencing.`;
  const worded = (text) => ({ incomplete: false, text });
  const entry = (overrides) => ({
    revision: 2,
    action: "edited",
    actor,
    timestamp: "2026-12-01T10:00:00.000Z",
    ...overrides,
  });
  const template = new RequirementTemplate({
    code: "ACT_FENCE",
    referenceCode: "F1",
    category: "GENERAL",
    title: "Maintain fencing",
    order: 1,
    scope: { level: "action" },
    mandatory: false,
    includedByDefault: true,
    allowMultiple: false,
    components: [
      {
        component: "paragraph",
        text: "Maintain {{metres}} metres of fencing.",
      },
    ],
    parameters: {
      metres: { type: "number", label: "Metres", required: true },
    },
  });
  const copy = {
    referenceCode: "F1",
    categoryCode: "GENERAL",
    categoryLabel: "General",
    title: "Maintain fencing",
  };
  const answered = {
    id: "requirement:2",
    revision: 3,
    ...copy,
    subjectRefs: ["action:1", "action:2"],
    editable: true,
    included: true,
    parameterValues: { metres: 20 },
    text: fencing(20),
    lastModifiedBy: actor,
    lastModifiedAt: "2026-12-02T10:00:00.000Z",
  };
  const splitAt = entry({
    revision: 3,
    action: "split",
    timestamp: "2026-12-02T10:00:00.000Z",
  });
  const stored = Requirement.fromDocument({
    id: answered.id,
    revision: answered.revision,
    templateCode: "ACT_FENCE",
    templateConfigVersion: "1.0.0",
    subjectRefs: answered.subjectRefs,
    origin: "seeded",
    mandatory: false,
    allowMultiple: false,
    editable: true,
    included: true,
    status: "complete",
    parameterValues: { metres: 20 },
    lastModifiedBy: actor,
    lastModifiedAt: answered.lastModifiedAt,
    changeHistory: [
      entry({
        values: { before: { metres: 10 }, after: { metres: 20 } },
        note: "Longer run",
      }),
      {
        ...splitAt,
        subjectRefs: ["action:3"],
        splitRequirementId: "requirement:9",
      },
    ],
  });
  const facts = {
    worded: { ...copy, text: fencing(20) },
    template,
    requirements: [stored],
    requirementsEditable: true,
    subjectNoun: null,
  };

  it("answers what other modules read, with each change as recorded", () => {
    expect(toRequirementReadModel(stored, facts)).toEqual({
      ...answered,
      splitFromId: null,
      carvedOutAs: null,
      standing: {
        incomplete: false,
        tailored: true,
        added: false,
        removed: false,
      },
      addedAgain: null,
      changeHistory: [
        {
          ...entry({ note: "Longer run" }),
          wording: { before: worded(fencing(10)), after: worded(fencing(20)) },
          partial: false,
          concernedSubjectRefs: ["action:1", "action:2", "action:3"],
        },
        {
          ...splitAt,
          wording: { before: null, after: null },
          partial: false,
          concernedSubjectRefs: ["action:1", "action:2"],
          subjectRefs: ["action:3"],
        },
      ],
      missingParameterCount: 0,
      subjectNoun: null,
      valueTexts: [{ key: "metres", text: "20" }],
      changes: {
        edit: true,
        remove: true,
        removeSome: true,
        restore: false,
        split: true,
      },
    });
  });

  it("offers no change while the agreement's requirements cannot change", () => {
    expect(
      toRequirementReadModel(stored, { ...facts, requirementsEditable: false })
        .changes,
    ).toEqual({
      edit: false,
      remove: false,
      removeSome: false,
      restore: false,
      split: false,
    });
  });
});

describe("categoriesFor", () => {
  const categories = [
    { code: "LAND", label: "Land", order: 2 },
    { code: "GENERAL", label: "General", order: 1 },
  ];
  const stored = (categoryCode, categoryLabel, categoryOrder) => ({
    categoryCode,
    categoryLabel,
    categoryOrder,
  });

  it.each([
    {
      name: "answers the definition's categories",
      requirements: [stored("LAND", "Land", 2)],
      kept: [],
    },
    {
      name: "keeps a category a newer version dropped, after the current ones, as its requirements recorded it",
      requirements: [
        stored("LAND", "Land", 2),
        stored("WATER", "Water", 5),
        stored("HEDGES", "Hedgerows", 3),
        stored("WATER", "Water", 5),
      ],
      kept: [
        { code: "HEDGES", label: "Hedgerows", order: 3 },
        { code: "WATER", label: "Water", order: 4 },
      ],
    },
  ])("$name", ({ requirements, kept }) => {
    expect(categoriesFor(categories, requirements)).toEqual([
      ...categories,
      ...kept,
    ]);
  });
});
