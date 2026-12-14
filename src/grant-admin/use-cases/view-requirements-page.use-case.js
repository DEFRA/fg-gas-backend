import { readRequirementsWorkspace } from "../services/requirements-page.js";

export const viewRequirementsPageUseCase = ({ code, clientRef, caller }) =>
  readRequirementsWorkspace({ code, clientRef, caller });
