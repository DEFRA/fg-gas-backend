import Boom from "@hapi/boom";

const errorCodes = { 403: "GRANT_ADMIN_ACCESS_DENIED", 404: "GRANT_NOT_FOUND" };

// What a refused grant settings change records in its audit event. An error
// may name a more specific audit reason in `data.auditCode` without putting
// it in the response.
export const auditErrorCodeOf = (domainCodes) => {
  const known = new Set(domainCodes);
  return (error) => {
    if (!Boom.isBoom(error)) {
      return "UNEXPECTED_FAILURE";
    }
    const { payload, statusCode } = error.output;
    const code = payload.errorCode ?? error.data?.auditCode;
    return known.has(code)
      ? code
      : (errorCodes[statusCode] ?? "UNEXPECTED_FAILURE");
  };
};

export const errorCodeOf = auditErrorCodeOf([
  "GRANT_WINDOW_VALIDATION_FAILED",
  "GRANT_WINDOW_NOT_FOUND",
  "GRANT_SETTINGS_CHANGED",
]);
