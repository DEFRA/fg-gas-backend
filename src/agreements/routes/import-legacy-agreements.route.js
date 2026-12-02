import Boom from "@hapi/boom";
import Joi from "joi";
import { importLegacyAgreementsUseCase } from "../use-cases/import-legacy-agreements.use-case.js";

// Temporary FGP-1320 route, called from Grants Platform Admin. frps-private-beta
// is the only grant code with legacy Agreements left to import. Remove after
// cutover.
const PLATFORM_ADMIN = "fg-grants-platform-admin";
const ACTOR_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const importLegacyAgreementsRoute = {
  method: "POST",
  path: "/agreements/legacy/{code}/import",
  options: {
    description: "Import the legacy Agreements for a closed grant",
    tags: ["api"],
    validate: {
      params: Joi.object({
        code: Joi.string().valid("frps-private-beta").required(),
      }),
      headers: Joi.object({
        "x-actor-id": Joi.string().pattern(ACTOR_ID).required(),
      }).unknown(true),
    },
  },
  handler(request) {
    if (request.auth.credentials?.service !== PLATFORM_ADMIN) {
      throw Boom.forbidden("Only Grants Platform Admin can import Agreements");
    }

    return importLegacyAgreementsUseCase({
      code: request.params.code,
      importedBy: request.headers["x-actor-id"],
    });
  },
};

export const isLegacyAgreementImportConfigured = ({
  sourceUrl,
  token,
  configVersion,
}) => Boolean(sourceUrl && token && configVersion);
