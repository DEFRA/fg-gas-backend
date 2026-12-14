import Boom from "@hapi/boom";
import { MongoServerError } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { db } from "../../common/mongo-client.js";
import { GrantDocument } from "../models/grant-document.js";
import { Grant } from "../models/grant.js";
import {
  findByCode,
  findQuestionSchemas,
  findStoredGrantDocument,
  findStoredGrantSummary,
  findStoredVersions,
  save,
} from "./grant.repository.js";

vi.mock("../../common/mongo-client.js");

// How the resolver stores a fetched definition.
const saveDefinition = async (definition, version) => {
  const grant = new Grant({ ...definition, version });
  await save(grant);
  return grant;
};

describe("save", () => {
  it("stores a Grant in the repository", async () => {
    const insertOne = vi.fn().mockResolvedValueOnce({
      insertedId: "1",
    });

    db.collection.mockReturnValue({
      insertOne,
    });

    await save(
      new Grant({
        code: "1",
        version: "0.0.0",
        metadata: {
          description: "test",
          startDate: "2021-01-01T00:00:00.000Z",
        },
        actions: [
          {
            method: "GET",
            name: "test",
            url: "http://localhost",
          },
        ],
        questions: {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          type: "object",
        },
      }),
    );

    expect(db.collection).toHaveBeenCalledWith("grants");

    expect(insertOne).toHaveBeenCalledWith(
      new GrantDocument({
        code: "1",
        version: "0.0.0",
        metadata: {
          description: "test",
          startDate: "2021-01-01T00:00:00.000Z",
        },
        actions: [
          {
            method: "GET",
            name: "test",
            url: "http://localhost",
          },
        ],
        amendablePositions: [],
        entitlementTemplates: [],
      }),
      { session: undefined },
    );
  });

  it("throws Boom.conflict when a grant with same code already exists", async () => {
    const error = new MongoServerError("E11000 duplicate key error collection");
    error.code = 11000;

    db.collection.mockReturnValue({
      insertOne: vi.fn().mockRejectedValueOnce(error),
    });

    await expect(
      save(
        new Grant({
          code: "1",
          version: "0.0.0",
          metadata: {
            description: "test",
            startDate: "2021-01-01T00:00:00.000Z",
          },
          actions: [
            {
              method: "GET",
              name: "test",
              url: "http://localhost",
            },
          ],
          questions: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
          },
        }),
      ),
    ).rejects.toThrow(
      Boom.conflict('Grant with code "1" version "0.0.0" already exists'),
    );
  });

  it("throws when an error occurs", async () => {
    const error = new Error("test");

    db.collection.mockReturnValue({
      insertOne: vi.fn().mockRejectedValueOnce(error),
    });

    await expect(
      save(
        new Grant({
          code: "1",
          version: "0.0.0",
          metadata: {
            description: "test",
            startDate: "2021-01-01T00:00:00.000Z",
          },
          actions: [
            {
              method: "GET",
              name: "test",
              url: "http://localhost",
            },
          ],
          questions: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
          },
        }),
      ),
    ).rejects.toThrow(error);
  });
});

describe("findByCode", () => {
  it("passes the version through to the filter without a default", async () => {
    const findOne = vi.fn().mockResolvedValueOnce(null);

    db.collection.mockReturnValue({
      findOne,
    });

    await findByCode("adding-value");

    expect(findOne).toHaveBeenCalledWith({
      code: "adding-value",
      version: undefined,
    });
  });

  it("returns a grant for an explicit version", async () => {
    const findOne = vi.fn().mockResolvedValueOnce({
      code: "adding-value",
      version: "1.0.0",
      metadata: {
        description: "test v1",
        startDate: "2021-01-01T00:00:00.000Z",
      },
      actions: [],
    });

    db.collection.mockReturnValue({
      findOne,
    });

    const result = await findByCode("adding-value", "1.0.0");

    expect(findOne).toHaveBeenCalledWith({
      code: "adding-value",
      version: "1.0.0",
    });

    expect(result).toStrictEqual(
      new Grant({
        code: "adding-value",
        version: "1.0.0",
        metadata: {
          description: "test v1",
          startDate: "2021-01-01T00:00:00.000Z",
        },
        actions: [],
      }),
    );
  });

  it("returns null when no match found for a given version", async () => {
    db.collection.mockReturnValue({
      findOne: vi.fn().mockResolvedValueOnce(null),
    });

    const result = await findByCode("woodland", "9.9.9");
    expect(result).toBeNull();
  });
});

