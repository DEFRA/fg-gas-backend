import Joi from "joi";
import { configVersion } from "../application/metadata/config-version.js";
import { crn } from "../application/metadata/crn.js";
import { sbi } from "../application/metadata/sbi.js";

const options = { presence: "required", stripUnknown: true };

export const applicantQuerySchema = Joi.object({ sbi: sbi.required() });

export const stageAnswersRequestSchema = Joi.object({
  metadata: Joi.object({ sbi, crn, configVersion }),
  answers: Joi.object({}).unknown(),
})
  .options(options)
  .label("StageAnswersRequest");

export const withdrawalRequestSchema = Joi.object({
  metadata: Joi.object({ sbi, crn }),
})
  .options(options)
  .label("WithdrawalRequest");
