import Joi from "joi";
import { revisionSchema } from "./revision.schema.js";

// Only the shape is checked here. What the name and dates must be is a rule of
// the grants module, which runs after access and the revision.
const text = Joi.string().strict().allow("");

export const grantWindowPayloadSchema = Joi.object({
  name: text,
  opensAt: text,
  closesAt: text,
  revision: revisionSchema,
}).unknown(false);
