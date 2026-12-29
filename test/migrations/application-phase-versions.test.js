import { MongoClient, ObjectId } from "mongodb";
import { env } from "node:process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { up as convertToPhaseVersions } from "../../migrations/20261229120000-application-phase-versions.js";

let client;
let applications;

beforeAll(async () => {
  client = await MongoClient.connect(env.MONGO_URI);
  applications = client.db().collection("applications");
});

afterAll(async () => {
  await client?.close();
});

const submittedAt = new Date("2026-01-02T09:00:00.000Z");

const legacyApplication = (clientRef, overrides = {}) => ({
  _id: new ObjectId(),
  clientRef,
  code: "example-grant",
  currentPhase: "PRE_AWARD",
  currentStage: "ASSESSMENT",
  currentStatus: "RECEIVED",
  originalConfigVersion: "1.2.0",
  currentConfigVersion: "1.3.0",
  createdAt: "2026-01-02T09:00:01.000Z",
  submittedAt,
  identifiers: { sbi: "900000001" },
  metadata: { defraId: "defra-1" },
  phases: [{ code: "PRE_AWARD", answers: { cost: 10000 } }],
  agreements: {},
  ...overrides,
});

const v1 = (answers, overrides = {}) => ({
  version: 1,
  source: "CUSTOMER",
  submittedAt,
  configVersion: "1.2.0",
  answers,
  ...overrides,
});

const find = (clientRef) => applications.findOne({ clientRef });

const migrate = () => convertToPhaseVersions(client.db());

describe("converting applications to phase versions", () => {
  it("turns each phase's answers into its v1 and leaves the rest as stored", async () => {
    const stored = legacyApplication("app-1");
    await applications.insertOne(stored);

    await migrate();

    expect(await find("app-1")).toStrictEqual({
      ...stored,
      phases: [{ code: "PRE_AWARD", versions: [v1({ cost: 10000 })] }],
    });
  });

  it("converts every phase of an application", async () => {
    await applications.insertOne(
      legacyApplication("app-2", {
        phases: [
          { code: "PRE_AWARD", answers: { cost: 10000 } },
          { code: "CLAIM", answers: { claimed: 500 } },
        ],
      }),
    );

    await migrate();

    expect((await find("app-2")).phases).toStrictEqual([
      { code: "PRE_AWARD", versions: [v1({ cost: 10000 })] },
      { code: "CLAIM", versions: [v1({ claimed: 500 })] },
    ]);
  });

  it("keeps an old top-level configVersion and other unknown keys", async () => {
    await applications.insertOne(
      legacyApplication("app-3", {
        originalConfigVersion: undefined,
        configVersion: "0.9.0",
        legacyFlag: true,
      }),
    );

    await migrate();

    const application = await find("app-3");
    expect(application.configVersion).toBe("0.9.0");
    expect(application.legacyFlag).toBe(true);
    expect(application.phases[0].versions[0].configVersion).toBe("0.9.0");
  });

  it("falls back to createdAt when the application has no submittedAt", async () => {
    await applications.insertOne(
      legacyApplication("app-4", { submittedAt: undefined }),
    );

    await migrate();

    expect((await find("app-4")).phases[0].versions[0].submittedAt).toBe(
      "2026-01-02T09:00:01.000Z",
    );
  });

  it("skips applications already converted, so it can run again", async () => {
    await applications.insertOne(legacyApplication("app-5"));

    await migrate();
    const once = await find("app-5");
    await migrate();

    expect(await find("app-5")).toStrictEqual(once);
  });

  it("converts the legacy applications alongside converted ones", async () => {
    const converted = legacyApplication("app-6", {
      phases: [{ code: "PRE_AWARD", versions: [v1({ cost: 1 })] }],
    });
    await applications.insertMany([converted, legacyApplication("app-7")]);

    await migrate();

    expect(await find("app-6")).toStrictEqual(converted);
    expect((await find("app-7")).phases[0].versions).toHaveLength(1);
  });

  it.each([
    ["a phase with no answers", { phases: [{ code: "PRE_AWARD" }] }],
    ["a phase with no code", { phases: [{ answers: { cost: 1 } }] }],
    [
      "phases mixing answers and versions",
      {
        phases: [
          { code: "PRE_AWARD", versions: [v1({ cost: 1 })] },
          { code: "CLAIM", answers: { claimed: 1 } },
        ],
      },
    ],
    [
      "no submittedAt or createdAt",
      { submittedAt: undefined, createdAt: undefined },
    ],
    ["no config version", { originalConfigVersion: undefined }],
    ["phases that are not an array", { phases: null }],
  ])(
    "stops before writing anything when an application has %s",
    async (_, overrides) => {
      const good = legacyApplication("app-good");
      await applications.insertMany([
        good,
        legacyApplication("app-bad", overrides),
      ]);

      await expect(migrate()).rejects.toThrow(
        /1 applications cannot be converted to phase versions, so none were: example-grant\/app-bad: /,
      );
      expect(await find("app-good")).toStrictEqual(good);
    },
  );
});
