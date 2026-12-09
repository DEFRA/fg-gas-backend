import { describe, expect, it, vi } from "vitest";
import { indexKeysOf } from "../../../common/buckets/bucket.js";
import { describeSource } from "../../../common/explore/describe.js";
import { boxesOf } from "../../../common/explore/document-fetch.js";
import { EXPLORE_OWNERS } from "../../use-cases/explore-owners.js";
import { engineSourceOf, ownerSourcesSchema } from "../descriptors.js";

vi.mock("../../../common/logger.js");

const engineSourcesOf = (owner) =>
  owner.sources.map((declared) => engineSourceOf(owner, declared));

// The index keys a read of each collection may hint, as an owner's allow
// list must hold them: every declared line of a big source's boxes. A small
// source's collection is read whole, never hinted, so its owner lets it be
// scanned; an attached collection likewise.
const hintsOf = (owner) =>
  Object.fromEntries(
    engineSourcesOf(owner)
      .filter(({ size }) => size === "big")
      .flatMap(boxesOf)
      .map(({ bucket }) => [bucket.collection, indexKeysOf(bucket)]),
  );

const scannedOf = (owner) =>
  engineSourcesOf(owner)
    .filter(({ size }) => size === "small")
    .flatMap((source) => [
      source.bucket.collection,
      ...(source.attach ?? []).map(({ collection }) => collection),
    ]);

describe.each(EXPLORE_OWNERS)("$label's sources", (owner) => {
  it("each meets the rules an owner's definition must", () => {
    expect(ownerSourcesSchema.validate(owner.sources).error).toBeUndefined();
  });

  it("each builds an engine source, described as GAS's own are", () => {
    expect(
      engineSourcesOf(owner).map((source) => describeSource(source).name),
    ).toEqual(owner.sources.map(({ name }) => name));
  });

  it("are frozen", () => {
    expect(Object.isFrozen(owner.sources[0].paths)).toBe(true);
  });
});

describe("Caseworking's sources", () => {
  const cw = EXPLORE_OWNERS.find(({ id }) => id === "cw");

  // Caseworking's allow list must hold exactly these: a change here is a
  // change to it, and to its migrations.
  it("hint these index keys, in key order", () => {
    const line = (...keys) => [...keys, ["_id", -1]];
    const asKeys = (hints) =>
      Object.fromEntries(
        Object.entries(hints).map(([collection, keys]) => [
          collection,
          keys.map((key) => Object.entries(key)),
        ]),
      );
    const events = (time) => [
      line([time, -1]),
      line(["status", 1], [time, -1]),
      line(["eventType", 1], [time, -1]),
      line(["eventType", 1], ["status", 1], [time, -1]),
      line(["status", 1], ["lastError.name", 1], [time, -1]),
      line(["status", 1], ["errorKey", 1], ["eventType", 1], [time, -1]),
      line(["refs", 1], [time, -1]),
    ];

    expect(asKeys(hintsOf(cw))).toEqual({
      cases: [
        line(["createdAt", -1]),
        line(["workflowCode", 1], ["createdAt", -1]),
        line(
          ["workflowCode", 1],
          ["currentConfigVersion", 1],
          ["createdAt", -1],
        ),
        line(["refs", 1], ["createdAt", -1]),
      ],
      outbox: events("publicationDate"),
      inbox: events("publicationDate"),
    });
  });

  it("read these collections whole", () => {
    expect(scannedOf(cw)).toEqual(["config_versions", "workflows"]);
  });
});
