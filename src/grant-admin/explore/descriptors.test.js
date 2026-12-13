import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { describeSource } from "../../common/explore/describe.js";
import { boxesOf } from "../../common/explore/document-fetch.js";
import { engineSourceOf, openOf, ownerSourcesSchema } from "./descriptors.js";
import { CW_SOURCES } from "./owners/cw.sources.js";

vi.mock("../../common/logger.js");

const CW = { id: "cw", service: "CW", label: "Caseworking" };

const cwDefinitions = () => structuredClone(CW_SOURCES);

const declared = (name) =>
  cwDefinitions().find((source) => source.name === name);

const definitions = (change = (sources) => sources) => change(cwDefinitions());

const errorOf = (value) => ownerSourcesSchema.validate(value).error;

describe("ownerSourcesSchema", () => {
  it("refuses two sources of one name", () => {
    expect(
      errorOf(definitions(([cases]) => [cases, cases]))?.message,
    ).toContain("duplicate");
  });

  it("refuses a field it doesn't take, on a source or a path", () => {
    expect(
      errorOf(definitions(([cases]) => [{ ...cases, service: "CW" }])),
    ).toBeDefined();
    expect(
      errorOf(
        definitions(([cases]) => [
          {
            ...cases,
            paths: cases.paths.map((path) => ({ ...path, closed: false })),
          },
        ]),
      ),
    ).toBeDefined();
  });

  it.each([
    ["a malformed path", (s) => ({ ...s, star: ["a..b"] })],
    ["a path starting $", (s) => ({ ...s, time: "$where" })],
    ["a small source with two boxes", (s) => ({ ...s, size: "small" })],
    ["no boxes", (s) => ({ ...s, boxes: [] })],
    [
      "a fact path with no name",
      (s) => ({
        ...s,
        paths: [{ path: "workflowCode", index: "fact" }],
      }),
    ],
    [
      "a stable path that isn't a ref",
      (s) => ({
        ...s,
        paths: [{ path: "workflowCode", index: null, stable: true }],
      }),
    ],
    [
      "an open value of neither a path nor the box",
      (s) => ({
        ...s,
        open: { kind: "case", fields: { code: { value: "x" } } },
      }),
    ],
    [
      "an added path of anything but the box",
      (s) => ({ ...s, added: { service: "code" } }),
    ],
    [
      "a box named in capitals",
      (s) => ({ ...s, boxes: [{ ...s.boxes[0], box: "Outbox" }] }),
    ],
    [
      "known values of a fact",
      (s) => ({
        ...s,
        boxes: [
          {
            ...s.boxes[0],
            facts: {
              ...s.boxes[0].facts,
              errorKey: { values: null, within: null, known: ["x"] },
            },
          },
          s.boxes[1],
        ],
      }),
    ],
  ])("refuses %s", (_, change) => {
    expect(
      errorOf(
        definitions((sources) =>
          sources.map((source) =>
            source.name === "events" ? change(source) : source,
          ),
        ),
      ),
    ).toBeDefined();
  });

  describe("a box its bucket would refuse", () => {
    const outbox = (change) => (s) => ({
      ...s,
      boxes: [change(s.boxes[0]), s.boxes[1]],
    });
    const cases = (change) => (s) => ({ ...s, boxes: [change(s.boxes[0])] });
    const refused = (name, change) =>
      errorOf(
        definitions((sources) =>
          sources.map((source) =>
            source.name === name ? change(source) : source,
          ),
        ),
      )?.message;

    it.each([
      [
        "an index line of an undeclared fact",
        "events",
        outbox((box) => ({ ...box, indexes: [...box.indexes, ["nope"]] })),
        "has an index line that names an undeclared fact",
      ],
      [
        "a lead of an undeclared fact",
        "events",
        outbox((box) => ({ ...box, lead: ["nope"] })),
        "leads with an undeclared fact",
      ],
      [
        "a lead of an open fact",
        "events",
        outbox((box) => ({ ...box, lead: ["errorKey"] })),
        "leads with a fact without closed values",
      ],
      [
        "a lead of a stored fact",
        "cases",
        cases((box) => ({ ...box, lead: ["workflowCode"] })),
        "leads with a fact without closed values",
      ],
      [
        "a fact within an undeclared fact",
        "cases",
        cases((box) => ({
          ...box,
          facts: {
            ...box.facts,
            currentConfigVersion: {
              ...box.facts.currentConfigVersion,
              within: "nope",
            },
          },
        })),
        "has a fact within itself or within an undeclared fact",
      ],
      [
        "a fact within another with no line of the two",
        "cases",
        cases((box) => ({ ...box, indexes: [["workflowCode"]] })),
        "has a fact within another with no index line of the two",
      ],
      [
        "a stored fact leading no line",
        "cases",
        cases((box) => ({
          ...box,
          indexes: [
            ["currentConfigVersion"],
            ["workflowCode", "currentConfigVersion"].reverse(),
          ],
          facts: {
            ...box.facts,
            currentConfigVersion: {
              ...box.facts.currentConfigVersion,
              within: null,
            },
          },
        })),
        "has a stored fact that leads no index line",
      ],
    ])("refuses %s", (_, name, change, problem) => {
      expect(refused(name, change)).toContain(problem);
    });

    it("refuses two boxes of one name", () => {
      expect(
        refused("events", (s) => ({ ...s, boxes: [s.boxes[0], s.boxes[0]] })),
      ).toContain("duplicate");
    });

    it("reads a lead of a closed fact", () => {
      expect(
        refused(
          "events",
          outbox((box) => ({ ...box, lead: ["status"] })),
        ),
      ).toBeUndefined();
    });
  });

  it("reads a source that opens nothing", () => {
    expect(
      errorOf(definitions(([cases]) => [{ ...cases, open: null }])),
    ).toBeUndefined();
  });
});

