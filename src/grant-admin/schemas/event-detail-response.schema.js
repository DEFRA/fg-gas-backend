import Joi from "joi";
import { RECORD_KINDS } from "../services/record-kinds.js";
import { nullableIso } from "./admin-record.schema.js";

const isoSchema = Joi.string().isoDate().required();
const bySchema = Joi.string().required().example("System");

const payloadImageSchema = Joi.object().unknown(true).allow(null).required();

// Both null where either payload was not kept.
const diffKeys = { before: payloadImageSchema, after: payloadImageSchema };

const historyEntryKeys = {
  received: { at: isoSchema },
  attempt: {
    at: isoSchema,
    number: Joi.number().integer().min(1).required(),
    name: Joi.string().allow("").required().example("ClaimExpired"),
    message: Joi.string().allow("").required(),
    stack: Joi.string().allow(null).required(),
  },
  // Null where the time of a death was never recorded.
  "dead-lettered": { at: nullableIso },
  redriven: { at: isoSchema, by: bySchema },
  // `reasonCode` is a free string, not an enum, so a code this version has not
  // heard of cannot 500 the page.
  purged: {
    at: isoSchema,
    by: bySchema,
    reasonCode: Joi.string().required().example("BROKEN_PAYLOAD"),
    note: Joi.string().allow(null).required(),
  },
  "payload-edited": {
    at: isoSchema,
    by: bySchema,
    note: Joi.string().required(),
    ...diffKeys,
  },
  delivered: { at: isoSchema },
};

const eventHistoryEntrySchema = Joi.alternatives()
  .conditional(".kind", {
    switch: Object.entries(historyEntryKeys).map(([kind, keys]) => ({
      is: kind,
      then: Joi.object({ kind: Joi.string().valid(kind).required(), ...keys }),
    })),
    otherwise: Joi.forbidden(),
  })
  .label("EventHistoryEntry");

// `claimedBy` is a live claim token and must never be returned.
export const eventDetailResponseSchema = Joi.object({
  eventId: Joi.string().required(),
  eventType: Joi.string().required().example("UpdateCaseStatus"),
  // A free string, not an enum: one unexpected document must not 500 the page.
  status: Joi.string().required().example("DEAD_LETTER"),
  statusLabel: Joi.string().required().example("Dead letter"),
  statusRole: Joi.string()
    .valid("neutral", "info", "warning", "success", "error")
    .required(),
  createdAt: isoSchema,
  attempts: Joi.string().required().example("5/5"),
  payload: Joi.object().unknown(true).required(),
  // Posted back as an edit's revision.
  payloadRevision: Joi.number().integer().min(0).strict().required(),
  // False when saving an edit would turn a BSON value into its JSON text.
  payloadIsPlainJson: Joi.boolean().strict().required(),
  traceId: Joi.string()
    .allow(null)
    .required()
    .example("4bf92f3577b34da6a3ce929d0e0e4736"),
  expiresAt: nullableIso,
  claimedBy: Joi.any().forbidden(),
  // Newest first.
  history: Joi.array().items(eventHistoryEntrySchema).required(),
  // Present only where a purge is possible: the admin gates its button on
  // it. Null on anything but a dead letter.
  purgeDeletionDate: nullableIso,
  purgeIsFinal: Joi.boolean().optional(),
  // The one record this event belongs to, where its owning service has it.
  record: Joi.object({
    kind: Joi.string()
      .valid(...Object.values(RECORD_KINDS))
      .required(),
    code: Joi.string().required(),
    ref: Joi.string().required(),
  })
    .allow(null)
    .required()
    .label("EventRecord"),
}).label("EventDetail");
