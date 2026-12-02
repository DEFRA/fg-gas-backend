import Boom from "@hapi/boom";
import Joi from "joi";
import { config } from "../../common/config.js";
import { getMessageGroupId } from "../../common/get-message-group-id.js";
import { completedSave, failedSave } from "../event-history.js";
import { expiryFrom } from "../event-retention.js";

export const OutboxStatus = {
  PUBLISHED: "PUBLISHED",
  STAGED: "STAGED",
  PROCESSING: "PROCESSING",
  FAILED: "FAILED",
  RESUBMITTED: "RESUBMITTED",
  DEAD_LETTER: "DEAD_LETTER",
  PURGED: "PURGED",
};

export class Outbox {
  #save;

  static validationSchema = Joi.object({
    target: Joi.string().required(),
    event: Joi.object().required(),
    segregationRef: Joi.string().required(),
    deliverySequence: Joi.number().integer().strict().optional(),
  });

  constructor(props) {
    const { error } = Outbox.validationSchema.validate(props, {
      stripUnknown: true,
      abortEarly: false,
    });

    if (error) {
      throw Boom.badRequest(
        `Invalid Outbox: ${error.details.map((d) => d.message).join(", ")}`,
      );
    }

    this._id = props._id;
    this.target = props.target;
    this.event = props.event;
    this.segregationRef = props.segregationRef;
    if (props.deliverySequence !== undefined) {
      this.deliverySequence = props.deliverySequence;
    }
    this.eventType = props.eventType;
    this.refs = props.refs;
  }

  // What the repository writes of a sent event; the last mark decides.
  get save() {
    if (!this.#save) {
      throw new Error("Outbox event has no pending save");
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

  markAsFailed(error) {
    this.#save = failedSave(error, {
      at: new Date().toISOString(),
      dies: false,
    });
  }

  // The row as it is first stored; a handled event is written from `save`.
  toDocument() {
    return {
      _id: this._id,
      publicationDate: new Date(),
      target: this.target,
      event: this.event,
      lastError: null,
      errorKey: null,
      completionAttempts: 0,
      status: OutboxStatus.PUBLISHED,
      completionDate: null,
      expireAt: null,
      claimedBy: null,
      claimExpiresAt: null,
      segregationRef: this.segregationRef,
      ...(this.deliverySequence !== undefined && {
        deliverySequence: this.deliverySequence,
      }),
      eventType: this.eventType,
      refs: this.refs,
    };
  }

  static getSegregationRef(event) {
    const { data } = event;
    return getMessageGroupId(null, data) ?? event.messageGroupId;
  }

  static fromDocument(doc) {
    return new Outbox({
      _id: doc._id,
      target: doc.target,
      event: doc.event,
      segregationRef: doc.segregationRef,
    });
  }

  static createMock(doc) {
    return new Outbox({
      target: "arn:aws:sns:eu-west-2:000000000000:mock-topic",
      event: {
        messageGroupId: "foo-barr",
      },
      segregationRef: "1234",
      ...doc,
    });
  }
}
