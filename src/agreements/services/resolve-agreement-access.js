import { config } from "../../common/config.js";

// FGP-1307: derive the caller's agreement identity (source/code/sbi/clientRef).
//
// When enforcement is on and the forwarded caller token verified (see the auth
// plugin's onPostAuth hook, which stores the result on request.app.callerToken),
// identity comes from the signed token claims. This means forged or omitted
// x-agreement-* headers cannot be used to access another caller's data. When
// enforcement is off (warn-only rollout), or no verified token is present, the
// x-agreement-* headers are used as before for backwards compatibility.

// FGP-1706: grants-ui sends its form slug `farm-payments` as the caller's grant
// code; GAS stores these Agreements as `frps-private-beta`. Same mapping as
// grants-ui's mapFarmPaymentsGrantCode. Remove once grants-ui sends the GAS code.
const CALLER_GRANT_CODE_ALIASES = new Map([
  ["farm-payments", "frps-private-beta"],
]);
const toGasGrantCode = (code) => CALLER_GRANT_CODE_ALIASES.get(code) ?? code;

const accessFromToken = (payload = {}) => ({
  source: payload.source,
  code: toGasGrantCode(payload.grantCode),
  sbi: payload.sbi,
  clientRef: payload.clientRef,
});

const accessFromHeaders = (headers) => ({
  source: headers["x-agreement-source"],
  code: toGasGrantCode(headers["x-agreement-code"]),
  sbi: headers["x-agreement-sbi"],
  clientRef: headers["x-agreement-client-ref"],
});

export const resolveAgreementAccess = (request) => {
  const result = request.app.callerToken;
  const verified = Boolean(result?.verified);
  if (config.callerToken.enforce && verified) {
    return accessFromToken(result.payload);
  }
  return accessFromHeaders(request.headers);
};
