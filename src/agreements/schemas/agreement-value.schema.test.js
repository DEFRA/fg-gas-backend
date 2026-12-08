import { describe, expect, it } from "vitest";
import { agreementValueSchema } from "./agreement-value.schema.js";

const validate = (value) =>
  agreementValueSchema.validate(value, { abortEarly: false });

const fpttAgreementValues = {
  application: {
    parcel: [{ sourceField: "is deliberately grant-specific" }],
  },
  startDate: "2026-08-01",
  endDate: "2027-07-31",
  parcels: [
    {
      id: "AA0300-0301",
      sheetId: "AA0300",
      parcelId: "0301",
      area: { quantity: 0.0321, unit: "ha" },
    },
  ],
  actions: [
    {
      id: "action:1",
      code: "CMOR1",
      parcel: "AA0300-0301",
      quantity: 0.0321,
      unit: "ha",
      ratePence: 1060,
      annualAmountPence: 34,
    },
    {
      id: "action:2",
      code: "CMOR1",
      annualAmountPence: 27200,
    },
  ],
  items: [],
  annualAmountPence: 32553,
  totalAmountPence: 32553,
  paymentSchedule: {
    frequency: "Quarterly",
    instalments: [
      {
        id: "instalment:1",
        dueDate: "2026-11-15",
        totalAmountPence: 6810,
        lineItems: [
          { actionId: "action:1", amountPence: 10 },
          { actionId: "action:2", amountPence: 6800 },
        ],
      },
    ],
  },
};

const pmfAgreementValues = {
  application: {
    isPigFarmer: true,
    totalPigs: 5,
    pigBreeds: ["largeWhite"],
    whitePigsCount: 5,
    britishLandracePigsCount: 0,
    berkshirePigsCount: 0,
    otherPigsCount: 0,
  },
  startDate: "2026-08-01",
  endDate: "2027-07-31",
  actions: [
    {
      id: "action:1",
      code: "largeWhite",
      description: "Large White Pig",
      quantity: 5,
      unit: "head",
      ratePence: 6400,
      totalAmountPence: 32000,
    },
  ],
  items: [],
  totalAmountPence: 32000,
  paymentSchedule: {
    instalments: [
      {
        id: "instalment:1",
        dueDate: "2026-11-06",
        totalAmountPence: 32000,
        lineItems: [{ actionId: "action:1", amountPence: 32000 }],
      },
    ],
  },
};

const wmpAgreementValues = {
  application: {
    schemeData: { oldWoodlandAreaHa: 12.5, newWoodlandAreaHa: 3.25 },
  },
  startDate: "2026-09-01",
  endDate: "2029-08-31",
  parcels: [
    {
      id: "AA0108-0114",
      sheetId: "AA0108",
      parcelId: "0114",
      area: { quantity: 5.2182, unit: "ha" },
    },
    {
      id: "AA0108-0116",
      sheetId: "AA0108",
      parcelId: "0116",
      area: { quantity: 2.1703, unit: "ha" },
    },
  ],
  actions: [],
  items: [
    {
      id: "item:1",
      code: "WMP1",
      quantity: 15.75,
      unit: "ha",
      totalAmountPence: 157500,
    },
  ],
  totalAmountPence: 157500,
};