describe("engineSourceOf", () => {
  it("names a big source's boxes in the owner's namespace, its buckets owned by its service", () => {
    const events = engineSourceOf(CW, declared("events"));

    expect(events).toMatchObject({
      namespace: "cw",
      name: "events",
      service: "CW",
      size: "big",
      time: "publicationDate",
    });
    expect(
      boxesOf(events).map(({ id, service, box }) => [id, service, box]),
    ).toEqual([
      ["cw.outbox", "CW", "outbox"],
      ["cw.inbox", "CW", "inbox"],
    ]);
    expect(events.boxes[1].bucket).toMatchObject({
      id: "cw.inbox",
      service: "CW",
      collection: "inbox",
      time: { field: "publicationDate", type: "isoString" },
      lead: [],
      refs: { ref: "ref", trace: "trace", id: "id" },
      links: ["case", "config"],
    });
    expect(events.boxes[1].bucket.facts.errorKey).toEqual({
      values: null,
      within: null,
      nullAs: null,
    });
  });

  it("reads each path's index as GAS's own sources declare it", () => {
    const byPath = (source) =>
      Object.fromEntries(
        engineSourceOf(CW, declared(source)).paths.map(({ path, index }) => [
          path,
          index,
        ]),
      );

    expect(byPath("cases")).toMatchObject({
      _id: { id: true },
      caseRef: { ref: "ref" },
      workflowCode: { fact: "workflowCode" },
      createdAt: { time: true },
      refs: { refs: true },
      "payload.identifiers.sbi": { ref: "sbi", stable: true },
      currentStatus: undefined,
    });
    expect(byPath("events")).toMatchObject({
      service: { box: "service" },
      box: { box: "box" },
    });
  });

  it("reads a small source from its one bucket, with its attached records", () => {
    const workflows = engineSourceOf(CW, declared("workflows"));

    expect(workflows.boxes).toBeUndefined();
    expect(boxesOf(workflows)).toEqual([
      {
        id: "cw.workflows",
        service: "CW",
        bucket: workflows.bucket,
        collection: "config_versions",
        timeNames: ["receivedAt"],
      },
    ]);
    expect(workflows.attach).toEqual([
      {
        as: "definition",
        noun: "workflow definitions",
        collection: "workflows",
        on: [
          ["grantCode", "code"],
          ["version", "version"],
        ],
      },
    ]);
  });

  it("leaves a stored fact's values to be read", () => {
    const cases = engineSourceOf(CW, declared("cases"));

    expect(cases.boxes[0].bucket.facts.workflowCode).toEqual({
      values: "stored",
      within: null,
      nullAs: null,
    });
  });

  it("gives each event its box's service and name", () => {
    const events = engineSourceOf(CW, declared("events"));
    const box = { service: "CW", box: "inbox" };

    expect(events.added.service({}, box)).toEqual(["CW"]);
    expect(events.added.box({}, box)).toEqual(["inbox"]);
    expect(engineSourceOf(CW, declared("cases")).added).toBeUndefined();
  });

  it("is described as GAS describes its own sources", () => {
    const described = describeSource(engineSourceOf(CW, declared("cases")));

    expect(described).toMatchObject({
      name: "cases",
      service: "CW",
      size: "big",
    });
    expect(
      described.paths.find(({ path }) => path === "workflowCode"),
    ).toMatchObject({ index: "fact", closed: false });
  });
});

describe("openOf", () => {
  const box = { service: "CW", box: "outbox" };

  it("opens the record's values at the template's paths, through embedded documents", () => {
    const open = openOf({
      kind: "case",
      fields: { code: { path: "workflowCode" }, sbi: { path: "a.b" } },
    });

    expect(open({ workflowCode: "w", a: { b: "1" } }, box)).toEqual({
      kind: "case",
      code: "w",
      sbi: "1",
    });
  });

  it("leaves out a field whose value is missing, never walking into an array", () => {
    const open = openOf({
      kind: "case",
      fields: { code: { path: "workflowCode" }, sbi: { path: "a.b" } },
    });

    expect(open({ a: [{ b: "1" }] }, box)).toEqual({ kind: "case" });
  });

  it("opens an id as text, and the box's service and name", () => {
    const id = new ObjectId();
    const open = openOf({
      kind: "event",
      fields: {
        service: { box: "service" },
        box: { box: "box" },
        id: { path: "_id", text: true },
      },
    });

    expect(open({ _id: id }, box)).toEqual({
      kind: "event",
      service: "CW",
      box: "outbox",
      id: id.toHexString(),
    });
  });

  it("keeps a null value, which isn't missing", () => {
    expect(
      openOf({ kind: "case", fields: { code: { path: "c" } } })(
        { c: null },
        box,
      ),
    ).toEqual({ kind: "case", code: null });
  });

  it("opens nothing for a source that says so", () => {
    expect(openOf(null)({ a: 1 }, box)).toBeNull();
  });

  it("projects the template's paths", () => {
    expect(engineSourceOf(CW, declared("cases")).openPaths).toEqual([
      "workflowCode",
      "caseRef",
    ]);
    expect(
      engineSourceOf(CW, { ...declared("cases"), open: null }).openPaths,
    ).toEqual([]);
  });
});
