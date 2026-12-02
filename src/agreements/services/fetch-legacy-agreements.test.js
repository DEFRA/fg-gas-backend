import { beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../../common/config.js";
import { wreck } from "../../common/wreck.js";
import { fetchLegacyAgreements } from "./fetch-legacy-agreements.js";

vi.mock("../../common/wreck.js", () => ({ wreck: { get: vi.fn() } }));

describe("fetchLegacyAgreements", () => {
  beforeEach(() => {
    config.legacyAgreementImport = {
      sourceUrl: "http://agreements-api",
      token: "migration-token",
    };
  });

  it("reads the legacy Agreements for a code with the migration token", async () => {
    wreck.get.mockResolvedValue({
      payload: { code: "frps-private-beta", agreements: [{ id: 1 }] },
    });

    await expect(fetchLegacyAgreements("frps-private-beta")).resolves.toEqual([
      { id: 1 },
    ]);
    expect(wreck.get).toHaveBeenCalledWith(
      "http://agreements-api/internal/migrations/agreements?code=frps-private-beta",
      { headers: { authorization: "Bearer migration-token" }, json: "force" },
    );
  });

  it("reports the source's reason as a bad gateway", async () => {
    wreck.get.mockRejectedValue(
      Object.assign(new Error("Response Error: 409 Conflict"), {
        data: {
          payload: { errorMessage: "FPTT1: version history incomplete" },
        },
      }),
    );

    await expect(fetchLegacyAgreements("frps-private-beta")).rejects.toThrow(
      expect.objectContaining({
        message:
          "Legacy agreements source failed: FPTT1: version history incomplete",
        output: expect.objectContaining({ statusCode: 502 }),
      }),
    );
  });
});
