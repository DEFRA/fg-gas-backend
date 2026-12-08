import { describe, expect, it } from "vitest";
import {
  buildVocabulary,
  publicVocabulary,
  upstreamsReadBy,
} from "./vocabulary.js";

const own = [
  {
    namespace: "gas",
    name: "applications",
    label: "Applications",
    service: "GAS",
    size: "big",
    noun: { one: "application", many: "applications" },
    time: "createdAt",
    star: ["clientRef"],
    roots: ["clientRef", "phases"],
    answersAt: "phases.answers",
    paths: [
      { path: "clientRef", type: "text", index: { ref: "ref" } },
      { path: "phases.answers.referenceNumber", type: "text" },
    ],
  },
];

const answers = [
  { path: "applicant.business.name", type: "text" },
  { path: "referenceNumber", type: "number" },
  { path: "landParcels.areaHa", type: "number" },
  { path: "agentDeclaration" },
];

const knownPath = (path, extra = {}) => ({
  path,
  index: null,
  closed: false,
  within: null,
  ...extra,
});

const CW = { id: "cw", service: "CW" };

const cwSources = [
  {
    name: "cases",
    label: "Cases",
    service: "CW",
    size: "big",
    noun: { one: "case", many: "cases" },
    time: "createdAt",
    star: ["caseRef"],
    roots: ["caseRef", "payload"],
    answersAt: "payload.answers",
    paths: [
      knownPath("caseRef", { type: "text", index: "ref" }),
      knownPath("currentStatus", {
        values: [{ value: "RECEIVED", label: "Received" }],
      }),
    ],
  },
  { name: "applications", service: "GAS", paths: [] },
];

const answered = [{ upstream: CW, sources: cwSources }];

const pathsOf = (vocabulary, source) => [
  ...vocabulary.sources.get(source).paths.keys(),
];

describe("buildVocabulary", () => {
  it("holds GAS's sources and Caseworking's by qualified name, each with its answer paths after its own", () => {
    const vocabulary = buildVocabulary({ own, answers, upstreams: answered });

    expect([...vocabulary.sources.keys()]).toEqual([
      "gas.applications",
      "cw.cases",
      "cw.applications",
    ]);
    expect(pathsOf(vocabulary, "gas.applications")).toEqual([
      "clientRef",
      "phases.answers.referenceNumber",
      "phases.answers.applicant.business.name",
      "phases.answers.landParcels.areaHa",
      "phases.answers.agentDeclaration",
    ]);
    expect(
      vocabulary.sources
        .get("gas.applications")
        .paths.get("phases.answers.referenceNumber"),
    ).toMatchObject({ type: "text" });
    expect(
      vocabulary.sources
        .get("gas.applications")
        .paths.get("phases.answers.landParcels.areaHa"),
    ).toMatchObject({ type: "number", index: null });
    expect(vocabulary.unavailable.size).toBe(0);
    expect(vocabulary.failures.size).toBe(0);
  });

  it("names each source as its service knows it, and owns an upstream's by the upstream, whatever its answer says", () => {
    const vocabulary = buildVocabulary({ own, answers, upstreams: answered });

    expect(vocabulary.sources.get("gas.applications")).toMatchObject({
      local: "applications",
      service: "GAS",
    });
    expect(vocabulary.sources.get("cw.applications")).toMatchObject({
      local: "applications",
      service: "CW",
    });
  });

  it("gives cases the grants' answer paths, as it gives applications", () => {
    const vocabulary = buildVocabulary({ own, answers, upstreams: answered });

    expect(pathsOf(vocabulary, "cw.cases")).toEqual([
      "caseRef",
      "currentStatus",
      "payload.answers.applicant.business.name",
      "payload.answers.referenceNumber",
      "payload.answers.landParcels.areaHa",
      "payload.answers.agentDeclaration",
    ]);
  });

  it("names the sources Caseworking last answered unavailable, with why, when it didn't answer", () => {
    const failure = new Error("Caseworking didn't answer");
    const vocabulary = buildVocabulary({
      own,
      answers,
      upstreams: [
        {
          upstream: CW,
          failure,
          known: [{ name: "cases" }, { name: "workflows" }],
        },
      ],
    });

    expect([...vocabulary.sources.keys()]).toEqual(["gas.applications"]);
    expect([...vocabulary.unavailable]).toEqual([
      ["cw.cases", failure],
      ["cw.workflows", failure],
    ]);
    expect(vocabulary.failures.get("CW")).toBe(failure);
    expect(vocabulary.names).toEqual([
      "gas.applications",
      "cw.cases",
      "cw.workflows",
    ]);
  });

  it("leaves out the sources of an upstream that never answered", () => {
    const failure = new Error("Caseworking didn't answer");
    const vocabulary = buildVocabulary({
      own,
      answers,
      upstreams: [{ upstream: CW, failure, known: [] }],
    });

    expect([...vocabulary.sources.keys()]).toEqual(["gas.applications"]);
    expect(vocabulary.unavailable.size).toBe(0);
    expect(vocabulary.failures.get("CW")).toBe(failure);
  });
});

