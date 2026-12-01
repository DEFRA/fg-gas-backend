import { config } from "../common/config.js";
import {
  applyLegacyMigrationRoute,
  dryRunLegacyMigrationRoute,
} from "./legacy-migration.routes.js";

export const legacyMigration = {
  name: "legacy-migration",
  register(server) {
    if (config.legacyMigration.sourceUrl && config.legacyMigration.token) {
      server.route([dryRunLegacyMigrationRoute, applyLegacyMigrationRoute]);
    }
  },
};
