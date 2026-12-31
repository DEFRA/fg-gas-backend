import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerGasExploreSources } from "../../../test/helpers/explore-sources.js";
import { readStoredValues } from "../../common/buckets/engine.js";
import { clearBuckets, registerBucket } from "../../common/buckets/registry.js";
import { readCollection } from "../../common/explore/read-only.js";
import { logger } from "../../common/logger.js";
import { applicationsBucket } from "../../grants/buckets/applications.bucket.js";
import { findGrantQuestionSchemas } from "../../grants/services/config-version.service.js";
import { withRequestContext } from "../../common/get-request-context.js";
import { remoteStore } from "../explore/remote-store.js";
import { EXPLORE_SERVICE_ACTOR } from "../explore/service-actor.js";
import { cwReadHeaders } from "../repositories/cw-explore.repository.js";
import { exploreVocabularyUseCase } from "./explore-vocabulary.use-case.js";
import {
  FAILED_MS,
  VOCABULARY_MS,
  forgetExploreVocabulary,
  keptVocabulary,
  loadExploreValues,
  loadExploreVocabulary,
} from "./load-explore-vocabulary.js";

vi.mock("../../common/logger.js");

const OPERATOR_ID = "6f1c2b9e-3d4a-4e5f-8a7b-9c0d1e2f3a4b";
const ANSWERS_MS = 5 * 60 * 1000;
vi.mock("../../common/buckets/engine.js", async (importOriginal) => ({
  ...(await importOriginal()),
  readStoredValues: vi.fn(),
}));
vi.mock("../../common/explore/read-only.js", async (importOriginal) => ({
  ...(await importOriginal()),
  readCollection: vi.fn(),
}));
vi.mock("../../grants/services/config-version.service.js");
vi.mock("../explore/remote-store.js", async (importOriginal) => ({
  ...(await importOriginal()),
  remoteStore: vi.fn(),
}));

const SCHEMA = {
  type: "object",
  properties: {
    referenceNumber: { type: "string" },
    sbi: { type: "string" },
    parcels: {
      type: "array",
      items: {
        type: "object",
        properties: {
          area: { type: "number" },
          agreed: { type: "boolean" },
          planted: { type: "string", format: "date" },
        },
      },
    },
    bank: { type: "object", properties: { sortCode: { type: "string" } } },
  },
};

// Caseworking's distinct values of each stored fact, by collection, as its
// query endpoint answers GAS's $group reads.
const GROUPS = {
  cases: [
    { _id: "pigs-might-fly" },
    { _id: null },
    { _id: "frps-private-beta" },
  ],
  config_versions: [{ _id: "frps-private-beta" }],
};

const aggregate = vi.fn();

const store = {
  collection: (name) => ({
    aggregate: (pipeline, options) => ({
      toArray: () => aggregate(name, pipeline, options),
    }),
  }),
};

beforeEach(() => {
  registerGasExploreSources();
  forgetExploreVocabulary();
  findGrantQuestionSchemas.mockResolvedValue([SCHEMA]);
  remoteStore.mockReturnValue(store);
  aggregate.mockImplementation(async (name) => GROUPS[name]);
});