describe("publicVocabulary", () => {
  it("lists every source", () => {
    const built = buildVocabulary({ own, answers, upstreams: answered });

    expect(
      publicVocabulary(built, new Map()).sources.map(({ name }) => name),
    ).toEqual(["gas.applications", "cw.cases", "cw.applications"]);
  });

  it("tells the editor each path, its type and whether it is indexed", () => {
    const vocabulary = publicVocabulary(
      buildVocabulary({ own, answers, upstreams: answered }),
      new Map(),
    );

    expect(vocabulary.sources[0]).toEqual({
      name: "gas.applications",
      label: "Applications",
      time: "createdAt",
      paths: [
        { path: "clientRef", type: "text", indexed: true },
        {
          path: "phases.answers.referenceNumber",
          type: "text",
          indexed: false,
        },
        {
          path: "phases.answers.applicant.business.name",
          type: "text",
          indexed: false,
        },
        {
          path: "phases.answers.landParcels.areaHa",
          type: "number",
          indexed: false,
        },
        { path: "phases.answers.agentDeclaration", indexed: false },
      ],
    });
  });

  it("gives closed paths their known values, GAS's as loaded and Caseworking's as described", () => {
    const vocabulary = publicVocabulary(
      buildVocabulary({ own, answers, upstreams: answered }),
      new Map([
        [
          "gas.applications",
          new Map([["clientRef", [{ value: "a", label: "A" }]]]),
        ],
      ]),
    );

    expect(vocabulary.sources[0].paths[0].values).toEqual([
      { value: "a", label: "A" },
    ]);
    expect(vocabulary.sources[0].paths[1]).not.toHaveProperty("values");
    expect(vocabulary.sources[1].paths[1].values).toEqual([
      { value: "RECEIVED", label: "Received" },
    ]);
  });

  it("lists the sources in the vocabulary's order", () => {
    const vocabulary = publicVocabulary(
      buildVocabulary({
        own,
        answers,
        upstreams: [{ upstream: CW, sources: [...cwSources].reverse() }],
      }),
      new Map(),
    );

    expect(vocabulary.sources.map(({ name }) => name)).toEqual([
      "gas.applications",
      "cw.applications",
      "cw.cases",
    ]);
  });
});

describe("upstreamsReadBy", () => {
  it.each([
    ["db.cw.cases.find()", ["cw"]],
    ["// first\ndb.cw.workflows.find()", ["cw"]],
    ["db.gas.events.find({ service: 'GAS' })", []],
    ["db.cw.events.find()", ["cw"]],
    ["db.gas.applications.find()", []],
    ["db.gui.forms", ["gui"]],
    ["db.cases.find()", ["cw", "gui"]],
    ["db.platform.events.find()", ["cw", "gui"]],
    ["cw.cases.find()", ["cw", "gui"]],
    ["", ["cw", "gui"]],
  ])("%s: %j", (text, ids) => {
    expect(upstreamsReadBy(text, ["cw", "gui"])).toEqual(ids);
  });
});
