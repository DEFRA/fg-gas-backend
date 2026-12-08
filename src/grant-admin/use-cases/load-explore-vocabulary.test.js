import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerGasExploreSources } from "../../../test/helpers/explore-sources.js";
import { logger } from "../../common/logger.js";
import { findGrantQuestionSchemas } from "../../grants/services/config-version.service.js";
import { engine } from "../explore/engine.js";
import {
  cwExploreFailure,
  findCwExploreSources,
} from "../repositories/cw-explore.repository.js";
import { exploreVocabularyUseCase } from "./explore-vocabulary.use-case.js";
import {
  FAILED_MS,
  VOCABULARY_MS,
  forgetExploreVocabulary,
  keptVocabulary,
  loadExploreVocabulary,
} from "./load-explore-vocabulary.js";

vi.mock("../../common/logger.js");
vi.mock("../../grants/services/config-version.service.js");
vi.mock("../repositories/cw-explore.repository.js", async (importOriginal) => ({
  ...(await importOriginal()),
  findCwExploreSources: vi.fn(),
}));

const CW = {
  engine,
  sources: [
    {
      name: "cases",
      label: "Cases",
      service: "CW",
      size: "big",
      noun: { one: "case", many: "cases" },
      star: ["caseRef"],
      time: "createdAt",
      answersAt: "payload.answers",
      paths: [
        {
          path: "caseRef",
          type: "text",
          index: "ref",
          closed: false,
          within: null,
        },
      ],
    },
  ],
};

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

beforeEach(() => {
  registerGasExploreSources();
  forgetExploreVocabulary();
  findGrantQuestionSchemas.mockResolvedValue([SCHEMA]);
});