describe("loadExploreVocabulary", () => {
  it("suggests every answer path the stored schemas name, typed, under each source's answers", async () => {
    const vocabulary = await loadExploreVocabulary();
    const applications = vocabulary.sources.get("gas.applications");

    expect(
      applications.paths.get("phases.versions.0.answers.referenceNumber"),
    ).toEqual({
      path: "phases.versions.0.answers.referenceNumber",
      type: "text",
      index: null,
      closed: false,
      within: null,
    });
    expect(
      applications.paths.get("phases.versions.0.answers.parcels.area").type,
    ).toBe("number");
    expect(
      applications.paths.get("phases.versions.0.answers.parcels.agreed").type,
    ).toBe("boolean");
    expect(
      applications.paths.get("phases.versions.0.answers.parcels.planted").type,
    ).toBe("date");
    expect(
      applications.paths.get("phases.versions.0.answers.bank.sortCode").type,
    ).toBe("text");
  });

  it("lists Caseworking's sources as GAS defines them, asking Caseworking nothing", async () => {
    const vocabulary = await loadExploreVocabulary();
    const cases = vocabulary.sources.get("cw.cases");

    expect(vocabulary.names).toEqual([
      "gas.applications",
      "gas.grants",
      "gas.events",
      "gas.agreements",
      "gas.payments",
      "cw.cases",
      "cw.workflows",
      "cw.events",
    ]);
    expect(cases).toMatchObject({ local: "cases", service: "CW" });
    expect(cases.paths.get("_id")).toMatchObject({
      type: "objectId",
      index: "id",
    });
    expect(cases.paths.get("workflowCode")).toMatchObject({
      index: "fact",
      closed: false,
    });
    expect(
      vocabulary.sources.get("cw.events").paths.get("service"),
    ).toMatchObject({ index: "box", closed: true });
    expect(remoteStore).not.toHaveBeenCalled();
  });

  it("reads the definitions once in five minutes", async () => {
    await loadExploreVocabulary();
    await loadExploreVocabulary();

    expect(findGrantQuestionSchemas).toHaveBeenCalledTimes(1);
  });

  it("builds the vocabulary without answer suggestions when the definitions can't be read, and keeps no failure", async () => {
    findGrantQuestionSchemas.mockRejectedValueOnce(new Error("no primary"));

    const failed = await loadExploreVocabulary();

    expect(failed.sources.get("gas.applications").paths.size).toBeGreaterThan(
      0,
    );
    expect(
      [...failed.sources.get("gas.applications").paths.keys()].some((path) =>
        path.startsWith("phases.versions.0.answers."),
      ),
    ).toBe(false);
    expect(
      (await loadExploreVocabulary()).sources
        .get("gas.applications")
        .paths.has("phases.versions.0.answers.referenceNumber"),
    ).toBe(true);
  });

  it("shares a read already in flight", async () => {
    await Promise.all([loadExploreVocabulary(), loadExploreVocabulary()]);

    expect(findGrantQuestionSchemas).toHaveBeenCalledTimes(1);
  });

  describe("with the time a request has left", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("answers without suggestions when the reads outlast it", async () => {
      findGrantQuestionSchemas.mockReturnValue(new Promise(() => {}));

      const loading = loadExploreVocabulary({ timeLeftMs: 1_000 });
      await vi.advanceTimersByTimeAsync(1_000);
      const vocabulary = await loading;

      expect(vocabulary.sources.has("cw.cases")).toBe(true);
      expect(
        vocabulary.sources
          .get("gas.applications")
          .paths.has("phases.versions.0.answers.referenceNumber"),
      ).toBe(false);
    });
  });
});

