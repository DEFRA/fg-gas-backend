import { runPart } from "../../common/explore/run.js";

// The service GAS's own sources are read in; any other owns an upstream's.
const GAS = "GAS";

// A query's parts, read where its source lives: GAS reads its own sources,
// an upstream its own, through `run.upstreamPart(service)`. Each source has
// one owner, so there is one part. `run` carries the source, GAS's own
// definition of it and the meter.
export const partsOf = async (query, run) =>
  run.source.service === GAS
    ? [await runPart(run.own, query, run.meter)]
    : [await run.upstreamPart(run.source.service)(query, run)];
