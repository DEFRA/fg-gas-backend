import { CW_SOURCES } from "../explore/owners/cw.sources.js";
import {
  cwExploreFailure,
  cwReadHeaders,
  queryCwExplore,
} from "../repositories/cw-explore.repository.js";

const isFreezable = (value) =>
  value !== null && typeof value === "object" && !Object.isFrozen(value);

// An owner's definitions are shared by every vocabulary and query built from
// them, so none of those may change them.
const deepFreeze = (value) => {
  if (isFreezable(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }

  return value;
};

// The services GAS fronts whose Explore sources a query may name, in the order
// the vocabulary lists them. GAS defines and runs every owner's sources
// itself (explore/owners/), and reads their records through the owner's
// query endpoint (docs/explore-query-contract.md); GAS never reads its
// database. An owner's `id` is the namespace of its sources and boxes
// (`db.cw.cases`, `cw.outbox`), never sent to it; `service` is the code its
// refusals, its room and its boxes carry; `label` names it in a refusal and a
// log. `sources` are its definitions, checked-in data validated by
// explore/owners/owners.test.js rather than at start-up: the owner holds only
// an allow list of the collections and index keys these read, and nothing is
// asked of it until a query reads one. `query(body, { headers, signal })`
// sends one read and answers the HTTP response; `headersOf({ actor, actorId
// })` the headers it audits a read under, an operator's or GAS's service
// actor's; and `failure(reason)` is why it gave no answer. In code, not
// config, so a missing setting can't open a service up.
export const EXPLORE_OWNERS = [
  {
    id: "cw",
    label: "Caseworking",
    service: "CW",
    sources: deepFreeze(CW_SOURCES),
    query: queryCwExplore,
    headersOf: cwReadHeaders,
    failure: cwExploreFailure,
  },
];
