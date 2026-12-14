import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Agreement } from "./agreement.js";
import { AgreementLifecycle } from "./agreement-lifecycle.js";
import { IncompleteAgreementRequirementsError } from "./incomplete-agreement-requirements.error.js";
import { InvalidAgreementTransitionError } from "./invalid-agreement-transition.error.js";
import { RequirementsDefinition } from "./requirement-definitions/requirements-definition.js";
import { Requirement } from "./requirement.js";

const readFixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../test/fixtures/requirements/${name}`, import.meta.url),
    ),
  );
const storedAgreementVersion = readFixture("stored-agreement-version.json");
const storedAgreement = readFixture("stored-agreement.json");
const storedWoodlandAgreement = readFixture("stored-woodland-agreement.json");

const lifecycle = new AgreementLifecycle({
  create: { target: "draft" },
  states: {
    draft: {
      applicantVisible: false,
      requirementsEditable: true,
      on: { review: { target: "review" }, offer: { target: "offered" } },
    },
    review: { applicantVisible: false, on: { offer: { target: "offered" } } },
    offered: { on: { accept: { target: "accepted" } } },
    accepted: { on: { terminate: { target: "terminated" } } },
    terminated: {},
  },
});

const withoutId = ({ _id, ...document }) => document;

const offeredValues = () => ({
  schemeCode: "WMP",
  name: "Oakridge Estate WMP",
  applicant: {
    business: {
      name: "Oakridge Estate",
      address: {
        line1: "Farm House",
        city: "York",
        postalCode: "YO1 1AA",
      },
    },
    customer: {
      name: { title: "Ms", first: "Alex", last: "Farmer" },
    },
  },
  application: { whitePigsCount: 5 },
  startDate: "2026-08-01",
  endDate: "2027-07-31",
  parcels: [{ id: "AA0108-0114", sheetId: "AA0108", parcelId: "0114" }],
  actions: [
    {
      id: "action:1",
      code: "largeWhite",
      parcel: "AA0108-0114",
      totalAmountPence: 5000,
    },
  ],
  items: [],
  totalAmountPence: 5000,
  paymentSchedule: {
    instalments: [
      {
        id: "instalment:1",
        dueDate: "2026-11-06",
        totalAmountPence: 5000,
        lineItems: [{ actionId: "action:1", amountPence: 5000 }],
      },
    ],
  },
});

const createAgreement = (overrides = {}) =>
  new Agreement({
    agreementNumber: "PMF900000001",
    version: 1,
    code: "pigs-might-fly",
    clientRef: "xnp-rr3-nfa",
    configVersion: "1.0.1",
    correlationId: "b5e8b244-6d60-42cd-8da6-3294c7439239",
    identifiers: { sbi: "900000013", frn: "1000000000" },
    ...offeredValues(),
    state: "offered",
    createdAt: "2026-07-17T11:29:00.000Z",
    updatedAt: "2026-07-17T11:29:00.000Z",
    ...overrides,
  });

const create = (overrides = {}) =>
  Agreement.create({
    agreementNumber: "PMF900000001",
    code: "pigs-might-fly",
    clientRef: "xnp-rr3-nfa",
    configVersion: "1.0.1",
    correlationId: "b5e8b244-6d60-42cd-8da6-3294c7439239",
    identifiers: { sbi: "900000013", frn: "1000000000" },
    values: offeredValues(),
    state: "offered",
    createdAt: "2026-07-17T11:29:00.000Z",
    lifecycle,
    requirementsDefinition: null,
    ...overrides,
  });

const requirementsDefinition = (templates, overrides = {}) =>
  new RequirementsDefinition({
    code: "pigs-might-fly",
    schemaVersion: 1,
    configVersion: "1.0.1",
    categories: [{ code: "GENERAL", label: "General", order: 1 }],
    templates: templates.map((template) => ({
      title: "A rule",
      category: "GENERAL",
      order: 1,
      mandatory: false,
      includedByDefault: true,
      components: [{ component: "paragraph", text: "Follow the rules." }],
      ...template,
    })),
    ...overrides,
  });

const keepRecords = { code: "KEEP_RECORDS", scope: { level: "agreement" } };

const recordFor = {
  code: "RECORD_FOR",
  scope: { level: "agreement" },
  components: [
    { component: "paragraph", text: "Keep records for {{years}} years." },
  ],
  parameters: { years: { type: "text", label: "Years" } },
};

describe("Agreement", () => {
  it("creates version 1 with immutable identity, offered values and equal timestamps", async () => {
    const agreement = await create();

    expect(agreement).toMatchObject({
      agreementNumber: "PMF900000001",
      version: 1,
      code: "pigs-might-fly",
      clientRef: "xnp-rr3-nfa",
      configVersion: "1.0.1",
      correlationId: "b5e8b244-6d60-42cd-8da6-3294c7439239",
      identifiers: { sbi: "900000013", frn: "1000000000" },
      ...offeredValues(),
      state: "offered",
      createdAt: "2026-07-17T11:29:00.000Z",
      updatedAt: "2026-07-17T11:29:00.000Z",
    });
    expect(agreement).not.toHaveProperty("payload");
    expect(agreement).not.toHaveProperty("supplementaryData");
    expect(agreement).not.toHaveProperty("paymentCalculation");
  });

  it("accepts the exact offered values and records acceptance time itself", () => {
    const agreement = createAgreement();

    const accepted = agreement.transition({
      lifecycle,
      actionName: "accept",
      transitionedAt: "2026-07-18T09:15:00.000Z",
    });

    expect(accepted).toMatchObject({
      state: "accepted",
      version: 2,
      updatedAt: "2026-07-18T09:15:00.000Z",
      acceptedAt: "2026-07-18T09:15:00.000Z",
      ...offeredValues(),
    });
    expect(agreement).toMatchObject({
      state: "offered",
      version: 1,
      acceptedAt: undefined,
    });
  });

  it("pins an explicitly resolved config version on transition", () => {
    const accepted = createAgreement().transition({
      lifecycle,
      actionName: "accept",
      transitionedAt: "2026-07-18T09:15:00.000Z",
      configVersion: "1.2.0",
    });

    expect(accepted.configVersion).toBe("1.2.0");
  });

  it("preserves the original acceptance time on later transitions", () => {
    const agreement = new Agreement({
      ...createAgreement(),
      version: 2,
      state: "accepted",
      updatedAt: "2026-07-18T09:15:00.000Z",
      acceptedAt: "2026-07-18T09:15:00.000Z",
    });

    const terminated = agreement.transition({
      lifecycle,
      actionName: "terminate",
      transitionedAt: "2026-07-19T10:00:00.000Z",
    });

    expect(terminated.acceptedAt).toBe("2026-07-18T09:15:00.000Z");
  });

  it("does not retain mutable references from creation", async () => {
    const identifiers = { sbi: "900000013" };
    const values = offeredValues();
    const agreement = await create({ identifiers, values });

    identifiers.sbi = "999999999";
    values.applicant.business.name = "Changed business";
    values.application.whitePigsCount = 99;
    values.actions[0].code = "changed";

    expect(agreement.identifiers.sbi).toBe("900000013");
    expect(agreement.applicant.business.name).toBe("Oakridge Estate");
    expect(agreement.application.whitePigsCount).toBe(5);
    expect(agreement.actions[0].code).toBe("largeWhite");
  });

  describe("requirements", () => {
    const requirement = (id, status) =>
      new Requirement({
        id,
        included: true,
        status,
        subjectRefs: [],
        changeHistory: [],
      });
    const draftWith = (...requirements) =>
      new Agreement({
        ...createAgreement({ state: "draft" }),
        requirements,
      });
    const transition = (agreement, actionName, values) =>
      agreement.transition({
        lifecycle,
        actionName,
        transitionedAt: "2026-07-18T09:15:00.000Z",
        values,
      });

    it.each([
      ["a spread copy", { ...requirement("requirement:1", "incomplete") }],
      [
        "a stored document",
        requirement("requirement:1", "incomplete").toDocument(),
      ],
    ])("holds only Requirements, never %s of one", (_name, copy) => {
      expect(() => draftWith(copy)).toThrow(
        expect.objectContaining({
          isBoom: true,
          message: "An agreement holds only Requirements",
        }),
      );
    });

    it("refuses a transition into a state the applicant sees while a requirement is incomplete", () => {
      const draft = draftWith(
        requirement("requirement:1", "complete"),
        requirement("requirement:2", "incomplete"),
      );

      expect(() => transition(draft, "offer")).toThrow(
        IncompleteAgreementRequirementsError,
      );
      expect(() => draft.assertCanTransition(lifecycle, "offer")).toThrow(
        expect.objectContaining({
          name: "IncompleteAgreementRequirementsError",
          incompleteIds: ["requirement:2"],
          message:
            'Agreement "PMF900000001" cannot be offered: requirements requirement:2 are incomplete',
        }),
      );
    });

    it.each([
      [
        "into a state the applicant does not see",
        [requirement("requirement:1", "incomplete")],
        "review",
        "review",
      ],
      [
        "when every included requirement is complete",
        [requirement("requirement:1", "complete")],
        "offer",
        "offered",
      ],
    ])(
      "lets a transition through %s",
      (_name, requirements, actionName, target) => {
        const draft = draftWith(...requirements);

        expect(
          draft.assertCanTransition(lifecycle, actionName).transition.target,
        ).toBe(target);
        expect(transition(draft, actionName).state).toBe(target);
      },
    );

    it("refuses a transition its state has no action for", () => {
      const draft = draftWith(requirement("requirement:1", "complete"));

      expect(() => transition(draft, "accept")).toThrow(
        InvalidAgreementTransitionError,
      );
      expect(() => draft.assertCanTransition(lifecycle, "accept")).toThrow(
        InvalidAgreementTransitionError,
      );
    });

    it.each([
      ["requirements", [requirement("requirement:1", "complete")]],
      ["state", "accepted"],
      ["version", 9],
      ["acceptedAt", "2026-07-18T09:15:00.000Z"],
      ["identitySequence", { action: 9 }],
    ])("refuses process values that set %s", (field, value) => {
      const draft = draftWith(requirement("requirement:1", "incomplete"));

      expect(() =>
        transition(draft, "review", { ...offeredValues(), [field]: value }),
      ).toThrow(`Agreement transition cannot set Agreement field "${field}"`);
    });

    it("refuses process values that change the application's facts", () => {
      const draft = draftWith(requirement("requirement:1", "complete"));

      expect(() =>
        transition(draft, "offer", {
          ...offeredValues(),
          applicant: { business: { name: "Someone else" } },
        }),
      ).toThrow(
        'Agreement transition cannot change immutable Agreement field "applicant"',
      );
    });

    it("takes the dates and amounts its processes set", () => {
      const draft = draftWith(requirement("requirement:1", "complete"));

      const offered = transition(draft, "offer", {
        ...offeredValues(),
        startDate: "2026-09-01",
        totalAmountPence: 7000,
      });

      expect(offered).toMatchObject({
        startDate: "2026-09-01",
        totalAmountPence: 7000,
        requirements: draft.requirements,
      });
    });

    it("answers its requirements, none until seeded", () => {
      const draft = draftWith(requirement("requirement:1", "complete"));

      expect(createAgreement().requirementList).toEqual([]);
      expect(draft.findRequirement("requirement:1")).toBe(
        draft.requirements[0],
      );
      expect(() => createAgreement().findRequirement("requirement:1")).toThrow(
        expect.objectContaining({
          output: expect.objectContaining({ statusCode: 404 }),
        }),
      );
    });
  });

  describe("creation", () => {
    it("seeds the requirements of its grant version, numbering from the first", async () => {
      const agreement = await create({
        state: "draft",
        values: offeredValues(),
        requirementsDefinition: requirementsDefinition([keepRecords]),
      });

      expect(agreement).toBeInstanceOf(Agreement);
      expect(agreement.requirements).toEqual([
        expect.objectContaining({
          id: "requirement:1",
          templateCode: "KEEP_RECORDS",
          templateConfigVersion: "1.0.1",
        }),
      ]);
    });

    it("seeds none where its grant version has no requirements definition", async () => {
      expect((await create()).requirements).toBeUndefined();
    });

    it("is never created without being given its requirements definition", async () => {
      await expect(
        create({ requirementsDefinition: undefined }),
      ).rejects.toThrow(
        "A new agreement needs its requirements definition, or null when its grant version has none",
      );
    });

    it.each([
      ["another grant", { code: "another-grant" }],
      ["another version", { configVersion: "1.0.2" }],
    ])(
      "refuses the requirements definition of %s",
      async (_name, overrides) => {
        await expect(
          create({
            requirementsDefinition: requirementsDefinition(
              [keepRecords],
              overrides,
            ),
          }),
        ).rejects.toThrow("is seeded from pigs-might-fly 1.0.1");
      },
    );

    it("refuses to create into a state the applicant sees with an incomplete requirement", async () => {
      await expect(
        create({ requirementsDefinition: requirementsDefinition([recordFor]) }),
      ).rejects.toThrow(IncompleteAgreementRequirementsError);
    });
  });

  describe("stored documents", () => {
    const written = {
      agreementNumber: "FPTT123456789",
      version: 2,
      code: "pigs-might-fly",
      clientRef: "abc-123",
      configVersion: "1.0.0",
      correlationId: "00000000-0000-4000-8000-000000000001",
      identifiers: { sbi: "106284736" },
      ...offeredValues(),
      identitySequence: { action: 1, item: 0, instalment: 1 },
      state: "offered",
      createdAt: "2026-07-01T09:00:00.000Z",
      updatedAt: "2026-07-02T09:00:00.000Z",
    };
    const { identitySequence, ...writtenWithoutSequence } = written;

    it.each([
      ["with its identity sequence", written],
      ["from before identity sequences", writtenWithoutSequence],
    ])(
      "stores an agreement without requirements %s as main writes it",
      (_name, stored) => {
        const document = Agreement.fromDocument(stored).toDocument();

        expect(document).toStrictEqual(written);
        expect(JSON.stringify(document)).toBe(JSON.stringify(written));
      },
    );

    it("drops a requirement sequence it once stored", () => {
      const stored = {
        ...written,
        identitySequence: { ...identitySequence, requirement: 0 },
      };

      expect(
        Agreement.fromDocument(stored).toDocument().identitySequence,
      ).toStrictEqual(identitySequence);
    });

    it.each([
      ["an agreement with requirements", storedAgreement],
      [
        "an accepted agreement version's snapshot",
        storedAgreementVersion.snapshot,
      ],
    ])("stores %s exactly as it was read", (_name, stored) => {
      const document = withoutId(stored);

      expect(
        JSON.stringify(Agreement.fromDocument(document).toDocument()),
      ).toBe(JSON.stringify(document));
    });

    it("stores a seeded woodland agreement with its acceptance time after its timestamps", () => {
      const document = withoutId(storedWoodlandAgreement);
      const { acceptedAt, createdAt, updatedAt, ...rest } = document;

      expect(
        JSON.stringify(Agreement.fromDocument(document).toDocument()),
      ).toBe(JSON.stringify({ ...rest, createdAt, updatedAt, acceptedAt }));
    });

    it("leaves out what the agreement does not have", () => {
      const document = Agreement.fromDocument(
        withoutId(storedWoodlandAgreement),
      ).toDocument();

      expect(document).not.toHaveProperty("annualAmountPence");
      expect(document).not.toHaveProperty("paymentSchedule");
    });
  });
});
