import { readRequirementDetail } from "../services/requirements-page.js";

export const viewRequirementPageUseCase = ({
  code,
  clientRef,
  requirementId,
  caller,
}) => readRequirementDetail({ code, clientRef, requirementId, caller });