describe("loadExploreValues", () => {
  it("reads each stored fact of Caseworking's through its query endpoint, under GAS's service actor", async () => {
    const { bySource, failed } = await loadExploreValues();

    expect(failed).toBe(false);
    expect(bySource.get("cw.cases").get("workflowCode")).toEqual([
      { value: "frps-private-beta", label: "frps-private-beta" },
      { value: "pigs-might-fly", label: "pigs-might-fly" },
    ]);
    expect(bySource.get("cw.workflows").get("grantCode")).toEqual([
      { value: "frps-private-beta", label: "frps-private-beta" },
    ]);
    expect(bySource.get("cw.workflows").get("status")).toEqual([
      { value: "active", label: "Active" },
      { value: "draft", label: "Draft" },
    ]);
    expect(remoteStore).toHaveBeenCalledTimes(1);
    expect(remoteStore.mock.calls[0][0]).toMatchObject({
      owner: { id: "cw" },
      headers: {
        "x-actor": "fg-gas-backend",
        "x-actor-id": "00000000-0000-4000-8000-000000000001",
      },
      queryId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  it("reads each stored fact of GAS's own sources from its index", async () => {
    clearBuckets();
    registerBucket(applicationsBucket());
    readCollection.mockReturnValue({});
    readStoredValues.mockResolvedValue(["example-grant", "pigs-might-fly"]);

    const { bySource } = await loadExploreValues();

    expect(bySource.get("gas.applications").get("code")).toEqual([
      { value: "example-grant", label: "example-grant" },
      { value: "pigs-might-fly", label: "pigs-might-fly" },
    ]);
    expect(readStoredValues).toHaveBeenCalledWith(
      expect.objectContaining({ id: "gas.applications" }),
      "code",
      expect.any(Number),
      expect.anything(),
    );
    clearBuckets();
  });

  it("asks for the distinct values alone, through the line the fact leads, or whole on a small source", async () => {
    await loadExploreValues();

    expect(aggregate.mock.calls).toEqual([
      [
        "cases",
        [{ $group: { _id: "$workflowCode" } }],
        expect.objectContaining({
          hint: { workflowCode: 1, createdAt: -1, _id: -1 },
          limit: 101,
        }),
      ],
      [
        "config_versions",
        [{ $group: { _id: "$grantCode" } }],
        expect.not.objectContaining({ hint: expect.anything() }),
      ],
    ]);
    expect(aggregate.mock.calls[1][2].limit).toBe(101);
  });

  it("suggests none for a fact with more than a hundred values", async () => {
    aggregate.mockImplementation(async (name) =>
      name === "cases"
        ? Array.from({ length: 101 }, (_, n) => ({ _id: `w${n}` }))
        : GROUPS[name],
    );

    const { bySource, failed } = await loadExploreValues();

    expect(failed).toBe(false);
    expect(bySource.get("cw.cases").has("workflowCode")).toBe(false);
  });

  it("loses only the suggestions of a source whose read failed, logging which, and keeps none of it", async () => {
    aggregate.mockImplementation(async (name) => {
      if (name === "cases") {
        throw new Error("Sentinel Farm");
      }

      return GROUPS[name];
    });

    const failed = await loadExploreValues();

    expect(failed.failed).toBe(true);
    expect(failed.bySource.has("cw.cases")).toBe(false);
    expect(failed.bySource.get("cw.workflows").has("grantCode")).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(
      "Explore known values of cw.cases not read from Caseworking",
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("Sentinel");

    aggregate.mockImplementation(async (name) => GROUPS[name]);

    expect((await loadExploreValues()).failed).toBe(false);
  });

  it("keeps what it read for five minutes", async () => {
    await loadExploreValues();
    await loadExploreValues();

    expect(aggregate).toHaveBeenCalledTimes(2);
  });

  it("reads under GAS's service actor whoever's request sets it off, no operator's headers in it", async () => {
    await withRequestContext({ user: OPERATOR_ID }, () => loadExploreValues());

    const [{ headers }] = remoteStore.mock.calls[0];

    expect(headers).toEqual(cwReadHeaders(EXPLORE_SERVICE_ACTOR));
    expect(JSON.stringify(headers)).not.toContain(OPERATOR_ID);
  });

  it("reads again under a fresh query id once what it kept is stale", async () => {
    vi.useFakeTimers();
    await loadExploreValues();
    vi.advanceTimersByTime(ANSWERS_MS);
    await loadExploreValues();

    const [first, second] = remoteStore.mock.calls.map(
      ([args]) => args.queryId,
    );

    expect(remoteStore).toHaveBeenCalledTimes(2);
    expect(second).not.toBe(first);
    vi.useRealTimers();
  });
});

describe("exploreVocabularyUseCase", () => {
  it("answers the editor's vocabulary, cases with the grants' answer paths", async () => {
    const vocabulary = await exploreVocabularyUseCase();

    expect(vocabulary.sources.map(({ name }) => name)).toEqual([
      "gas.applications",
      "gas.grants",
      "gas.events",
      "gas.agreements",
      "gas.payments",
      "cw.cases",
      "cw.workflows",
      "cw.events",
    ]);

    const cases = vocabulary.sources[5];

    expect(cases).toMatchObject({
      name: "cw.cases",
      label: "Cases, in Caseworking",
      time: "createdAt",
    });
    expect(cases.paths.slice(0, 3)).toEqual([
      { path: "_id", type: "objectId", indexed: true },
      { path: "caseRef", type: "text", indexed: true },
      {
        path: "workflowCode",
        type: "text",
        indexed: true,
        values: [
          { value: "frps-private-beta", label: "frps-private-beta" },
          { value: "pigs-might-fly", label: "pigs-might-fly" },
        ],
      },
    ]);
    expect(
      cases.paths.filter(({ path }) => path.startsWith("payload.answers.")),
    ).toEqual([
      {
        path: "payload.answers.referenceNumber",
        type: "text",
        indexed: false,
      },
      { path: "payload.answers.sbi", type: "text", indexed: false },
      {
        path: "payload.answers.parcels.area",
        type: "number",
        indexed: false,
      },
      {
        path: "payload.answers.parcels.agreed",
        type: "boolean",
        indexed: false,
      },
      {
        path: "payload.answers.parcels.planted",
        type: "date",
        indexed: false,
      },
      {
        path: "payload.answers.bank.sortCode",
        type: "text",
        indexed: false,
      },
    ]);
  });
});

describe("keptVocabulary", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const built = (name) => ({ vocabulary: { name }, failed: false });

  it("builds once for requests that arrive while it is built", async () => {
    const build = vi.fn(async () => built("first"));

    const answers = await Promise.all([
      keptVocabulary(build),
      keptVocabulary(build),
    ]);

    expect(answers).toEqual([{ name: "first" }, { name: "first" }]);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("answers a kept one for a minute, then at once while it is built again behind it", async () => {
    vi.useFakeTimers();
    const build = vi
      .fn()
      .mockResolvedValueOnce(built("first"))
      .mockResolvedValueOnce(built("second"));

    await keptVocabulary(build);
    vi.advanceTimersByTime(VOCABULARY_MS - 1);

    expect(await keptVocabulary(build)).toEqual({ name: "first" });
    expect(build).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);

    expect(await keptVocabulary(build)).toEqual({ name: "first" });
    expect(build).toHaveBeenCalledTimes(2);
    await vi.waitFor(async () =>
      expect(await keptVocabulary(build)).toEqual({
        name: "second",
      }),
    );
  });

  it("keeps nothing from a build that fails, and builds again on the next request", async () => {
    const build = vi
      .fn()
      .mockRejectedValueOnce(new Error("unread"))
      .mockResolvedValueOnce(built("first"));

    await expect(keptVocabulary(build)).rejects.toThrow("unread");
    expect(await keptVocabulary(build)).toEqual({ name: "first" });
  });
});

describe("exploreVocabularyUseCase kept", () => {
  it("answers the same vocabulary to every caller while it is kept", async () => {
    expect(await exploreVocabularyUseCase()).toBe(
      await exploreVocabularyUseCase(),
    );
  });

  it("keeps a vocabulary missing Caseworking's values only a short while", async () => {
    vi.useFakeTimers();
    aggregate.mockRejectedValue(new Error("unreachable"));
    const ask = () => exploreVocabularyUseCase();
    const workflowCode = (vocabulary) =>
      vocabulary.sources
        .find(({ name }) => name === "cw.cases")
        .paths.find(({ path }) => path === "workflowCode");

    const first = await ask();
    vi.advanceTimersByTime(FAILED_MS);
    aggregate.mockImplementation(async (name) => GROUPS[name]);
    await ask();
    await vi.waitFor(async () =>
      expect(workflowCode(await ask())).toHaveProperty("values"),
    );

    expect(workflowCode(first)).not.toHaveProperty("values");
    expect(first.sources.map(({ name }) => name)).toContain("cw.cases");
    vi.useRealTimers();
  });
});
