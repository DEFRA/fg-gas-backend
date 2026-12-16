import Joi from "joi";

export const revisionSchema = Joi.number()
  .strict()
  .integer()
  .min(0)
  .required()
  .label("revision");
