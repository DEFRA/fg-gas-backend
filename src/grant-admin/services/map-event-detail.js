import { toIso } from "../../common/buckets/bucket.js";
import { DEAD_LETTER, historyOf } from "../../events/event-history.js";
import { expiryFrom } from "../../events/event-retention.js";
import { payloadRevisionOf } from "../../events/payload-revision.js";
import { isPlainJson, withJsonNumbers } from "../../events/plain-json.js";
import { statusDisplay } from "./event-display.js";
import { CASEWORKING, GAS } from "./event-sources.js";
import { toEventHistory } from "./map-event-history.js";

// OpenSearch indexes only the trace-id half; a non-W3C value already is one.
const W3C_TRACEPARENT = /^[0-9a-f]{2}-([0-9a-f]{32})-/i;

// Only Caseworking can tell whether its own row is plain JSON: its answer has
// already lost the BSON types.
const toEditFacts = (service, doc) =>
  service === CASEWORKING
    ? {
        payloadRevision: doc.payloadRevision,
        payloadIsPlainJson: doc.payloadIsPlainJson,
      }
    : {
        payloadRevision: payloadRevisionOf(doc),
        payloadIsPlainJson: isPlainJson(doc.event),
      };

// When this row would be deleted if it were purged now, and the admin's
// signal that purging it is possible at all. The owning service computes it.
const toPurgeDeletionDate = ({ service, doc, retentionDays }) => {
  if (service === CASEWORKING) {
    return doc.purgeDeletionDate;
  }

  return doc.status === DEAD_LETTER
    ? toIso(expiryFrom(new Date(), retentionDays))
    : null;
};

// An outbox row carries both inside the CloudEvent, not beside it; an audit
// row's has no id.
const boxFacts = {
  inbox: ({ messageId, traceparent }) => ({ eventId: messageId, traceparent }),
  outbox: ({ event }) => ({
    eventId: event.id,
    traceparent: event.traceparent,
  }),
};

const toTraceId = (traceparent) => {
  if (!traceparent) {
    return null;
  }

  return W3C_TRACEPARENT.exec(traceparent)?.[1] ?? traceparent;
};

export const toEventDetail = ({
  service,
  box,
  doc,
  maxAttempts,
  retentionDays,
}) => {
  const { eventId, traceparent } = boxFacts[box](doc);

  return {
    eventId: eventId ?? doc._id.toString(),
    eventType: doc.eventType,
    status: doc.status,
    ...statusDisplay(doc.status),
    createdAt: toIso(doc.publicationDate),
    attempts: `${doc.completionAttempts}/${maxAttempts}`,
    payload: withJsonNumbers(doc.event),
    ...toEditFacts(service, doc),
    traceId: toTraceId(traceparent),
    history: toEventHistory(
      doc,
      service === CASEWORKING ? doc.history : historyOf(doc),
    ),
    ...(service === GAS &&
      box === "outbox" &&
      doc.deliverySequence !== undefined && {
        purgeIsFinal: true,
      }),
    purgeDeletionDate: toPurgeDeletionDate({ service, doc, retentionDays }),
    expiresAt: toIso(doc.expireAt),
  };
};
