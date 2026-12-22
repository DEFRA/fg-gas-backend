import Joi from "joi";
import { allowListParamsSchema } from "./allow-list-params.schema.js";

const MAX_WINDOW_ID_LENGTH = 64;

export const windowParamsSchema = allowListParamsSchema.keys({
  windowId: Joi.string()
    .pattern(/^[a-z0-9-]+$/)
    .max(MAX_WINDOW_ID_LENGTH)
    .required()
    .label("windowId"),
});
