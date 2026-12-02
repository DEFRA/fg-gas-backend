import Joi from "joi";

export const EVENT_SERVICES = ["gas", "caseworking"];
export const EVENT_BOXES = ["inbox", "outbox"];

const statusDisplaySchema = {
  statusLabel: Joi.string().required().example("Dead letter"),
  statusRole: Joi.string()
    .valid("neutral", "info", "warning", "success", "error")
    .required(),
};

// Never the payload, `claimedBy`, a full ARN or an audit `entityid`.
export const eventRowSchema = Joi.object({
  service: Joi.string()
    .valid(...EVENT_SERVICES)
    .required(),
  box: Joi.string()
    .valid(...EVENT_BOXES)
    .required(),
  id: Joi.string().required().example("665f1c2e9a1b2c3d4e5f6a7b"),
  eventId: Joi.string().required(),
  type: Joi.string().required().example("case.status.updated"),
  // A free string, not an enum: one unexpected document must not 500 the page.
  status: Joi.string().required().example("DEAD_LETTER"),
  ...statusDisplaySchema,
  createdAt: Joi.string().isoDate().required(),
  latency: Joi.string().allow(null).required().example("1.2s"),
  latencyTitle: Joi.string().required().example("Received to completed"),
}).label("Event");

export const eventSourceErrorSchema = Joi.object({
  hop: Joi.string().required().example("CW Inbox"),
}).label("EventSourceError");