describe("agreementValueSchema", () => {
  it.each([
    ["FPTT", fpttAgreementValues],
    ["PMF", pmfAgreementValues],
    ["WMP", wmpAgreementValues],
  ])("accepts a valid %s-like Agreement value", (_grant, value) => {
    expect(validate(value).error).toBeUndefined();
  });

  it("accepts frozen Agreement party, name and scheme facts", () => {
    const value = structuredClone(wmpAgreementValues);
    value.schemeCode = "WMP";
    value.name = "Oakridge Estate WMP";
    value.applicant = {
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
    };

    expect(validate(value).error).toBeUndefined();
  });

  it("rejects unknown fields inside the frozen Applicant", () => {
    const value = structuredClone(wmpAgreementValues);
    value.applicant = {
      business: {
        name: "Oakridge Estate",
        address: { postalCode: "YO1 1AA", secretReference: "hidden" },
      },
      customer: { name: { first: "Alex", last: "Farmer" } },
    };

    expect(validate(value).error?.message).toContain(
      '"applicant.business.address.secretReference" is not allowed',
    );
  });

  it.each([
    ["actions", "action:1"],
    ["items", "item:1"],
  ])("rejects duplicate IDs within %s", (entryType, duplicateId) => {
    const value = structuredClone(wmpAgreementValues);
    value[entryType] = [
      { id: duplicateId, code: "CODE", parcel: "AA0108-0114" },
      { id: duplicateId, code: "CODE", parcel: "AA0108-0114" },
    ];

    expect(validate(value).error?.message).toContain(
      `"${entryType}[1]" contains a duplicate value`,
    );
  });

  it.each([
    ["actions", "action:0"],
    ["actions", "action:01"],
    ["items", "item:-1"],
    ["items", "action:1"],
  ])("rejects malformed %s IDs", (entryType, id) => {
    const value = structuredClone(wmpAgreementValues);
    value[entryType] = [{ id, code: "CODE" }];

    expect(validate(value).error?.message).toContain(`"${entryType}[0].id"`);
  });

  it("allows duplicate codes and duplicate code/Parcel pairs", () => {
    const value = structuredClone(fpttAgreementValues);
    value.actions[1] = {
      id: "action:2",
      code: "CMOR1",
      parcel: "AA0300-0301",
      quantity: 0.01,
      unit: "ha",
    };

    expect(validate(value).error).toBeUndefined();
  });

  it.each([
    ["0301-AA0300", "the components in the wrong order"],
    ["AA0300-0000", "a Parcel ID that differs from parcelId"],
  ])("rejects a composite Parcel ID with %s", (id) => {
    const value = structuredClone(fpttAgreementValues);
    value.parcels[0].id = id;

    expect(validate(value).error?.message).toContain(
      '"parcels[0].id" must equal "AA0300-0301"',
    );
  });

  it.each(["sheetId", "parcelId"])(
    "requires Parcel component %s to be a string",
    (component) => {
      const value = structuredClone(wmpAgreementValues);
      value.parcels[0][component] = 7555;

      expect(validate(value).error?.message).toContain(
        `"parcels[0].${component}" must be a string`,
      );
    },
  );

  it("rejects duplicate Parcel IDs", () => {
    const value = structuredClone(fpttAgreementValues);
    value.parcels.push(structuredClone(value.parcels[0]));

    expect(validate(value).error?.message).toContain(
      '"parcels[1]" contains a duplicate value',
    );
  });

  it.each([
    ["actions", { quantity: 1 }, "unit"],
    ["actions", { unit: "ha" }, "quantity"],
    ["items", { quantity: 1 }, "unit"],
    ["items", { unit: "ha" }, "quantity"],
  ])(
    "requires quantity and unit together for %s",
    (entryType, measurement, missingField) => {
      const value = structuredClone(wmpAgreementValues);
      value[entryType] = [
        {
          id: entryType === "actions" ? "action:1" : "item:1",
          code: "CODE",
          ...measurement,
        },
      ];

      expect(validate(value).error?.message).toContain(missingField);
    },
  );

  it.each(["quantity", "unit"])("requires Parcel area %s", (missingField) => {
    const value = structuredClone(wmpAgreementValues);
    delete value.parcels[0].area[missingField];

    expect(validate(value).error?.message).toContain(
      `"parcels[0].area.${missingField}" is required`,
    );
  });

  it.each([1.5, "157500", Number.MAX_SAFE_INTEGER + 1])(
    "rejects non-integer or unsafe pence value %s",
    (amount) => {
      const value = structuredClone(wmpAgreementValues);
      value.totalAmountPence = amount;

      expect(validate(value).error?.message).toContain(
        '"totalAmountPence" must be',
      );
    },
  );

  it("rejects an inverted Agreement date range", () => {
    const value = structuredClone(wmpAgreementValues);
    value.startDate = "2029-09-01";

    expect(validate(value).error?.message).toContain(
      "Agreement startDate must be on or before endDate",
    );
  });

  it.each(["actions", "items"])(
    "rejects an inverted %s entry date range",
    (entryType) => {
      const value = structuredClone(wmpAgreementValues);
      value[entryType] = [
        {
          id: entryType === "actions" ? "action:1" : "item:1",
          code: "CODE",
          startDate: "2027-02-01",
          endDate: "2027-01-31",
        },
      ];

      expect(validate(value).error?.message).toContain(
        `${entryType}[0] startDate must be on or before endDate`,
      );
    },
  );

  it.each([
    ["actions", "startDate", "2026-08-31"],
    ["actions", "startDate", "2029-09-01"],
    ["items", "endDate", "2026-08-31"],
    ["items", "endDate", "2029-09-01"],
  ])(
    "rejects an %s entry %s outside the Agreement range",
    (entryType, field, date) => {
      const value = structuredClone(wmpAgreementValues);
      value[entryType] = [
        {
          id: entryType === "actions" ? "action:1" : "item:1",
          code: "CODE",
          [field]: date,
        },
      ];

      expect(validate(value).error?.message).toContain(
        `${entryType}[0].${field} must be within the Agreement date range`,
      );
    },
  );

  it.each(["2026-02-30", "01/09/2026"])(
    "rejects invalid Agreement date %s",
    (startDate) => {
      const value = structuredClone(wmpAgreementValues);
      value.startDate = startDate;

      expect(validate(value).error?.message).toContain('"startDate"');
    },
  );

  it.each(["actions", "items"])(
    "rejects a dangling Parcel reference from %s",
    (entryType) => {
      const value = structuredClone(wmpAgreementValues);
      value[entryType] = [
        {
          id: entryType === "actions" ? "action:1" : "item:1",
          code: "CODE",
          parcel: "AA0108-0000",
        },
      ];

      expect(validate(value).error?.message).toContain(
        `${entryType}[0].parcel references unknown Parcel "AA0108-0000"`,
      );
    },
  );

  it.each(["actions", "items"])(
    "rejects a %s hectare quantity over its Parcel area",
    (entryType) => {
      const value = structuredClone(wmpAgreementValues);
      value[entryType] = [
        {
          id: entryType === "actions" ? "action:1" : "item:1",
          code: "CODE",
          parcel: "AA0108-0114",
          quantity: 5.2183,
          unit: "ha",
        },
      ];

      expect(validate(value).error?.message).toContain(
        `${entryType}[0].quantity must not exceed Parcel "AA0108-0114" area`,
      );
    },
  );

  it("accepts a hectare quantity equal to its Parcel area", () => {
    const value = structuredClone(wmpAgreementValues);
    value.items = [
      {
        id: "item:1",
        code: "CODE",
        parcel: "AA0108-0114",
        quantity: 5.2182,
        unit: "ha",
      },
    ];

    expect(validate(value).error).toBeUndefined();
  });

  it.each([
    ["Action", fpttAgreementValues],
    [
      "Item",
      {
        application: {},
        actions: [],
        items: [{ id: "item:1", code: "CAP1", totalAmountPence: 1000 }],
        totalAmountPence: 1000,
        paymentSchedule: {
          instalments: [
            {
              id: "instalment:1",
              dueDate: "2029-09-01",
              totalAmountPence: 1000,
              lineItems: [{ itemId: "item:1", amountPence: 1000 }],
            },
          ],
        },
      },
    ],
  ])("accepts a valid %s line-item reference", (_entryType, value) => {
    expect(validate(value).error).toBeUndefined();
  });

  it.each([
    ["neither", {}],
    ["both", { actionId: "action:1", itemId: "item:1" }],
  ])(
    "rejects a Payment Schedule line item with %s reference type",
    (_referenceTypes, references) => {
      const value = structuredClone(fpttAgreementValues);
      value.paymentSchedule.instalments[0].lineItems[0] = {
        ...references,
        amountPence: 10,
      };

      expect(validate(value).error?.message).toContain(
        "must contain exclusively one of [actionId, itemId]",
      );
    },
  );

  it.each([
    ["actionId", "action:99"],
    ["itemId", "item:99"],
  ])("rejects a dangling line-item %s", (referenceType, reference) => {
    const value = structuredClone(fpttAgreementValues);
    value.paymentSchedule.instalments[0].lineItems[0] = {
      [referenceType]: reference,
      amountPence: 10,
    };

    expect(validate(value).error?.message).toContain(
      `line item ${referenceType} references unknown entry "${reference}"`,
    );
  });

  it("accepts a closed Payment publication description on each schedule line", () => {
    const value = structuredClone(fpttAgreementValues);
    value.paymentSchedule.instalments[0].lineItems[0].description =
      "2026-11-15: Parcel: AA0300-0301: Winter cover";
    value.paymentSchedule.instalments[0].lineItems[1].description =
      "2026-11-15: One-off payment per agreement per year for Farm review";

    expect(validate(value).error).toBeUndefined();
  });

  it.each(["", 42])(
    "rejects malformed schedule-line publication description %j",
    (description) => {
      const value = structuredClone(fpttAgreementValues);
      value.paymentSchedule.instalments[0].lineItems[0].description =
        description;

      expect(validate(value).error?.message).toContain(
        '"paymentSchedule.instalments[0].lineItems[0].description"',
      );
    },
  );

  it("rejects arbitrary schedule-line Payment metadata", () => {
    const value = structuredClone(fpttAgreementValues);
    value.paymentSchedule.instalments[0].lineItems[0].schemeCode = "PATCH";

    expect(validate(value).error?.message).toContain(
      '"paymentSchedule.instalments[0].lineItems[0].schemeCode" is not allowed',
    );
  });

  it("accepts an existing due-payment correlation ID on an Instalment", () => {
    const value = structuredClone(fpttAgreementValues);
    value.paymentSchedule.instalments[0].correlationId =
      "324b1946-7c0f-4be0-8573-020e482c9a8d";

    expect(validate(value).error).toBeUndefined();
  });

  it("accepts a balanced Instalment", () => {
    expect(validate(fpttAgreementValues).error).toBeUndefined();
  });

  it("rejects an unbalanced Instalment", () => {
    const value = structuredClone(fpttAgreementValues);
    value.paymentSchedule.instalments[0].totalAmountPence = 6809;

    expect(validate(value).error?.message).toContain(
      "totalAmountPence must equal the sum of lineItems amountPence",
    );
  });

  it("accepts empty lineItems when the Instalment total is zero", () => {
    const value = structuredClone(fpttAgreementValues);
    value.paymentSchedule.instalments[0].totalAmountPence = 0;
    value.paymentSchedule.instalments[0].lineItems = [];

    expect(validate(value).error).toBeUndefined();
  });

  it("rejects empty lineItems when the Instalment total is non-zero", () => {
    const value = structuredClone(fpttAgreementValues);
    value.paymentSchedule.instalments[0].lineItems = [];

    expect(validate(value).error?.message).toContain(
      "totalAmountPence must equal the sum of lineItems amountPence",
    );
  });

  it("rejects the unknown allocations field", () => {
    const value = structuredClone(fpttAgreementValues);
    value.paymentSchedule.instalments[0].allocations = [];

    expect(validate(value).error?.message).toContain(
      '"paymentSchedule.instalments[0].allocations" is not allowed',
    );
  });

  it("rejects duplicate Payment Schedule Instalment IDs", () => {
    const value = structuredClone(fpttAgreementValues);
    value.paymentSchedule.instalments.push(
      structuredClone(value.paymentSchedule.instalments[0]),
    );

    expect(validate(value).error?.message).toContain(
      '"paymentSchedule.instalments[1]" contains a duplicate value',
    );
  });

  it.each(["totalAmountPence", "amountPence"])(
    "requires integer pence for Payment Schedule %s",
    (field) => {
      const value = structuredClone(fpttAgreementValues);
      const instalment = value.paymentSchedule.instalments[0];

      if (field === "totalAmountPence") {
        instalment[field] = 1.5;
      } else {
        instalment.lineItems[0][field] = 1.5;
      }

      expect(validate(value).error?.message).toContain("must be an integer");
    },
  );

  it.each([
    ["Agreement", (value) => (value.totalAmountPennies = 10)],
    ["Parcel", (value) => (value.parcels[0].sheet = "AA0108")],
    ["Parcel area", (value) => (value.parcels[0].area.units = "ha")],
    ["Revenue Action", (value) => (value.actions[0].actionCode = "CODE")],
    [
      "Capital Item",
      (value) =>
        value.items.push({ id: "item:1", code: "CODE", itemCode: "CODE" }),
    ],
    [
      "Payment Schedule",
      (value) => (value.paymentSchedule.paymentFrequency = "Quarterly"),
    ],
    [
      "Instalment",
      (value) =>
        (value.paymentSchedule.instalments[0].paymentDate = "2026-01-01"),
    ],
    [
      "line item",
      (value) =>
        (value.paymentSchedule.instalments[0].lineItems[0].amountPennies = 10),
    ],
  ])("rejects an unknown normalised %s field", (_label, addUnknownField) => {
    const value = structuredClone(fpttAgreementValues);
    addUnknownField(value);

    expect(validate(value).error?.message).toContain("is not allowed");
  });

  it("allows arbitrary grant-specific fields inside Application", () => {
    const value = structuredClone(wmpAgreementValues);
    value.application = {
      unknownGrant: {
        nested: [{ sourceField: true, retainedExactly: { answer: 42 } }],
      },
    };

    expect(validate(value).error).toBeUndefined();
  });
});

