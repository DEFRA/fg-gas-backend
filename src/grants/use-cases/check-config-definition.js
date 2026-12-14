import { checkAgreementDefinition } from "../../agreements/use-cases/compile-agreement-definition.js";
import { checkDefinition as checkRegisteredDefinition } from "../../common/config-broker/definition-checks.js";
import { logger } from "../../common/logger.js";
import { checkGrantDefinition } from "./check-grant-definition.js";

// Building each model is the check: every one throws on a definition its context cannot
// use. Called directly rather than through the loaders, so nothing is cached and no fetch
// status is written - we are proving a version is usable, not putting it into service.
const checks = {
  grant: ({ definition, version }) => checkGrantDefinition(definition, version),
  agreement: ({ definition, grantCode, version }) =>
    checkAgreementDefinition(definition, grantCode, version),
  payment: (context) => checkRegisteredDefinition("payment", context),
  requirements: (context) => checkRegisteredDefinition("requirements", context),
};

export const checkConfigDefinition = ({
  definitionType,
  definition,
  grantCode,
  version,
}) => {
  try {
    return checks[definitionType]({ definition, grantCode, version });
  } catch (error) {
    // The error is interpolated, not passed as a field. A Boom error serialises to
    // error.output, error.isBoom and friends, which do not match the CDP log schema, and a
    // log that does not match is rejected whole rather than trimmed. event.action is in the
    // schema, so it stays.
    logger.error(
      { event: { action: "config-definition-check-failed" } },
      `The ${definitionType} definition for ${grantCode}@${version} cannot be used: ${error.name}: ${error.message}`,
    );
    throw error;
  }
};
