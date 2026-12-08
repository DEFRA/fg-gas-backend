import { describe, expect, it } from "vitest";
import {
  buildAddRequirementChoiceView,
  buildAddRequirementView,
  buildRequirementChangeView,
  buildRequirementChangesView,
  buildRequirementView,
  buildRequirementsView,
} from "./build-requirements-view.js";

const OPERATOR = { id: "operator-1", name: "Jo Operator" };
const OTHER = { id: "operator-2", name: "Sam Assessor" };

const NO_CHANGES = {
  edit: false,
  remove: false,
  removeSome: false,
  restore: false,
  split: false,
};
const ALL_CHANGES = {
  edit: true,
  remove: true,
  removeSome: true,
  restore: true,
  split: true,
};

const standing = (...tags) => ({
  incomplete: tags.includes("incomplete"),
  tailored: tags.includes("tailored"),
  added: tags.includes("added"),
  removed: tags.includes("removed"),
});

const SUBJECTS = [
  {
    ref: "action:1",
    code: "CH1",
    description: "Hedgerow",
    label: "CH1 — Hedgerow (action:1)",
    location: "SX1 0001",
  },
  {
    ref: "action:2",
    code: "CH1",
    description: "Hedgerow",
    label: "CH1 — Hedgerow (action:2)",
    location: "SX1 0002",
  },
  {
    ref: "item:1",
    code: "SIGN",
    description: "Funding sign",
    label: "SIGN — Funding sign (item:1)",
    location: null,
  },
];

const PARCELS = { one: "parcel", other: "parcels" };

const CATEGORIES = [
  { code: "SPECIAL", label: "Special", order: 2 },
  { code: "LAND", label: "Land", order: 1 },
];

// As Agreements reads a requirement, with the fields Grant Ops does not get.
const requirementWith = (overrides = {}) => ({
  id: "requirement:1",
  revision: 1,
  referenceCode: "HC-1",
  categoryCode: "LAND",
  categoryLabel: "Land",
  categoryOrder: 1,
  order: 1,
  title: "Cut hedges",
  subjectRefs: ["action:1", "action:2"],
  splitFromId: null,
  carvedOutAs: null,
  editable: true,
  included: true,
  standing: standing(),
  addedAgain: null,
  parameterValues: { months: ["jan"] },
  text: "Cut hedges in January.",
  lastModifiedBy: null,
  lastModifiedAt: null,
  changeHistory: [],
  missingParameterCount: 0,
  subjectNoun: PARCELS,
  valueTexts: [{ key: "months", text: "January" }],
  changes: {
    edit: true,
    remove: true,
    removeSome: true,
    restore: false,
    split: true,
  },
  ...overrides,
});

const said = (text) => ({ incomplete: false, text });
const INCOMPLETE = { incomplete: true, text: null };

const entry = (overrides = {}) => ({
  revision: 2,
  action: "edited",
  actor: OPERATOR,
  timestamp: "2026-12-01T10:00:00.000Z",
  wording: { before: said("Before"), after: said("After") },
  partial: false,
  concernedSubjectRefs: ["action:1", "action:2"],
  ...overrides,
});

const editableAgreement = {
  agreementNumber: "FPTT000000001",
  state: "draft",
  requirementsEditable: true,
};

const ADDABLE = [
  {
    code: "EXTRA_SURVEY",
    referenceCode: null,
    title: "Survey",
    description: null,
    scopeLevel: "action",
    eligibleSubjectRefs: ["action:2"],
    subjectNoun: PARCELS,
    parameters: {},
    components: [],
    text: "Survey the parcel.",
  },
];

const REASON_COMMENTS = {
  edit: { label: "Reason for change", helpText: null, mandatory: false },
  add: {
    label: "Explain this change",
    helpText: "You must include an explanation for auditing purposes.",
    mandatory: true,
  },
  split: null,
  remove: { label: "Explain the removal", helpText: null, mandatory: true },
  restore: { label: "Comment", helpText: "Say why.", mandatory: false },
};

