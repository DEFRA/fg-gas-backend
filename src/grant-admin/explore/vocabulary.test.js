import { describe, expect, it } from "vitest";
import { buildVocabulary, publicVocabulary } from "./vocabulary.js";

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
      knownPath("currentStatus"),
    ],
  },
  { name: "applications", service: "GAS", paths: [] },
];

const answered = [{ owner: CW, sources: cwSources }];

const pathsOf = (vocabulary, source) => [
  ...vocabulary.sources.get(source).paths.keys(),
];

describe("buildVocabulary", () => {
  it("holds GAS's sources and Caseworking's by qualified name, each with its answer paths after its own", () => {
    const vocabulary = buildVocabulary({ own, answers, owners: answered });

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
    expect(vocabulary.names).toEqual([
      "gas.applications",
      "cw.cases",
      "cw.applications",
    ]);
  });

  it("names each source as its service knows it, and owns an owner's by the owner, whatever its definition says", () => {
    const vocabulary = buildVocabulary({ own, answers, owners: answered });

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
    const vocabulary = buildVocabulary({ own, answers, owners: answered });

    expect(pathsOf(vocabulary, "cw.cases")).toEqual([
      "caseRef",
      "currentStatus",
      "payload.answers.applicant.business.name",
      "payload.answers.referenceNumber",
      "payload.answers.landParcels.areaHa",
      "payload.answers.agentDeclaration",
    ]);
  });
});

describe("publicVocabulary", () => {
  it("lists every source", () => {
    const built = buildVocabulary({ own, answers, owners: answered });

    expect(
      publicVocabulary(built, new Map()).sources.map(({ name }) => name),
    ).toEqual(["gas.applications", "cw.cases", "cw.applications"]);
  });

  it("tells the editor each path, its type and whether it is indexed", () => {
    const vocabulary = publicVocabulary(
      buildVocabulary({ own, answers, owners: answered }),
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

  it("gives closed paths their known values as loaded, GAS's and Caseworking's alike", () => {
    const vocabulary = publicVocabulary(
      buildVocabulary({ own, answers, owners: answered }),
      new Map([
        [
          "gas.applications",
          new Map([["clientRef", [{ value: "a", label: "A" }]]]),
        ],
        [
          "cw.cases",
          new Map([
            ["currentStatus", [{ value: "RECEIVED", label: "RECEIVED" }]],
          ]),
        ],
      ]),
    );

    expect(vocabulary.sources[0].paths[0].values).toEqual([
      { value: "a", label: "A" },
    ]);
    expect(vocabulary.sources[0].paths[1]).not.toHaveProperty("values");
    expect(vocabulary.sources[1].paths[1].values).toEqual([
      { value: "RECEIVED", label: "RECEIVED" },
    ]);
  });

  it("lists the sources in the vocabulary's order", () => {
    const vocabulary = publicVocabulary(
      buildVocabulary({
        own,
        answers,
        owners: [{ owner: CW, sources: [...cwSources].reverse() }],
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
