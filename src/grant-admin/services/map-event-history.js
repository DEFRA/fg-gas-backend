import { toIso } from "../../common/buckets/bucket.js";
import { withJsonNumbers } from "../../events/plain-json.js";
import { actorName } from "./event-display.js";

const NO_DIFF = { before: null, after: null };

// An edit's after is the next edit's before, or the payload as it stands.
const diffOf = (edit, { edits, event }) => {
  const next = edits[edits.indexOf(edit) + 1];
  const { before } = edit;
  const after = next ? next.before : event;

  return before && after
    ? { before: withJsonNumbers(before), after: withJsonNumbers(after) }
    : NO_DIFF;
};

const toServed = {
  attempt: (entry, { attempts }) => ({
    number: attempts.indexOf(entry) + 1,
    name: entry.name,
    message: entry.message,
    stack: entry.stack,
  }),
  "dead-lettered": () => ({}),
  redriven: ({ by }) => ({ by: actorName(by) }),
  purged: ({ by, reasonCode, note }) => ({
    by: actorName(by),
    reasonCode,
    note,
  }),
  "payload-edited": (entry, context) => ({
    by: actorName(entry.by),
    note: entry.note,
    ...diffOf(entry, context),
  }),
};

const deliveredOf = ({ completionDate }) =>
  completionDate ? [{ kind: "delivered", at: toIso(completionDate) }] : [];

// Newest first: the stored order is the order things happened in.
export const toEventHistory = (doc, stored) => {
  const ofKind = (kind) => stored.filter((entry) => entry.kind === kind);
  const context = {
    attempts: ofKind("attempt"),
    edits: ofKind("payload-edited"),
    event: doc.event,
  };

  return [
    { kind: "received", at: toIso(doc.publicationDate) },
    ...stored.map((entry) => ({
      kind: entry.kind,
      at: entry.at,
      ...toServed[entry.kind](entry, context),
    })),
    ...deliveredOf(doc),
  ].reverse();
};
