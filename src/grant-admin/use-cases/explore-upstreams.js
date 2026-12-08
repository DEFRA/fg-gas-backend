import {
  cwExploreFailure,
  findCwExploreSources,
  queryCwExplore,
} from "../repositories/cw-explore.repository.js";

// The services GAS fronts whose Explore sources a query may name, in the
// order the vocabulary lists them. Each runs its own part of a query with
// the shared engine; GAS never reads its database. An upstream's `id` is the
// namespace of its sources (`db.cw.cases`), never sent to it; `service` is
// the code its refusals, its room and its boxes carry; `label` names it in
// a refusal. It is asked for its sources and its part of a query through its
// own client, whose URL and token are its config, and `failure(reason)` is
// why it gave no answer. In code, not config, so a missing setting can't
// open a service up.
export const EXPLORE_UPSTREAMS = [
  {
    id: "cw",
    label: "Caseworking",
    service: "CW",
    findSources: findCwExploreSources,
    query: queryCwExplore,
    failure: cwExploreFailure,
  },
];
