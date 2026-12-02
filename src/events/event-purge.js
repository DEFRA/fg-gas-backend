import { append, purgedEntry } from "./event-history.js";
import { expiryFrom } from "./event-retention.js";
import { nextRevision } from "./payload-revision.js";

// A fixed vocabulary, so the Purged view can group by it; the free-text note
// carries the detail.
export const PURGE_REASON_CODES = ["BROKEN_PAYLOAD", "SENT_IN_ERROR", "OTHER"];

export const PURGE_REASON_REQUIRING_NOTE = "OTHER";

// Long enough for a sentence, short enough that nobody pastes a payload in.
export const PURGE_NOTE_MAX = 500;

// One `at` serves both the entry and the deadline, so the stored pair can
// never disagree about when the purge happened.
export const purgeUpdate = (
  purgedStatus,
  { at, by, reasonCode, note, retentionDays },
) => [
  {
    $set: {
      status: purgedStatus,
      // A BSON Date: the TTL index does not read strings.
      expireAt: expiryFrom(at, retentionDays),
      payloadRevision: nextRevision,
      history: append(purgedEntry({ at, by, reasonCode, note })),
    },
  },
];