const pageWith = ({
  requirements = [requirementWith()],
  access = "full",
  mayChange = true,
  agreement = editableAgreement,
  addableTemplates = ADDABLE,
} = {}) => ({
  banner: { title: { text: "Example Farm", type: "string" } },
  access,
  mayChange,
  availableTabs: ["claims", "requirements"],
  workspace: {
    agreement,
    categories: CATEGORIES,
    subjectNoun: PARCELS,
    subjects: SUBJECTS,
    requirements,
    addableTemplates,
    reasonComments: REASON_COMMENTS,
  },
});

const DEFAULT_VIEW = { grouping: "category", show: "all" };

const viewOf = (options, view = DEFAULT_VIEW) =>
  buildRequirementsView(pageWith(options), view);

const statusOfOne = (tags) =>
  viewOf({ requirements: [requirementWith({ standing: standing(...tags) })] })
    .groups[0].rows[0].status;

describe("buildRequirementsView", () => {
  it.each([
    [[], "complete"],
    [["incomplete"], "incomplete"],
    [["tailored"], "tailored"],
    [["added"], "added"],
    [["removed"], "removed"],
    [["incomplete", "tailored"], "incomplete"],
    [["incomplete", "added"], "incomplete"],
  ])("gives a requirement standing %j the one status %s", (tags, status) => {
    expect(statusOfOne(tags)).toBe(status);
  });

  it("answers the default view by category, in category order, named and hinted", () => {
    const view = viewOf({
      requirements: [
        requirementWith(),
        requirementWith({
          id: "requirement:2",
          referenceCode: null,
          title: "Show the sign",
          categoryCode: "SPECIAL",
          categoryLabel: "Special",
          subjectRefs: ["item:1"],
          subjectNoun: PARCELS,
        }),
        requirementWith({
          id: "requirement:3",
          referenceCode: null,
          title: "Keep records",
          subjectRefs: [],
          subjectNoun: PARCELS,
        }),
      ],
    });

    expect(view.groups).toEqual([
      {
        heading: "Land",
        rows: [
          {
            id: "requirement:1",
            name: "HC-1 Cut hedges",
            hint: "CH1 Hedgerow, parcels SX1 0001 and SX1 0002",
            status: "complete",
          },
          {
            id: "requirement:3",
            name: "Keep records",
            hint: "Whole agreement",
            status: "complete",
          },
        ],
      },
      {
        heading: "Special",
        rows: [
          {
            id: "requirement:2",
            name: "Show the sign",
            hint: "SIGN — Funding sign (item:1)",
            status: "complete",
          },
        ],
      },
    ]);
  });

  it("groups by subject, each requirement under every subject it covers and agreement-wide ones last", () => {
    const view = viewOf(
      {
        requirements: [
          requirementWith(),
          requirementWith({
            id: "requirement:2",
            subjectRefs: [],
            subjectNoun: PARCELS,
          }),
        ],
      },
      { grouping: "subject", show: "all" },
    );

    expect(
      view.groups.map(({ heading, rows }) => [
        heading,
        rows.map(({ id, hint }) => [id, hint]),
      ]),
    ).toEqual([
      ["CH1 — Hedgerow (action:1)", [["requirement:1", "Land"]]],
      ["CH1 — Hedgerow (action:2)", [["requirement:1", "Land"]]],
      ["Whole agreement", [["requirement:2", "Land"]]],
    ]);
  });

  it("shows only what one Show option lists, counting every option the same way", () => {
    const requirements = [
      requirementWith(),
      requirementWith({
        id: "requirement:2",
        standing: standing("incomplete"),
      }),
      requirementWith({
        id: "requirement:3",
        changeHistory: [entry()],
        standing: standing("tailored"),
      }),
      requirementWith({ id: "requirement:4", standing: standing("added") }),
      requirementWith({
        id: "requirement:5",
        included: false,
        changeHistory: [entry()],
        standing: standing("removed"),
      }),
    ];
    const ids = (show) =>
      viewOf({ requirements }, { grouping: "category", show }).groups.flatMap(
        ({ rows }) => rows.map(({ id }) => id),
      );

    expect(viewOf({ requirements }).viewCounts).toEqual({
      all: 5,
      incomplete: 1,
      tailored: 1,
      added: 1,
      removed: 1,
    });
    expect(ids("incomplete")).toEqual(["requirement:2"]);
    expect(ids("tailored")).toEqual(["requirement:3"]);
    expect(ids("added")).toEqual(["requirement:4"]);
    expect(ids("removed")).toEqual(["requirement:5"]);
  });

  it("leaves out a group with nothing to show", () => {
    expect(
      viewOf({}, { grouping: "category", show: "removed" }).groups,
    ).toEqual([]);
  });

  it("names the first five incomplete requirements in the gate, counting them all", () => {
    const requirements = Array.from({ length: 7 }, (_, index) =>
      requirementWith({
        id: `requirement:${index + 1}`,
        standing: standing("incomplete"),
        missingParameterCount: 2,
      }),
    );

    const { gate } = viewOf({ requirements });

    expect(gate.incompleteCount).toBe(7);
    expect(gate.items).toHaveLength(5);
    expect(gate.items[0]).toEqual({
      id: "requirement:1",
      name: "HC-1 Cut hedges",
      subjectsShort: "CH1 on parcels SX1 0001 and SX1 0002",
      missingCount: 2,
    });
  });

  it("has no gate while the agreement's state keeps requirements fixed", () => {
    expect(
      viewOf({
        agreement: { ...editableAgreement, requirementsEditable: false },
      }).gate,
    ).toBeNull();
  });

  it("counts every change and gives each requirement what its banners say", () => {
    const requirements = [
      requirementWith({
        included: false,
        subjectRefs: ["action:2"],
        lastModifiedBy: OPERATOR,
        lastModifiedAt: "2026-12-03T10:00:00.000Z",
        changeHistory: [
          entry({ revision: 2, action: "removed", actor: OTHER }),
          entry({
            revision: 3,
            action: "restored",
            subjectRefs: ["action:2"],
            partial: true,
            timestamp: "2026-12-02T10:00:00.000Z",
          }),
          entry({
            revision: 4,
            action: "removed",
            timestamp: "2026-12-03T10:00:00.000Z",
          }),
        ],
      }),
    ];

    const view = viewOf({ requirements });

    expect(view.changeCount).toBe(3);
    expect(view.requirements).toEqual([
      {
        id: "requirement:1",
        title: "Cut hedges",
        text: "Cut hedges in January.",
        subjectCount: 1,
        subjectsShort: "CH1 on parcel SX1 0002",
        subjectPlaces: "parcel SX1 0002",
        lastChange: {
          actorName: "Jo Operator",
          at: "2026-12-03T10:00:00.000Z",
        },
        removal: { actorName: "Jo Operator", at: "2026-12-03T10:00:00.000Z" },
        latestRestoral: {
          actorName: "Jo Operator",
          at: "2026-12-02T10:00:00.000Z",
          partial: true,
        },
        addedAgain: null,
        splitValues: null,
      },
    ]);
  });

  it("gives a removed requirement added again the requirement it was added again as, and where", () => {
    const view = viewOf({
      requirements: [
        requirementWith({
          included: false,
          addedAgain: {
            requirementId: "requirement:4",
            subjectRefs: ["action:1", "action:2"],
          },
        }),
      ],
    });

    expect(view.requirements[0].addedAgain).toEqual({
      requirementId: "requirement:4",
      subjectPlaces: "parcels SX1 0001 and SX1 0002",
    });
  });

  it("gives a requirement split off another the values it records that its source does not", () => {
    const source = requirementWith({
      subjectRefs: ["action:1"],
      changeHistory: [entry({ revision: 2, action: "split" })],
      valueTexts: [
        { key: "months", text: "January" },
        { key: "livestock", text: "cattle" },
        { key: "fence", text: "post and rail" },
      ],
    });
    const part = requirementWith({
      id: "requirement:2",
      subjectRefs: ["action:2"],
      splitFromId: "requirement:1",
      carvedOutAs: "split",
      changeHistory: [entry({ revision: 1, action: "split" })],
      valueTexts: [
        { key: "months", text: "March" },
        { key: "livestock", text: "cattle and sheep" },
        { key: "fence", text: "post and rail" },
      ],
    });

    expect(
      viewOf({ requirements: [source, part] }).requirements.map(
        ({ id, splitValues }) => [id, splitValues],
      ),
    ).toEqual([
      ["requirement:1", null],
      ["requirement:2", "March; cattle and sheep"],
    ]);
  });

  it("answers only the fields the page shows", () => {
    expect(viewOf()).toEqual({
      banner: { title: { text: "Example Farm", type: "string" } },
      access: "full",
      availableTabs: ["claims", "requirements"],
      agreement: editableAgreement,
      canAdd: true,
      subjectNoun: PARCELS,
      viewCounts: { all: 1, incomplete: 0, tailored: 0, added: 0, removed: 0 },
      groups: [expect.objectContaining({ heading: "Land" })],
      gate: { incompleteCount: 0, items: [] },
      changeCount: 0,
      requirements: [expect.objectContaining({ id: "requirement:1" })],
    });
  });

  it.each([
    ["view-only access", { access: "view-only", mayChange: false }],
    [
      "an agreement whose state keeps requirements fixed",
      { agreement: { ...editableAgreement, requirementsEditable: false } },
    ],
    ["nothing that can be added", { addableTemplates: [] }],
  ])("offers nothing to add for %s", (_name, options) => {
    expect(viewOf(options).canAdd).toBe(false);
  });

  it("answers an application with no agreement yet as empty", () => {
    expect(viewOf({ agreement: null, requirements: [] })).toMatchObject({
      agreement: null,
      canAdd: false,
      viewCounts: { all: 0, incomplete: 0, tailored: 0, added: 0, removed: 0 },
      groups: [],
      gate: null,
      changeCount: 0,
      requirements: [],
    });
  });
});

