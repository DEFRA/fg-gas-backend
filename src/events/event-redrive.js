import Boom from "@hapi/boom";
import { NO_ERROR_KEY } from "../common/buckets/error-key.js";
import { DEAD_LETTER, append, redrivenEntry } from "./event-history.js";
import { nextRevision } from "./payload-revision.js";

// Without the reset the dead-letter sweep would re-kill the row before a claim.
const RESET_ATTEMPTS = 0;

// Purged sequenced outbox events are terminal because purge releases successors.
export const REDRIVABLE_STATUSES = [DEAD_LETTER, "PURGED"];

export const REDRIVABLE_DESCRIPTION = `redrivable (${REDRIVABLE_STATUSES.join(" or ")})`;

// `lastError` stays, and so does its key: they say what the row died of. The
// key of a death with no error goes with the death.
export const redriveUpdate = (resubmittedStatus, { at, by }) => [
  {
    $set: {
      status: resubmittedStatus,
      completionAttempts: RESET_ATTEMPTS,
      expireAt: null,
      claimedBy: null,
      claimExpiresAt: null,
      errorKey: {
        $cond: [{ $eq: ["$errorKey", NO_ERROR_KEY] }, null, "$errorKey"],
      },
      payloadRevision: nextRevision,
      history: append(redrivenEntry({ at, by })),
    },
  },
];

// The status labels are passed in: this module is shared with the pollers.
export const redriveConflict = (box, id, status, statusLabel, message) => {
  const error = Boom.conflict(
    message ??
      `${box} event "${id}" is ${status}, not ${REDRIVABLE_DESCRIPTION}`,
  );

  error.output.payload.status = status;
  error.output.payload.statusLabel = statusLabel;

  return error;
};
