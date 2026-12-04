import { checkConfigDefinition } from "./check-config-definition.js";

export const validateGrantDefinition = ({ definition, grantCode, version }) =>
  checkConfigDefinition({
    definitionType: "grant",
    definition,
    grantCode,
    version,
  });