describe("buildAddRequirementChoiceView", () => {
  const SECOND = {
    ...ADDABLE[0],
    code: "SPECIAL",
    referenceCode: "S1",
    title: "Special condition",
    description: "Written by the operator.",
    scopeLevel: "agreement",
    eligibleSubjectRefs: [],
  };

  it("offers each template to choose by name, with its description as a hint", () => {
    expect(
      buildAddRequirementChoiceView(
        pageWith({ addableTemplates: [...ADDABLE, SECOND] }),
      ),
    ).toEqual({
      banner: { title: { text: "Example Farm", type: "string" } },
      access: "full",
      availableTabs: ["claims", "requirements"],
      editable: true,
      templates: [
        { code: "EXTRA_SURVEY", name: "Survey", hint: null },
        {
          code: "SPECIAL",
          name: "S1 Special condition",
          hint: "Written by the operator.",
        },
      ],
      skipChoice: false,
    });
  });

  it("skips the choice when only one template can be added", () => {
    expect(buildAddRequirementChoiceView(pageWith()).skipChoice).toBe(true);
  });

  it("has nothing to choose when nothing can be added", () => {
    expect(
      buildAddRequirementChoiceView(pageWith({ addableTemplates: [] })),
    ).toMatchObject({ templates: [], skipChoice: false });
  });

  it("is not editable for view-only access", () => {
    expect(
      buildAddRequirementChoiceView(
        pageWith({ access: "view-only", mayChange: false }),
      ).editable,
    ).toBe(false);
  });
});

