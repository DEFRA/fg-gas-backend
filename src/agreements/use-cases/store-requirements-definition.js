import { insertRequirementDefinition } from "../repositories/requirement-definition.repository.js";
import { RequirementsDefinition } from "../models/requirement-definitions/requirements-definition.js";

// An operator's Fetch Definitions: the file is held to the check it met on
// arrival, then stored as published. No fetch status is written.
export const storeRequirementsDefinition = async (
  { grantCode, version, definition },
  session,
) => {
  RequirementsDefinition.fromPublished(definition, grantCode, version);
  await insertRequirementDefinition(
    { code: grantCode, version, definition },
    session,
  );
};
