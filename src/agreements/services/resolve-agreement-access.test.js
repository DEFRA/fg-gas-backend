import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { config } from "../../common/config.js";
import { resolveAgreementAccess } from "./resolve-agreement-access.js";

describe("resolveAgreementAccess (FGP-1307)", () => {
  let savedEnforce;

  const headers = {
    "x-agreement-source": "defra",
    "x-agreement-code": "pigs-might-fly",
    "x-agreement-sbi": "900000012",
    "x-agreement-client-ref": "header-client-ref",
  };

  const buildRequest = (callerToken) => ({
    app: callerToken ? { callerToken } : {},
    headers,
  });

  beforeEach(() => {
    savedEnforce = config.callerToken.enforce;
  });

  afterEach(() => {
    config.callerToken.enforce = savedEnforce;
  });

  it("uses the verified caller token claims when enforcing", () => {
    config.callerToken.enforce = true;
    const request = buildRequest({
      verified: true,
      payload: {
        source: "entra",
        grantCode: "token-grant-code",
        sbi: "111111111",
        clientRef: "token-client-ref",
      },
    });

    expect(resolveAgreementAccess(request)).toEqual({
      source: "entra",
      code: "token-grant-code",
      sbi: "111111111",
      clientRef: "token-client-ref",
    });
  });

  it("falls back to x-agreement-* headers when enforcing but the token is not verified", () => {
    config.callerToken.enforce = true;
    const request = buildRequest({ verified: false, reason: "no-secret" });

    expect(resolveAgreementAccess(request)).toEqual({
      source: "defra",
      code: "pigs-might-fly",
      sbi: "900000012",
      clientRef: "header-client-ref",
    });
  });

  it("uses x-agreement-* headers in warn-only mode even with a verified token", () => {
    config.callerToken.enforce = false;
    const request = buildRequest({
      verified: true,
      payload: { source: "entra", grantCode: "token-grant-code" },
    });

    expect(resolveAgreementAccess(request)).toEqual({
      source: "defra",
      code: "pigs-might-fly",
      sbi: "900000012",
      clientRef: "header-client-ref",
    });
  });

  it("falls back to headers when no caller token is present", () => {
    config.callerToken.enforce = true;
    const request = buildRequest(undefined);

    expect(resolveAgreementAccess(request)).toEqual({
      source: "defra",
      code: "pigs-might-fly",
      sbi: "900000012",
      clientRef: "header-client-ref",
    });
  });
});

describe("resolveAgreementAccess caller grant code alias (FGP-1706)", () => {
  let savedEnforce;

  beforeEach(() => {
    savedEnforce = config.callerToken.enforce;
  });

  afterEach(() => {
    config.callerToken.enforce = savedEnforce;
  });

  const fromToken = (grantCode) => {
    config.callerToken.enforce = true;
    return resolveAgreementAccess({
      app: { callerToken: { verified: true, payload: { grantCode } } },
      headers: {},
    }).code;
  };

  const fromHeader = (code) => {
    config.callerToken.enforce = false;
    return resolveAgreementAccess({
      app: {},
      headers: code === undefined ? {} : { "x-agreement-code": code },
    }).code;
  };

  it.each([
    ["verified token", fromToken],
    ["x-agreement-code header", fromHeader],
  ])("maps farm-payments to frps-private-beta from the %s", (_, resolve) => {
    expect(resolve("farm-payments")).toBe("frps-private-beta");
  });

  it.each([
    ["verified token", fromToken],
    ["x-agreement-code header", fromHeader],
  ])("passes other codes through unchanged from the %s", (_, resolve) => {
    expect(resolve("woodland")).toBe("woodland");
    expect(resolve("pigs-might-fly")).toBe("pigs-might-fly");
    expect(resolve("frps-private-beta")).toBe("frps-private-beta");
    expect(resolve("constructor")).toBe("constructor");
    expect(resolve(undefined)).toBeUndefined();
  });
});