describe("buildAddRequirementView", () => {
  it("answers the form for one template, its subjects by label", () => {
    expect(buildAddRequirementView(pageWith(), "EXTRA_SURVEY")).toEqual({
      banner: { title: { text: "Example Farm", type: "string" } },
      access: "full",
      availableTabs: ["claims", "requirements"],
      editable: true,
      offersChoice: false,
      template: {
        title: "Survey",
        scopeLevel: "action",
        subjectNoun: PARCELS,
        subjectChoices: [
          { ref: "action:2", text: "CH1 — Hedgerow (action:2)" },
        ],
        text: "Survey the parcel.",
      },
      templateDefinition: { parameters: {}, components: [] },
      reason: {
        label: "Explain this change",
        hint: "You must include an explanation for auditing purposes.",
      },
    });
  });

  it("asks for no reason when adding takes none", () => {
    const page = pageWith();
    page.workspace.reasonComments = { ...REASON_COMMENTS, add: null };

    expect(buildAddRequirementView(page, "EXTRA_SURVEY").reason).toBeNull();
  });

  it("says the template was chosen from several", () => {
    expect(
      buildAddRequirementView(
        pageWith({
          addableTemplates: [...ADDABLE, { ...ADDABLE[0], code: "OTHER" }],
        }),
        "OTHER",
      ).offersChoice,
    ).toBe(true);
  });

  it("has no form for a template that cannot be added", () => {
    expect(buildAddRequirementView(pageWith(), "UNKNOWN")).toBeNull();
  });
});

