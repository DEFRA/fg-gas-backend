import hapi from "@hapi/hapi";
import { describe, expect, it, vi } from "vitest";
import { importLegacyAgreementsUseCase } from "../use-cases/import-legacy-agreements.use-case.js";
import {
  importLegacyAgreementsRoute,
  isLegacyAgreementImportConfigured,
} from "./import-legacy-agreements.route.js";

vi.mock("../use-cases/import-legacy-agreements.use-case.js");

const ACTOR = "0f0e0d0c-0b0a-4908-8706-050403020100";

const inject = async ({
  service = "fg-grants-platform-admin",
  code = "frps-private-beta",
  headers = { "x-actor-id": ACTOR },
} = {}) => {
  const server = hapi.server();
  server.auth.scheme("test", () => ({
    authenticate: (_request, h) =>
      h.authenticated({ credentials: { service } }),
  }));
  server.auth.strategy("test", "test");
  server.auth.default("test");
  server.route(importLegacyAgreementsRoute);

  return server.inject({
    method: "POST",
    url: `/agreements/legacy/${code}/import`,
    headers,
  });
};

describe("import legacy Agreements route", () => {
  it("imports for Grants Platform Admin and records the operator", async () => {
    importLegacyAgreementsUseCase.mockResolvedValue({ imported: 5 });

    const response = await inject();

    expect(response.statusCode).toBe(200);
    expect(response.result).toEqual({ imported: 5 });
    expect(importLegacyAgreementsUseCase).toHaveBeenCalledWith({
      code: "frps-private-beta",
      importedBy: ACTOR,
    });
  });

  it("refuses any other client", async () => {
    const response = await inject({ service: "grants-ui" });

    expect(response.statusCode).toBe(403);
    expect(importLegacyAgreementsUseCase).not.toHaveBeenCalled();
  });

  it("refuses any other grant code", async () => {
    const response = await inject({ code: "woodland" });

    expect(response.statusCode).toBe(400);
    expect(importLegacyAgreementsUseCase).not.toHaveBeenCalled();
  });

  it("requires the operator's id", async () => {
    const response = await inject({ headers: {} });

    expect(response.statusCode).toBe(400);
    expect(importLegacyAgreementsUseCase).not.toHaveBeenCalled();
  });

  it.each([
    [{ sourceUrl: "http://a", token: "t", configVersion: "1.0.0" }, true],
    [{ sourceUrl: "http://a", token: "t" }, false],
    [{}, false],
  ])("is configured only with every setting: %o", (settings, expected) => {
    expect(isLegacyAgreementImportConfigured(settings)).toBe(expected);
  });
});
