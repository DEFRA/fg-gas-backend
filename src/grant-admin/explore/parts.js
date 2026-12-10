import { runPart } from "../../common/explore/run.js";
import { refusalOf } from "../../common/explore/refusal.js";
import { GAS } from "./sources.js";

// A refusal of a read of an owner's source names the owner: it holds
// the records, its reads were too slow or too many, or its room was full.
export const ownedBy = (run) => (error) => {
  const { service } = run.source;

  throw refusalOf(error) && service !== GAS
    ? Object.assign(error, { service })
    : error;
};

// A query's parts: GAS runs the engine for every source, its own read here
// and an owner's through the owner's query endpoint (`run.own.store`).
// Each source has one owner, so there is one part. `run` carries the source,
// its engine definition and the meter.
export const partsOf = async (query, run) => [
  await runPart(run.own, query, run.meter).catch(ownedBy(run)),
];