describe("actions", () => {
  it("refuses to store a grant definition without actions", async () => {
    const insertOne = vi.fn();
    db.collection.mockReturnValue({ insertOne });

    await expect(
      saveDefinition(
        {
          code: "woodland",
          metadata: {
            description: "test",
            startDate: "2021-01-01T00:00:00.000Z",
          },
          phases: [],
        },
        "1.0.0",
      ),
    ).rejects.toThrow('Grant "woodland" actions must be an array');
    expect(insertOne).not.toHaveBeenCalled();
  });
});

describe("metadata.startDate", () => {
  it.each(["soon", { $date: "soon" }])(
    "refuses to store a grant definition whose start date %o is no instant",
    async (startDate) => {
      const insertOne = vi.fn();
      db.collection.mockReturnValue({ insertOne });

      await expect(
        saveDefinition(
          {
            code: "woodland",
            metadata: { description: "test", startDate },
            actions: [],
            phases: [],
          },
          "1.0.0",
        ),
      ).rejects.toThrow('Grant start date "soon" is not an instant');
      expect(insertOne).not.toHaveBeenCalled();
    },
  );
});

describe("entitlementTemplates", () => {
  const phases = [
    {
      code: "PHASE_PRE_AWARD",
      stages: [
        {
          code: "STAGE_PREPARE_CLAIM",
          statuses: [{ code: "STATUS_PREPARING_CLAIM", validFrom: [] }],
        },
      ],
    },
    {
      code: "PHASE_CLAIM",
      stages: [
        {
          code: "STAGE_AWAITING_CLAIM",
          statuses: [{ code: "STATUS_AWAITING_CLAIM", validFrom: [] }],
        },
        {
          code: "STAGE_CLAIM_COMPLETE",
          statuses: [{ code: "STATUS_CLAIM_COMPLETE", validFrom: [] }],
        },
      ],
    },
  ];

  // The WMP template exactly as the grant definition writes it, so the
  // round-trip tests below prove the documented shape survives Mongo unchanged
  // - nulls, nested fields map and all.
  const entitlementTemplates = [
    {
      claimCode: "ENT_CS_CAPITAL_PA3",
      name: "PA3 Woodland Management Plan entitlement",
      description:
        "The maximum eligible woodland area that can be claimed under PA3.",
      materialised: false,
      fields: {
        totalHectares: {
          input: true,
          label: "Total area of eligible woodland",
          unitType: "decimal",
          decimalPlaces: 4,
          unit: "HA",
          minValue: 0.5,
          maxValue: null,
        },
        actionCode: {
          input: false,
          value: "PA3",
          unitType: "string",
          minLength: 1,
          maxLength: null,
        },
        actionVersion: {
          input: false,
          value: "jsonata: $.agreement.actions[code='PA3'].version",
          unitType: "string",
          minLength: 1,
          maxLength: null,
        },
      },
      maxEntitlements: 1,
      availableAt: [
        {
          phase: "PHASE_PRE_AWARD",
          stage: "STAGE_PREPARE_CLAIM",
          status: "STATUS_PREPARING_CLAIM",
        },
      ],
      claim: {
        limits: { maximumClaims: 1, allowsPartialClaims: false },
        requiresApproval: false,
        requiresEvidence: false,
      },
    },
  ];

  it("persists entitlementTemplates on the stored document when saving a grant", async () => {
    const insertOne = vi.fn().mockResolvedValueOnce({ insertedId: "1" });

    db.collection.mockReturnValue({ insertOne });

    await save(
      new Grant({
        code: "woodland",
        version: "0.0.0",
        metadata: {
          description: "test",
          startDate: "2021-01-01T00:00:00.000Z",
        },
        actions: [],
        phases,
        entitlementTemplates,
      }),
    );

    expect(insertOne).toHaveBeenCalledWith(
      new GrantDocument({
        code: "woodland",
        version: "0.0.0",
        metadata: {
          description: "test",
          startDate: "2021-01-01T00:00:00.000Z",
        },
        actions: [],
        phases,
        amendablePositions: [],
        entitlementTemplates,
      }),
      { session: undefined },
    );
  });

  it("rehydrates entitlementTemplates from a stored document via findByCode", async () => {
    const findOne = vi.fn().mockResolvedValueOnce({
      code: "woodland",
      version: "1.0.0",
      metadata: {
        description: "test",
        startDate: "2021-01-01T00:00:00.000Z",
      },
      actions: [],
      phases,
      entitlementTemplates,
    });

    db.collection.mockReturnValue({ findOne });

    const result = await findByCode("woodland", "1.0.0");

    expect(result.entitlementTemplates).toEqual(entitlementTemplates);
  });

  it("round-trips entitlementTemplates from a grant definition via the resolver", async () => {
    const insertOne = vi.fn().mockResolvedValueOnce({ insertedId: "1" });

    db.collection.mockReturnValue({ insertOne });

    const grantDefinition = {
      code: "woodland",
      metadata: {
        description: "test",
        startDate: "2021-01-01T00:00:00.000Z",
      },
      actions: [],
      phases,
      entitlementTemplates,
    };

    const grant = await saveDefinition(grantDefinition, "1.0.0");

    expect(grant.entitlementTemplates).toEqual(entitlementTemplates);
    expect(insertOne).toHaveBeenCalledWith(
      expect.objectContaining({ entitlementTemplates }),
      { session: undefined },
    );
  });

  // Grants written before entitlement templates existed have no such key, and
  // one written without any comes back as null. Both are normalised here rather
  // than in the model, which takes a collection and nothing else.
  it.each([
    ["the key is absent", {}],
    ["the key is null", { entitlementTemplates: null }],
  ])(
    "reads entitlementTemplates as an empty collection when %s",
    async (_label, storedField) => {
      const findOne = vi.fn().mockResolvedValueOnce({
        code: "legacy",
        version: "1.0.0",
        metadata: {
          description: "test",
          startDate: "2021-01-01T00:00:00.000Z",
        },
        actions: [],
        phases,
        ...storedField,
      });

      db.collection.mockReturnValue({ findOne });

      const result = await findByCode("legacy", "1.0.0");

      expect(result.entitlementTemplates).toEqual([]);
      expect(result.findEntitlementTemplate("ANYTHING")).toBeUndefined();
      expect(
        result.findEntitlementTemplatesAvailableAt({
          phase: "PHASE_PRE_AWARD",
          stage: "STAGE_PREPARE_CLAIM",
          status: "STATUS_PREPARING_CLAIM",
        }),
      ).toEqual([]);
    },
  );

  // The driver resolves ignoreUndefined to false, so the optional keys a
  // materialised template omits are stored as null - which is what findByCode
  // then feeds back into the model. Without this, the commonest template of all
  // saves cleanly and 500s on every subsequent read.
  it("rehydrates a materialised template stored with nulls for its omitted keys", async () => {
    const findOne = vi.fn().mockResolvedValueOnce({
      code: "woodland",
      version: "1.0.0",
      metadata: { description: "test", startDate: "2021-01-01T00:00:00.000Z" },
      actions: [],
      phases,
      entitlementTemplates: [
        {
          claimCode: "ENT_TRACTOR",
          name: "Tractor entitlement",
          description: null,
          materialised: true,
          fields: null,
          maxEntitlements: 1,
          availableAt: [
            {
              phase: "PHASE_PRE_AWARD",
              stage: "STAGE_PREPARE_CLAIM",
              status: "STATUS_PREPARING_CLAIM",
            },
          ],
          claim: null,
        },
      ],
    });

    db.collection.mockReturnValue({ findOne });

    const result = await findByCode("woodland", "1.0.0");
    const template = result.findEntitlementTemplate("ENT_TRACTOR");

    expect(template.description).toBeUndefined();
    expect(template.fields).toBeUndefined();
    expect(template.claim).toBeUndefined();
  });
});