describe("buildRequirementView", () => {
  const detailView = (
    overrides = {},
    { access, mayChange } = { access: "full", mayChange: true },
    agreement = editableAgreement,
  ) =>
    buildRequirementView({
      banner: {},
      access,
      mayChange,
      availableTabs: ["requirements"],
      detail: {
        agreement,
        subjects: SUBJECTS,
        requirement: requirementWith({
          missingParameterKeys: [],
          ...overrides,
        }),
        templateDefinition: { parameters: {}, components: [] },
        reasonComments: REASON_COMMENTS,
      },
    });

  it("views one requirement with what the operator may do to it", () => {
    expect(detailView()).toEqual({
      banner: {},
      access: "full",
      availableTabs: ["requirements"],
      editable: true,
      requirement: {
        id: "requirement:1",
        revision: 1,
        referenceCode: "HC-1",
        categoryLabel: "Land",
        title: "Cut hedges",
        name: "HC-1 Cut hedges",
        status: "complete",
        editable: true,
        parameterValues: { months: ["jan"] },
        text: "Cut hedges in January.",
        originalText: null,
        missingParameterKeys: [],
        appliesTo: "CH1 Hedgerow, parcels SX1 0001 and SX1 0002",
        subjectNoun: PARCELS,
        subjectChoices: [
          { ref: "action:1", text: "Parcel SX1 0001" },
          { ref: "action:2", text: "Parcel SX1 0002" },
        ],
        lastChange: null,
        removal: null,
        history: [],
        canEdit: true,
        canRemove: true,
        canRemoveSome: true,
        canRestore: false,
        addedAgain: null,
        canSplit: true,
      },
      templateDefinition: { parameters: {}, components: [] },
      reasons: {
        edit: { label: "Reason for change (optional)", hint: null },
        split: null,
        remove: { label: "Explain the removal", hint: null },
        restore: { label: "Comment (optional)", hint: "Say why." },
      },
    });
  });

  it("gives the wording before the first change that altered it", () => {
    const { requirement } = detailView({
      changeHistory: [
        entry({
          revision: 2,
          action: "removed",
          timestamp: "2026-12-01T09:00:00.000Z",
          wording: { before: said("Cut hedges in May."), after: null },
        }),
        entry({
          revision: 3,
          action: "restored",
          timestamp: "2026-12-01T09:30:00.000Z",
          wording: { before: null, after: said("Cut hedges in May.") },
        }),
        entry({
          revision: 4,
          action: "split",
          timestamp: "2026-12-01T10:00:00.000Z",
          wording: {
            before: said("Cut hedges in May."),
            after: said("Cut hedges in May."),
          },
        }),
        entry({
          revision: 5,
          timestamp: "2026-12-01T11:00:00.000Z",
          wording: {
            before: said("Cut hedges in June."),
            after: said("Cut hedges in July."),
          },
        }),
        entry({
          revision: 6,
          timestamp: "2026-12-01T12:00:00.000Z",
          wording: {
            before: said("Cut hedges in July."),
            after: said("Cut hedges in January."),
          },
        }),
      ],
    });

    expect(requirement.originalText).toBe("Cut hedges in June.");
  });

  it("gives no original wording when the first change filled in missing values", () => {
    const { requirement } = detailView({
      changeHistory: [
        entry({ wording: { before: INCOMPLETE, after: said("Cut hedges.") } }),
      ],
    });

    expect(requirement.originalText).toBeNull();
  });

  it.each(["added", "split"])(
    "gives no original wording when it was %s with its first wording",
    (action) => {
      const { requirement } = detailView({
        changeHistory: [
          entry({
            revision: 1,
            action,
            timestamp: "2026-12-01T09:00:00.000Z",
            wording: {
              before: action === "split" ? said("Cut hedges in May.") : null,
              after: said("Cut hedges in June."),
            },
          }),
          entry({
            wording: {
              before: said("Cut hedges in June."),
              after: said("Cut hedges in January."),
            },
          }),
        ],
      });

      expect(requirement.originalText).toBeNull();
    },
  );

  it("names subjects of different codes by label", () => {
    const { requirement } = detailView({
      subjectRefs: ["action:1", "item:1"],
    });

    expect(requirement.subjectChoices).toEqual([
      { ref: "action:1", text: "CH1 — Hedgerow (action:1)" },
      { ref: "item:1", text: "SIGN — Funding sign (item:1)" },
    ]);
    expect(requirement.appliesTo).toBe(
      "CH1 — Hedgerow (action:1); SIGN — Funding sign (item:1)",
    );
  });

  it("gives its history newest first, with partial changes placed and incomplete wording marked", () => {
    const { requirement } = detailView({
      included: false,
      changeHistory: [
        entry({
          revision: 2,
          wording: { before: INCOMPLETE, after: said("After") },
        }),
        entry({
          revision: 3,
          action: "removed",
          subjectRefs: ["action:2"],
          partial: true,
          timestamp: "2026-12-02T10:00:00.000Z",
          wording: { before: said("After"), after: null },
          note: "Sold",
        }),
        entry({
          revision: 4,
          action: "removed",
          actor: OTHER,
          timestamp: "2026-12-02T10:00:00.000Z",
          wording: { before: said("After"), after: null },
        }),
      ],
    });

    expect(requirement.removal).toEqual({
      actorName: "Sam Assessor",
      at: "2026-12-02T10:00:00.000Z",
    });
    expect(requirement.history).toEqual([
      {
        action: "removed",
        actorName: "Sam Assessor",
        at: "2026-12-02T10:00:00.000Z",
        subjectPlaces: null,
        wording: {
          changed: true,
          before: { incomplete: false, text: "After" },
          after: null,
        },
        note: null,
      },
      {
        action: "removed",
        actorName: "Jo Operator",
        at: "2026-12-02T10:00:00.000Z",
        subjectPlaces: "parcel SX1 0002",
        wording: {
          changed: true,
          before: { incomplete: false, text: "After" },
          after: null,
        },
        note: "Sold",
      },
      {
        action: "edited",
        actorName: "Jo Operator",
        at: "2026-12-01T10:00:00.000Z",
        subjectPlaces: null,
        wording: {
          changed: true,
          before: { incomplete: true, text: null },
          after: { incomplete: false, text: "After" },
        },
        note: null,
      },
    ]);
  });

  it.each([
    [
      "a view-only operator",
      { access: "view-only", mayChange: false },
      editableAgreement,
    ],
    [
      "an agreement whose state keeps requirements fixed",
      { access: "full", mayChange: true },
      { ...editableAgreement, requirementsEditable: false },
    ],
  ])("offers no change to %s", (_name, operator, agreement) => {
    const view = detailView({ changes: ALL_CHANGES }, operator, agreement);

    expect(view.editable).toBe(false);
    expect(view.requirement).toMatchObject({
      canEdit: false,
      canRemove: false,
      canRemoveSome: false,
      canRestore: false,
      canSplit: false,
    });
  });

  it.each([
    ["an operator who may change it", undefined, editableAgreement, true],
    [
      "a view-only operator",
      { access: "view-only", mayChange: false },
      editableAgreement,
      false,
    ],
    [
      "an agreement whose state keeps requirements fixed",
      undefined,
      { ...editableAgreement, requirementsEditable: false },
      false,
    ],
  ])(
    "says to %s which requirement a removed one was added again as",
    (_name, operator, agreement, says) => {
      const view = detailView(
        {
          included: false,
          addedAgain: {
            requirementId: "requirement:7",
            subjectRefs: ["action:2"],
          },
        },
        operator,
        agreement,
      );

      expect(view.requirement.addedAgain).toEqual(
        says
          ? { requirementId: "requirement:7", subjectPlaces: "parcel SX1 0002" }
          : null,
      );
    },
  );

  it("offers what Agreements allows and nothing more", () => {
    expect(detailView({ changes: NO_CHANGES }).requirement).toMatchObject({
      canEdit: false,
      canRemove: false,
      canRemoveSome: false,
      canRestore: false,
      canSplit: false,
    });
  });
});