const requirement = (overrides = {}) => ({
  id: "requirement:1",
  revision: 1,
  templateCode: "FENCING",
  templateConfigVersion: "1.0.0",
  subjectRefs: ["action:1"],
  origin: "seeded",
  mandatory: false,
  allowMultiple: false,
  editable: true,
  included: true,
  status: "complete",
  parameterValues: { metres: 10 },
  lastModifiedBy: null,
  lastModifiedAt: null,
  changeHistory: [],
  ...overrides,
});

const withRequirements = (...requirements) => ({
  ...structuredClone(fpttAgreementValues),
  items: [{ id: "item:1", code: "ITEM_A" }],
  requirements,
});

describe("agreementValueSchema requirements", () => {
  it("accepts an Agreement without requirements", () => {
    expect(validate(fpttAgreementValues).error).toBeUndefined();
  });

  it("accepts requirements covering the agreement, its actions and its items", () => {
    const value = withRequirements(
      requirement({
        id: "requirement:1",
        templateCode: "RECORDS",
        subjectRefs: [],
      }),
      requirement({
        id: "requirement:2",
        subjectRefs: ["action:1", "action:2"],
      }),
      requirement({
        id: "requirement:3",
        templateCode: "ITEMS",
        subjectRefs: ["item:1"],
      }),
      requirement({
        id: "requirement:4",
        subjectRefs: ["action:1"],
        splitFromId: "requirement:2",
        included: false,
        lastModifiedBy: { id: "operator-1", name: "Sam Operator" },
        lastModifiedAt: "2026-12-01T10:00:00.000Z",
        changeHistory: [
          {
            revision: 1,
            action: "removed",
            actor: { id: "operator-1", name: "Sam Operator" },
            timestamp: "2026-12-01T10:00:00.000Z",
            subjectRefs: ["action:1"],
            splitFromId: "requirement:2",
          },
        ],
      }),
    );

    expect(validate(value).error).toBeUndefined();
  });

  it.each([
    [
      "a split entry that names no moved subjects",
      {
        action: "split",
        splitFromId: "requirement:2",
        values: { before: {}, after: {} },
      },
      /changeHistory\[0\]\.subjectRefs" is required/,
    ],
    [
      "a split entry that names both sides",
      {
        action: "split",
        subjectRefs: ["action:1"],
        splitFromId: "requirement:2",
        splitRequirementId: "requirement:3",
      },
      /conflict between optional exclusive peers/,
    ],
    [
      "wording on an edit",
      {
        action: "edited",
        values: { before: {}, after: {} },
        beforeText: "Maintain 10 metres of fencing.",
      },
      /changeHistory\[0\]\.beforeText" is not allowed/,
    ],
    [
      "an edit without values",
      { action: "edited" },
      /changeHistory\[0\]\.values" is required/,
    ],
    [
      "an addition without values",
      { action: "added" },
      /changeHistory\[0\]\.values" is required/,
    ],
    [
      "values before an addition",
      { action: "added", values: { before: {}, after: { metres: 10 } } },
      /changeHistory\[0\]\.values\.before" must be \[null\]/,
    ],
    [
      "no values before an edit",
      { action: "edited", values: { before: null, after: { metres: 10 } } },
      /changeHistory\[0\]\.values\.before" must be of type object/,
    ],
    [
      "a split part without values",
      {
        action: "split",
        subjectRefs: ["action:1"],
        splitFromId: "requirement:2",
      },
      /changeHistory\[0\]\.values" is required/,
    ],
    [
      "values on the source's split entry",
      {
        action: "split",
        subjectRefs: ["action:1"],
        splitRequirementId: "requirement:3",
        values: { before: {}, after: {} },
      },
      /changeHistory\[0\]\.values" is not allowed/,
    ],
    [
      "values on a removal",
      { action: "removed", values: { before: {}, after: {} } },
      /changeHistory\[0\]\.values" is not allowed/,
    ],
    [
      "values on a restore",
      { action: "restored", values: { before: {}, after: {} } },
      /changeHistory\[0\]\.values" is not allowed/,
    ],
    [
      "a split link on a restore",
      {
        action: "restored",
        subjectRefs: ["action:1"],
        splitFromId: "requirement:2",
      },
      /changeHistory\[0\]\.splitFromId" is not allowed/,
    ],
    [
      "split details on an edit",
      {
        action: "edited",
        subjectRefs: ["action:1"],
        values: { before: {}, after: {} },
      },
      /changeHistory\[0\]\.subjectRefs" is not allowed/,
    ],
  ])("refuses %s", (_name, entry, message) => {
    const value = withRequirements(
      requirement({
        lastModifiedBy: { id: "operator-1", name: "Sam Operator" },
        lastModifiedAt: "2026-12-01T10:00:00.000Z",
        changeHistory: [
          {
            revision: 1,
            actor: { id: "operator-1", name: "Sam Operator" },
            timestamp: "2026-12-01T10:00:00.000Z",
            ...entry,
          },
        ],
      }),
    );

    expect(validate(value).error?.message).toMatch(message);
  });

  it("accepts an incomplete requirement", () => {
    const value = withRequirements(
      requirement({ status: "incomplete", parameterValues: {} }),
    );

    expect(validate(value).error).toBeUndefined();
  });

  it("accepts the values each change that sets them records", () => {
    const actor = { id: "operator-1", name: "Sam Operator" };
    const at = "2026-12-01T10:00:00.000Z";
    const value = withRequirements(
      requirement({
        id: "requirement:1",
        revision: 3,
        lastModifiedBy: actor,
        lastModifiedAt: at,
        changeHistory: [
          {
            revision: 2,
            action: "edited",
            actor,
            timestamp: at,
            values: { before: { metres: 5 }, after: { metres: 10 } },
          },
          {
            revision: 3,
            action: "split",
            actor,
            timestamp: at,
            subjectRefs: ["action:2"],
            splitRequirementId: "requirement:2",
          },
        ],
      }),
      requirement({
        id: "requirement:2",
        subjectRefs: ["action:2"],
        splitFromId: "requirement:1",
        parameterValues: { metres: 20 },
        lastModifiedBy: actor,
        lastModifiedAt: at,
        changeHistory: [
          {
            revision: 1,
            action: "split",
            actor,
            timestamp: at,
            values: { before: { metres: 10 }, after: { metres: 20 } },
            subjectRefs: ["action:2"],
            splitFromId: "requirement:1",
          },
        ],
      }),
      requirement({
        id: "requirement:3",
        templateCode: "RECORDS",
        origin: "added",
        subjectRefs: [],
        lastModifiedBy: actor,
        lastModifiedAt: at,
        changeHistory: [
          {
            revision: 1,
            action: "added",
            actor,
            timestamp: at,
            values: { before: null, after: { metres: 10 } },
          },
        ],
      }),
    );

    expect(validate(value).error).toBeUndefined();
  });

  it.each([
    ["text", "Maintain 10 metres of fencing."],
    ["title", "Maintain fencing"],
    ["categoryCode", "GENERAL"],
  ])("rejects a requirement storing its %s", (key, stored) => {
    expect(
      validate(withRequirements(requirement({ [key]: stored }))).error?.message,
    ).toContain(`"requirements[0].${key}" is not allowed`);
  });

  it("rejects a requirement covering an unknown action", () => {
    expect(
      validate(withRequirements(requirement({ subjectRefs: ["action:9"] })))
        .error?.message,
    ).toContain(
      "requirements[0].subjectRefs references an unknown action or item",
    );
  });

  it("rejects a requirement mixing actions and items", () => {
    expect(
      validate(
        withRequirements(requirement({ subjectRefs: ["action:1", "item:1"] })),
      ).error?.message,
    ).toContain("requirements[0].subjectRefs must not mix actions and items");
  });

  it.each([
    ["itself", "requirement:1"],
    ["an unknown requirement", "requirement:7"],
  ])("rejects a requirement split from %s", (_label, splitFromId) => {
    expect(
      validate(withRequirements(requirement({ splitFromId }))).error?.message,
    ).toContain(
      "requirements[0].splitFromId must reference another requirement",
    );
  });

  it.each([
    ["an action", ["action:1", "action:2"], ["action:2"]],
    ["the agreement", [], []],
  ])(
    "rejects two included requirements from one template covering %s",
    (_label, firstRefs, secondRefs) => {
      const value = withRequirements(
        requirement({ id: "requirement:1", subjectRefs: firstRefs }),
        requirement({ id: "requirement:2", subjectRefs: secondRefs }),
      );

      expect(validate(value).error?.message).toContain(
        "requirements[1] covers a subject another included requirement from its template already covers",
      );
    },
  );

  it("rejects a repeatable requirement covering the subject of one that is not", () => {
    const value = withRequirements(
      requirement({ id: "requirement:1" }),
      requirement({ id: "requirement:2", allowMultiple: true }),
    );

    expect(validate(value).error?.message).toContain(
      "requirements[1] covers a subject another included requirement from its template already covers",
    );
  });

  it("rejects duplicate requirement IDs", () => {
    const value = withRequirements(
      requirement({ templateCode: "A" }),
      requirement({ templateCode: "B" }),
    );

    expect(validate(value).error?.message).toContain(
      '"requirements[1]" contains a duplicate value',
    );
  });

  it("rejects an excluded mandatory requirement", () => {
    expect(
      validate(
        withRequirements(requirement({ mandatory: true, included: false })),
      ).error?.message,
    ).toContain("is mandatory, so must be included");
  });
});
