import Boom from "@hapi/boom";
import { asExpectedRefusal } from "../../common/expected-refusal.js";

// The errorCodes Grant Ops reads to explain a refused requirement change.
export const requirementErrorCodes = {
  AGREEMENT_NOT_EDITABLE: "AGREEMENT_NOT_EDITABLE",
  AGREEMENT_NOT_FOUND: "AGREEMENT_NOT_FOUND",
  CONCURRENT_MODIFICATION: "CONCURRENT_MODIFICATION",
  INVALID_REQUIREMENT_NOTE: "INVALID_REQUIREMENT_NOTE",
  INVALID_REQUIREMENT_PARAMETERS: "INVALID_REQUIREMENT_PARAMETERS",
  INVALID_REQUIREMENT_SUBJECTS: "INVALID_REQUIREMENT_SUBJECTS",
  INVALID_REQUIREMENT_TEMPLATE: "INVALID_REQUIREMENT_TEMPLATE",
  INVALID_SPLIT_SUBJECTS: "INVALID_SPLIT_SUBJECTS",
  MANDATORY_REQUIREMENT_NOT_REMOVABLE: "MANDATORY_REQUIREMENT_NOT_REMOVABLE",
  REQUIREMENT_ALREADY_COVERED: "REQUIREMENT_ALREADY_COVERED",
  REQUIREMENT_ALREADY_EXISTS: "REQUIREMENT_ALREADY_EXISTS",
  REQUIREMENT_ALREADY_REMOVED: "REQUIREMENT_ALREADY_REMOVED",
  REQUIREMENT_NOT_EDITABLE: "REQUIREMENT_NOT_EDITABLE",
  REQUIREMENT_NOT_FOUND: "REQUIREMENT_NOT_FOUND",
  REQUIREMENT_NOT_REMOVED: "REQUIREMENT_NOT_REMOVED",
  REQUIREMENT_REVISION_CONFLICT: "REQUIREMENT_REVISION_CONFLICT",
  REQUIREMENT_TEMPLATE_NOT_ADDABLE: "REQUIREMENT_TEMPLATE_NOT_ADDABLE",
  REQUIREMENTS_NOT_CONFIGURED: "REQUIREMENTS_NOT_CONFIGURED",
};

export const refusal = (boom, errorCode, data = {}) => {
  Object.assign(boom.output.payload, data, { errorCode });
  return asExpectedRefusal(boom);
};

export const agreementNotFound = () =>
  refusal(
    Boom.notFound("The application has no agreement"),
    requirementErrorCodes.AGREEMENT_NOT_FOUND,
  );

export const requirementNotFound = (requirementId) =>
  refusal(
    Boom.notFound(`The agreement has no requirement "${requirementId}"`),
    requirementErrorCodes.REQUIREMENT_NOT_FOUND,
  );

export const agreementNotEditable = (state) =>
  refusal(
    Boom.conflict(`Requirements cannot change while the agreement is ${state}`),
    requirementErrorCodes.AGREEMENT_NOT_EDITABLE,
  );

export const requirementsNotConfigured = (code) =>
  refusal(
    Boom.notFound(`Grant "${code}" configures no requirements`),
    requirementErrorCodes.REQUIREMENTS_NOT_CONFIGURED,
  );

export const concurrentModification = () =>
  refusal(
    Boom.conflict("The agreement kept changing; try again"),
    requirementErrorCodes.CONCURRENT_MODIFICATION,
  );
