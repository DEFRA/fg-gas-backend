import Joi from "joi";
import {
  applyLegacyMigration,
  dryRunLegacyMigration,
} from "./run-legacy-migration.use-case.js";

const checksumSchema = Joi.string()
  .pattern(/^sha256:[0-9a-f]{64}$/)
  .required();

export const dryRunLegacyMigrationRoute = {
  method: "POST",
  path: "/admin/migrations/legacy-agreements/dry-run",
  options: {
    description: "Dry-run legacy agreement migration for a grant code",
    tags: ["api"],
    validate: {
      payload: Joi.object({
        code: Joi.string().trim().min(1).required(),
        configVersion: Joi.string().trim().min(1).optional(),
      }).required(),
    },
  },
  handler: (request) => dryRunLegacyMigration(request.payload),
};

export const applyLegacyMigrationRoute = {
  method: "POST",
  path: "/admin/migrations/legacy-agreements/apply",
  options: {
    description: "Apply legacy agreement migration for a grant code",
    tags: ["api"],
    validate: {
      payload: Joi.object({
        code: Joi.string().trim().min(1).required(),
        configVersion: Joi.string().trim().min(1).optional(),
        confirmation: Joi.string().valid("APPLY_LEGACY_MIGRATION").required(),
        expectedAgreements: Joi.number().integer().min(0).required(),
        expectedVersions: Joi.number().integer().min(0).required(),
        sourceChecksum: checksumSchema,
      }).required(),
    },
  },
  handler: (request) => applyLegacyMigration(request.payload),
};
