import { logger } from "../src/common/logger.js";

// The broker publishes the frps-private-beta definitions under their folder
// name, farm-payments, too. Those versions are for another code and can never
// load, so they go. No application, agreement or entitlement is on one:
// grants-ui submits FPTT applications as frps-private-beta.
export const up = async (db) => {
  const applications = await db
    .collection("applications")
    .countDocuments({ code: "farm-payments" });

  if (applications > 0) {
    // Deliberately stops GAS starting: migrations run before the server does.
    throw new Error(
      `${applications} applications have grant code farm-payments, so its config versions were kept`,
    );
  }

  const { deletedCount } = await db
    .collection("config_versions")
    .deleteMany({ grantCode: "farm-payments" });

  logger.info(`Removed ${deletedCount} farm-payments config versions`);
};
