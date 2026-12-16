import Joi from "joi";
import { revisionSchema } from "./revision.schema.js";

export const replaceAllowListRequestSchema = Joi.object({
  sbi: Joi.string().allow("").required(),
  crn: Joi.string().allow("").required(),
  revision: revisionSchema,
})
  .unknown(false)
  .required()
  .label("ReplaceAllowListRequest");