describe("pages", () => {
  const phases = [
    {
      code: "PRE_AWARD",
      stages: [
        {
          code: "ASSESSMENT",
          statuses: [{ code: "APPLICATION_RECEIVED", validFrom: [] }],
        },
      ],
    },
  ];

  const pages = {
    claims: {
      details: {
        banner: {
          title: {
            text: "$.answers.applicant.business.name",
            type: "string",
          },
          summary: {
            sbi: { label: "SBI", text: "$.identifiers.sbi", type: "string" },
          },
        },
      },
    },
  };

  const definition = {
    code: "woodland",
    metadata: { description: "test", startDate: "2021-01-01T00:00:00.000Z" },
    actions: [],
    phases,
    pages,
  };

  it("round-trips pages from a grant definition via the resolver", async () => {
    const insertOne = vi.fn().mockResolvedValueOnce({ insertedId: "1" });

    db.collection.mockReturnValue({ insertOne });

    const grant = await saveDefinition(definition, "1.1.0");

    expect(grant.pages).toEqual(pages);
    expect(insertOne).toHaveBeenCalledWith(expect.objectContaining({ pages }), {
      session: undefined,
    });
  });

  it("persists and rehydrates the grant administration role", async () => {
    const admin = { role: "ROLE_WOODLAND_ADMIN" };
    const insertOne = vi.fn();
    db.collection.mockReturnValue({ insertOne });
    await saveDefinition({ ...definition, admin }, "1.1.0");
    expect(insertOne).toHaveBeenCalledWith(expect.objectContaining({ admin }), {
      session: undefined,
    });
    db.collection.mockReturnValue({
      findOne: vi
        .fn()
        .mockResolvedValue({ ...definition, admin, version: "1.1.0" }),
    });
    expect((await findByCode("woodland", "1.1.0")).admin).toEqual(admin);
  });

  it("persists and rehydrates who may change requirements", async () => {
    const requirements = {
      requiredRoles: { allOf: ["ROLE_REQS"], anyOf: [] },
    };
    const insertOne = vi.fn();
    db.collection.mockReturnValue({ insertOne });

    const saved = await saveDefinition(
      { ...definition, requirements },
      "1.1.0",
    );

    expect(saved.requirements).toEqual(requirements);
    expect(insertOne).toHaveBeenCalledWith(
      expect.objectContaining({ requirements }),
      { session: undefined },
    );
    db.collection.mockReturnValue({
      findOne: vi
        .fn()
        .mockResolvedValue({ ...definition, requirements, version: "1.1.0" }),
    });
    expect((await findByCode("woodland", "1.1.0")).requirements).toEqual(
      requirements,
    );
  });

  it("rehydrates pages from a stored document via findByCode", async () => {
    const findOne = vi
      .fn()
      .mockResolvedValueOnce({ ...definition, version: "1.0.0" });

    db.collection.mockReturnValue({ findOne });

    const result = await findByCode("woodland", "1.0.0");

    expect(result.pages).toEqual(pages);
  });

  // The driver resolves ignoreUndefined to false, so a grant saved without
  // pages reads back as null - which the model only takes as "absent" when it
  // arrives undefined.
  it("reads a stored null as no pages at all", async () => {
    const findOne = vi.fn().mockResolvedValueOnce({
      ...definition,
      version: "1.0.0",
      pages: null,
    });

    db.collection.mockReturnValue({ findOne });

    const result = await findByCode("woodland", "1.0.0");

    expect(result.pages).toBeUndefined();
  });
});

