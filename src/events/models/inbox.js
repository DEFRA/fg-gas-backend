import Boom from "@hapi/boom";
import Joi from "joi";
import { config } from "../../common/config.js";
import { DEAD_LETTER, completedSave, failedSave } from "../event-history.js";
import { expiryFrom } from "../event-retention.js";
import { isRetryableFailure } from "../retryable.js";

const toSortableInstant = (time) => {
  const parsed = Date.parse(time);

  return Number.isNaN(parsed)
    ? new Date().toISOString()
    : new Date(parsed).toISOString();
};

export class Inbox {
  #save;

  static validationSchema = Joi.object({
    source: Joi.string().required(),
    event: Joi.object().required(),
    segregationRef: Joi.string().required(),
  });

  constructor(props) {
    const { error } = Inbox.validationSchema.validate(props, {
      stripUnknown: true,
      abortEarly: false,
    });

    if (error) {
      throw Boom.badRequest(
        `Invalid Inbox: ${error.details.map((d) => d.message).join(", ")}`,
      );
    }

    this._id = props._id;
    this.traceparent = props.traceparent;
    this.source = props.source;
    this.type = props.type;
    this.event = props.event;
    this.messageId = props.messageId;
    this.segregationRef = props.segregationRef;
    this.eventTime = toSortableInstant(props.event.time);
    this.eventType = props.eventType;
    this.refs = props.refs;
  }

  // The columns an inbox row derives from its event, so an edited event is
  // claimed in its new order.
  static eventColumns(event) {
    return {
      type: event.type ?? null,
      eventTime: toSortableInstant(event.time),
    };
  }

  // What the repository writes of a handled event; the last mark decides.
  get save() {
    if (!this.#save) {
      throw new Error("Inbox event has no pending save");
    }

    return this.#save;
  }

  markAsComplete() {
    // One clock reading, so the deadline is exactly the window from completion.
    const at = new Date().toISOString();

    this.#save = completedSave({
      at,
      expireAt: expiryFrom(at, config.events.retentionDays),
    });
  }

  // A failure retrying cannot fix goes straight to the dead letter queue, which is this
  // system's word for "given up on": it keeps its reason, shows in the dead-letter
  // breakdown, and an operator can redrive it. Sitting in FAILED it could do none of those.
  markAsFailed(error) {
    this.#save = failedSave(error, {
      at: new Date().toISOString(),
      dies: !isRetryableFailure(error),
    });
  }

  isDeadLetter() {
    return this.save.state.status === DEAD_LETTER;
  }

  // The row as it is first stored; a handled event is written from `save`.
  toDocument() {
    return {
      _id: this._id,
      traceparent: this.traceparent,
      publicationDate: new Date().toISOString(),
      source: this.source,
      type: this.type,
      messageId: this.messageId,
      event: this.event,
      lastError: null,
      errorKey: null,
      completionAttempts: 0,
      status: InboxStatus.PUBLISHED,
      completionDate: null,
      expireAt: null,
      claimedBy: null,
      claimExpiresAt: null,
      eventTime: this.eventTime,
      segregationRef: this.segregationRef,
      eventType: this.eventType,
      refs: this.refs,
    };
  }

  static fromDocument(doc) {
    return new Inbox({
      _id: doc._id,
      traceparent: doc.traceparent,
      source: doc.source,
      type: doc.type,
      messageId: doc.messageId,
      event: doc.event,
      segregationRef: doc.segregationRef,
    });
  }

  static createMock(obj) {
    return new Inbox({
      _id: "1234",
      traceparent: "mock-trace-parent",
      source: "CW",
      type: "type",
      messageId: "message-id",
      event: {
        time: new Date().toISOString(),
      },
      segregationRef: "mock-segregation-ref",
      ...obj,
    });
  }
}

export const InboxStatus = {
  PROCESSING: "PROCESSING",
  PUBLISHED: "PUBLISHED",
  FAILED: "FAILED",
  RESUBMITTED: "RESUBMITTED",
  DEAD_LETTER: "DEAD_LETTER",
  PURGED: "PURGED",
};
