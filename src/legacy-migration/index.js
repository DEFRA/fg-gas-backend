import Boom from "@hapi/boom";
import { config } from "../common/config.js";
import {
  applyLegacyMigrationRoute,
  dryRunLegacyMigrationRoute,
} from "./legacy-migration.routes.js";

const ADMIN_CLIENT = "fg-grants-platform-admin";

const requireAdminClient = (request, h) => {
  if (request.auth.credentials?.service !== ADMIN_CLIENT) {
    throw Boom.forbidden("The legacy migration API is not open to this client");
  }

  return h.continue;
};

export const legacyMigration = {
  name: "legacy-migration",
  register(server) {
    if (config.legacyMigration.sourceUrl && config.legacyMigration.token) {
      server.ext("onPostAuth", requireAdminClient, { sandbox: "plugin" });
      server.route([dryRunLegacyMigrationRoute, applyLegacyMigrationRoute]);
    }
  },
};