describe("amendablePositions", () => {
  it.each([
    ["absent", {}, []],
    ["null", { amendablePositions: null }, null],
  ])(
    "reads amendable positions stored as %s as the model takes them",
    async (_label, storedField, expected) => {
      const findOne = vi.fn().mockResolvedValueOnce({
        code: "legacy",
        version: "1.0.0",
        metadata: {
          description: "test",
          startDate: "2021-01-01T00:00:00.000Z",
        },
        actions: [],
        phases: [],
        ...storedField,
      });

      db.collection.mockReturnValue({ findOne });

      const result = await findByCode("legacy", "1.0.0");

      expect(result.amendablePositions).toEqual(expected);
    },
  );
});

describe("findStoredVersions", () => {
  it("answers which of the asked versions are stored, reading versions alone", async () => {
    const find = vi
      .fn()
      .mockReturnValue({ toArray: async () => [{ version: "1.0.0" }] });
    db.collection.mockReturnValue({ find });

    expect(await findStoredVersions("woodland", ["1.0.0", "2.0.0"])).toEqual([
      "1.0.0",
    ]);
    expect(find).toHaveBeenCalledWith(
      { code: "woodland", version: { $in: ["1.0.0", "2.0.0"] } },
      expect.objectContaining({ projection: { _id: 0, version: 1 } }),
    );
  });
});