describe("buildRequirementChangesView", () => {
  const changesPage = (requirements, page) =>
    buildRequirementChangesView(pageWith({ requirements }), page);

  it("lists every change newest first, each with its requirement", () => {
    const view = changesPage(
      [
        requirementWith({ changeHistory: [entry()] }),
        requirementWith({
          id: "requirement:2",
          referenceCode: null,
          title: "Keep records",
          subjectRefs: [],
          subjectNoun: PARCELS,
          changeHistory: [
            entry({
              revision: 2,
              timestamp: "2026-12-05T10:00:00.000Z",
              concernedSubjectRefs: [],
            }),
          ],
        }),
      ],
      1,
    );

    expect(view).toMatchObject({ count: 2, page: 1, pageCount: 1 });
    expect(
      view.changes.map(({ requirementId, name, appliesTo }) => [
        requirementId,
        name,
        appliesTo,
      ]),
    ).toEqual([
      ["requirement:2", "Keep records", "Whole agreement"],
      [
        "requirement:1",
        "HC-1 Cut hedges",
        "CH1 Hedgerow, parcels SX1 0001 and SX1 0002",
      ],
    ]);
    expect(view.changes[0].entry).toMatchObject({ action: "edited" });
  });

  it("names on each card the subjects its change concerned, as they were then", () => {
    const view = changesPage(
      [
        requirementWith({
          subjectRefs: ["action:1"],
          changeHistory: [
            entry({
              revision: 1,
              action: "added",
              timestamp: "2026-12-01T10:00:00.000Z",
              concernedSubjectRefs: ["action:1", "action:2"],
            }),
            entry({
              revision: 2,
              action: "removed",
              timestamp: "2026-12-02T10:00:00.000Z",
              subjectRefs: ["action:2"],
              partial: true,
              concernedSubjectRefs: ["action:2"],
            }),
          ],
        }),
        requirementWith({
          id: "requirement:3",
          subjectRefs: ["action:1", "action:2"],
          changeHistory: [
            entry({
              revision: 2,
              action: "split",
              timestamp: "2026-12-03T10:00:00.000Z",
              subjectRefs: ["item:1"],
              concernedSubjectRefs: ["item:1"],
            }),
          ],
        }),
      ],
      1,
    );

    expect(
      view.changes.map(({ entry: { action }, appliesTo }) => [
        action,
        appliesTo,
      ]),
    ).toEqual([
      ["split", "SIGN — Funding sign (item:1)"],
      ["removed", "CH1 — Hedgerow (action:2)"],
      ["added", "CH1 Hedgerow, parcels SX1 0001 and SX1 0002"],
    ]);
  });

  it("pages them 50 at a time, with no page past the last", () => {
    const changeHistory = Array.from({ length: 51 }, (_, index) =>
      entry({ revision: index + 2 }),
    );
    const requirements = [requirementWith({ changeHistory })];

    expect(changesPage(requirements, 1).changes).toHaveLength(50);
    expect(changesPage(requirements, 2)).toMatchObject({
      count: 51,
      page: 2,
      pageCount: 2,
      changes: [expect.objectContaining({ entry: expect.anything() })],
    });
    expect(changesPage(requirements, 3)).toBeNull();
  });

  it("answers one empty page when nothing has changed", () => {
    expect(changesPage([], 1)).toMatchObject({
      count: 0,
      page: 1,
      pageCount: 1,
      changes: [],
    });
    expect(changesPage([], 2)).toBeNull();
  });
});

describe("buildRequirementChangeView", () => {
  it.each([
    [{ requirementId: "requirement:1" }],
    [{ requirementId: "requirement:1", changed: false }],
    [{ requirementId: "requirement:1", removedRequirementId: "requirement:4" }],
    [{ requirementId: "requirement:1", splitRequirementId: "requirement:4" }],
  ])("answers where Grant Ops goes after the change: %j", (change) => {
    expect(buildRequirementChangeView(change)).toEqual(change);
  });
});
