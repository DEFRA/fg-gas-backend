import Boom from "@hapi/boom";

const DOMAIN_ERROR_CODES = new Set([
  "GRANT_WINDOW_VALIDATION_FAILED",
  "GRANT_WINDOW_NOT_FOUND",
  "GRANT_SETTINGS_CHANGED",
]);
const errorCodes = { 403: "GRANT_ADMIN_ACCESS_DENIED", 404: "GRANT_NOT_FOUND" };

// What a refused grant settings change records in its audit event.
export const errorCodeOf = (error) => {
  if (!Boom.isBoom(error)) {
    return "UNEXPECTED_FAILURE";
  }
  const { payload, statusCode } = error.output;
  return DOMAIN_ERROR_CODES.has(payload.errorCode)
    ? payload.errorCode
    : (errorCodes[statusCode] ?? "UNEXPECTED_FAILURE");
};