const aggregating = (docs) => {
  const aggregate = vi.fn().mockReturnValue({ toArray: async () => docs });
  db.collection.mockReturnValue({ aggregate });
  return aggregate;
};

describe("findStoredGrantDocument", () => {
  it("answers the document as stored beside its size, leaving out its _id", async () => {
    const document = { code: "woodland", version: "1.0.0" };
    const aggregate = aggregating([{ storedBytes: 512, document }]);

    expect(
      await findStoredGrantDocument("woodland", "1.0.0", { maxBytes: 1024 }),
    ).toEqual({ storedBytes: 512, document });
    const [match, project] = aggregate.mock.calls[0][0];
    expect(match).toEqual({ $match: { code: "woodland", version: "1.0.0" } });
    expect(JSON.stringify(project)).toContain(
      '{"$unsetField":{"field":"_id","input":"$$ROOT"}}',
    );
  });

  it("answers a document over maxBytes by its size alone", async () => {
    aggregating([{ storedBytes: 2048 }]);

    expect(
      await findStoredGrantDocument("woodland", "1.0.0", { maxBytes: 1024 }),
    ).toEqual({ storedBytes: 2048, document: null });
  });

  it("answers null when the version is not stored", async () => {
    aggregating([]);

    expect(
      await findStoredGrantDocument("woodland", "1.0.0", { maxBytes: 1024 }),
    ).toBeNull();
  });
});

describe("findStoredGrantSummary", () => {
  it("answers the description, start date and admin role beside the stored size", async () => {
    aggregating([
      {
        storedBytes: 512,
        description: "Woodland creation",
        startDate: "2025-04-01",
        adminRole: "WOODLAND_ADMIN",
      },
    ]);

    expect(await findStoredGrantSummary("woodland", "1.0.0")).toEqual({
      description: "Woodland creation",
      startDate: "2025-04-01",
      adminRole: "WOODLAND_ADMIN",
      storedBytes: 512,
    });
  });

  it("reads the description and start date as stored, and a missing admin role as null", async () => {
    const aggregate = aggregating([]);

    await findStoredGrantSummary("woodland", "1.0.0");

    expect(aggregate.mock.calls[0][0][1].$project).toMatchObject({
      description: "$metadata.description",
      startDate: "$metadata.startDate",
      adminRole: { $ifNull: ["$admin.role", null] },
    });
  });

  it("answers null when the version is not stored", async () => {
    aggregating([]);

    expect(await findStoredGrantSummary("woodland", "1.0.0")).toBeNull();
  });
});

describe("findQuestionSchemas", () => {
  it("reads the question schemas of each grant's 20 newest versions, projected and bounded", async () => {
    const toArray = vi
      .fn()
      .mockResolvedValueOnce([
        { phases: [{ questions: { a: 1 } }, { questions: null }] },
        {},
      ])
      .mockResolvedValueOnce([{ phases: [{ questions: { b: 2 } }] }]);
    const find = vi.fn().mockReturnValue({ toArray });
    const distinct = vi.fn().mockResolvedValue(["one", "two"]);

    db.collection.mockReturnValue({ distinct, find });

    expect(await findQuestionSchemas()).toEqual([{ a: 1 }, { b: 2 }]);
    expect(distinct).toHaveBeenCalledWith(
      "code",
      {},
      {
        maxTimeMS: 5000,
        readPreference: "secondaryPreferred",
      },
    );
    expect(find).toHaveBeenCalledWith(
      { code: "one" },
      {
        projection: { _id: 0, "phases.questions": 1 },
        sort: { _id: -1 },
        limit: 20,
        maxTimeMS: 5000,
        readPreference: "secondaryPreferred",
      },
    );
  });
});
