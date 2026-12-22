import Joi from "joi";
import { revisionSchema } from "./revision.schema.js";

export const windowSchema = Joi.object({
  id: Joi.string().required(),
  name: Joi.string().required(),
  opensAt: Joi.string().isoDate().required(),
  closesAt: Joi.string().isoDate().required(),
  status: Joi.string().valid("upcoming", "open", "ended").required(),
});

export const grantSettingsViewSchema = Joi.object({
  grantCode: Joi.string().required(),
  open: Joi.boolean().strict().required(),
  revision: revisionSchema,
  windows: Joi.array().items(windowSchema).required(),
}).label("GrantSettings");

export const grantWindowViewSchema = Joi.object({
  revision: revisionSchema,
  window: windowSchema.required(),
}).label("GrantWindow");
