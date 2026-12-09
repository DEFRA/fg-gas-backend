import Boom from "@hapi/boom";
import { wreck } from "../../common/wreck.js";
import {
  CLIENT_TIMEOUT,
  GATEWAY_TIMEOUT,
  cwUrl,
  isCwConfigured,
  isUnsent,
  operatorHeaders,
  requestOptions,
  statusOf,
} from "./cw-http.js";

const CW_HOP = "CW-BE";

const QUERY_PATH = "/actuators/explore/query";

const cwFailure = (reason) => {
  const error = Boom.badGateway(`${CW_HOP} explore failed: ${reason}`);

  error.output.payload = { ...error.output.payload, hop: CW_HOP, reason };

  return error;
};

const TIMEOUT_STATUSES = new Set([GATEWAY_TIMEOUT, CLIENT_TIMEOUT]);

// Why a read got no answer, as cwRequest says it of any other call.
const readFailure = (error) => {
  if (isUnsent(error)) {
    return cwFailure("UNREACHABLE");
  }

  return cwFailure(
    TIMEOUT_STATUSES.has(statusOf(error)) ? "TIMED_OUT" : "ERRORED",
  );
};

// One Explore read of Caseworking's database, through its query endpoint
// (docs/explore-query-contract.md): the HTTP response, its body unread, for
// the remote store to stream. Stopping `signal` ends the request, and
// Caseworking's read with it. Caseworking audits the read under the actor its
// headers name. No answer is Caseworking's failure, with why.
export const queryCwExplore = async (body, { headers, signal }) => {
  if (!isCwConfigured()) {
    throw cwFailure("UNREACHABLE");
  }

  // The read's own deadline bounds it, not Caseworking's usual timeout: 0
  // is none to wreck.
  const pending = wreck.request("POST", cwUrl(QUERY_PATH), {
    ...requestOptions({ headers }),
    timeout: 0,
    payload: body,
  });
  const stop = () => pending.req.destroy(signal.reason);

  if (signal.aborted) {
    stop();
  }

  signal.addEventListener("abort", stop, { once: true });

  const res = await pending.catch((error) => {
    throw readFailure(error);
  });

  signal.addEventListener("abort", () => res.destroy(), { once: true });

  return res;
};

// Who a read is made for, as Caseworking audits it. An operator's read names
// only `actor`, its id coming from the request context; GAS's own reads name
// both, so no operator's id from the context is sent with them.
export const cwReadHeaders = ({ actor, actorId }) => ({
  ...operatorHeaders({ actor }),
  ...(actorId ? { "x-actor-id": actorId } : {}),
});

export const cwExploreFailure = cwFailure;