describe("loadExploreVocabulary", () => {
  it("suggests every answer path the stored schemas name, typed, under each source's answers", async () => {
    findCwExploreSources.mockResolvedValue(CW);

    const vocabulary = await loadExploreVocabulary();
    const applications = vocabulary.sources.get("gas.applications");

    expect(applications.paths.get("phases.answers.referenceNumber")).toEqual({
      path: "phases.answers.referenceNumber",
      type: "text",
      index: null,
      closed: false,
      within: null,
    });
    expect(applications.paths.get("phases.answers.parcels.area").type).toBe(
      "number",
    );
    expect(applications.paths.get("phases.answers.parcels.agreed").type).toBe(
      "boolean",
    );
    expect(applications.paths.get("phases.answers.parcels.planted").type).toBe(
      "date",
    );
    expect(applications.paths.get("phases.answers.bank.sortCode").type).toBe(
      "text",
    );
  });

  it("reads a sources answer with _id typed objectId and indexed by id", async () => {
    findCwExploreSources.mockResolvedValueOnce({
      engine,
      sources: [
        {
          ...CW.sources[0],
          paths: [
            ...CW.sources[0].paths,
            {
              path: "_id",
              type: "objectId",
              index: "id",
              closed: false,
              within: null,
            },
          ],
        },
      ],
    });

    const vocabulary = await loadExploreVocabulary();

    expect(vocabulary.sources.get("cw.cases").paths.get("_id")).toMatchObject({
      type: "objectId",
      index: "id",
    });
  });

  it("keeps a good answer, and reads the definitions once in five minutes", async () => {
    findCwExploreSources.mockResolvedValue(CW);

    await loadExploreVocabulary();
    await loadExploreVocabulary();

    expect(findCwExploreSources).toHaveBeenCalledTimes(1);
    expect(findGrantQuestionSchemas).toHaveBeenCalledTimes(1);
  });

  it("never keeps a failure", async () => {
    findCwExploreSources.mockRejectedValueOnce(cwExploreFailure("TIMED_OUT"));
    findCwExploreSources.mockResolvedValueOnce(CW);

    const failed = await loadExploreVocabulary();

    expect(failed.failures.get("CW").output.payload.reason).toBe("TIMED_OUT");
    expect((await loadExploreVocabulary()).sources.has("cw.cases")).toBe(true);
  });

  it("builds the vocabulary without answer suggestions when the definitions can't be read, and keeps no failure", async () => {
    findCwExploreSources.mockResolvedValue(CW);
    findGrantQuestionSchemas.mockRejectedValueOnce(new Error("no primary"));

    const failed = await loadExploreVocabulary();

    expect(failed.sources.get("gas.applications").paths.size).toBeGreaterThan(
      0,
    );
    expect(
      [...failed.sources.get("gas.applications").paths.keys()].some((path) =>
        path.startsWith("phases.answers."),
      ),
    ).toBe(false);
    expect(
      (await loadExploreVocabulary()).sources
        .get("gas.applications")
        .paths.has("phases.answers.referenceNumber"),
    ).toBe(true);
  });

  it("keeps the sources Caseworking last named, refused with why, when it fails after answering", async () => {
    vi.useFakeTimers();
    findCwExploreSources.mockResolvedValueOnce(CW);
    await loadExploreVocabulary();
    vi.advanceTimersByTime(60_000);
    findCwExploreSources.mockRejectedValueOnce(cwExploreFailure("ERRORED"));

    const failed = await loadExploreVocabulary();
    vi.useRealTimers();

    expect(failed.sources.has("cw.cases")).toBe(false);
    expect(failed.unavailable.get("cw.cases").output.payload.reason).toBe(
      "ERRORED",
    );
    expect(failed.failures.get("CW").output.payload.reason).toBe("ERRORED");
  });

  it("leaves Caseworking's sources out when it has never answered", async () => {
    findCwExploreSources.mockRejectedValueOnce(cwExploreFailure("ERRORED"));

    const failed = await loadExploreVocabulary();

    expect(failed.sources.has("cw.cases")).toBe(false);
    expect(failed.unavailable.size).toBe(0);
    expect(failed.failures.get("CW").output.payload.reason).toBe("ERRORED");
  });

  it.each([
    ["a different engine", "0".repeat(64)],
    ["no engine", undefined],
  ])(
    "refuses Caseworking's sources, logging why, when it answers %s",
    async (_, answered) => {
      findCwExploreSources.mockResolvedValue({ ...CW, engine: answered });

      const vocabulary = await loadExploreVocabulary();

      expect(vocabulary.sources.has("cw.cases")).toBe(false);
      expect(
        vocabulary.unavailable.get("cw.cases").output.payload,
      ).toMatchObject({ hop: "CW-BE", reason: "ENGINE_MISMATCH" });
      expect(logger.error).toHaveBeenCalledWith(
        `Explore sources of Caseworking refused: engine ${answered ?? "missing"}, not ${engine}`,
      );

      await loadExploreVocabulary();

      expect(findCwExploreSources).toHaveBeenCalledTimes(2);
    },
  );

  it("asks Caseworking nothing for a query that reads none of its sources", async () => {
    const vocabulary = await loadExploreVocabulary({ upstreams: [] });

    expect(findCwExploreSources).not.toHaveBeenCalled();
    expect(vocabulary.sources.has("gas.applications")).toBe(true);
  });

  it("shares a read already in flight", async () => {
    findCwExploreSources.mockResolvedValue(CW);

    await Promise.all([loadExploreVocabulary(), loadExploreVocabulary()]);

    expect(findCwExploreSources).toHaveBeenCalledTimes(1);
    expect(findGrantQuestionSchemas).toHaveBeenCalledTimes(1);
  });

  describe("with the time a request has left", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("answers without suggestions, and Caseworking as out of time, when the reads outlast it", async () => {
      findCwExploreSources.mockReturnValue(new Promise(() => {}));
      findGrantQuestionSchemas.mockReturnValue(new Promise(() => {}));

      const loading = loadExploreVocabulary({ timeLeftMs: 1_000 });
      await vi.advanceTimersByTimeAsync(1_000);
      const vocabulary = await loading;

      expect(vocabulary.failures.get("CW").output.payload.reason).toBe(
        "TIMED_OUT",
      );
      expect(
        vocabulary.sources
          .get("gas.applications")
          .paths.has("phases.answers.referenceNumber"),
      ).toBe(false);
    });
  });
});

describe("exploreVocabularyUseCase", () => {
  it("answers the editor's vocabulary, cases with the grants' answer paths", async () => {
    findCwExploreSources.mockResolvedValue(CW);

    const vocabulary = await exploreVocabularyUseCase();

    expect(vocabulary.sources.map(({ name }) => name)).toEqual([
      "gas.applications",
      "gas.grants",
      "gas.events",
      "gas.agreements",
      "gas.payments",
      "cw.cases",
    ]);
    expect(vocabulary.sources[5]).toEqual({
      name: "cw.cases",
      label: "Cases",
      time: "createdAt",
      paths: [
        { path: "caseRef", type: "text", indexed: true },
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
      ],
    });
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
    findCwExploreSources.mockResolvedValue(CW);

    expect(await exploreVocabularyUseCase()).toBe(
      await exploreVocabularyUseCase(),
    );
  });

  it("keeps a vocabulary missing Caseworking only a short while", async () => {
    vi.useFakeTimers();
    findCwExploreSources.mockRejectedValue(cwExploreFailure("TIMED_OUT"));
    const ask = () => exploreVocabularyUseCase();

    const first = await ask();
    vi.advanceTimersByTime(FAILED_MS);
    findCwExploreSources.mockResolvedValue(CW);
    await ask();
    await vi.waitFor(async () =>
      expect((await ask()).sources.map(({ name }) => name)).toContain(
        "cw.cases",
      ),
    );

    expect(first.sources.map(({ name }) => name)).not.toContain("cw.cases");
    vi.useRealTimers();
  });
});
