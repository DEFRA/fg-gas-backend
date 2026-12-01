import { BSON } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../common/config.js";
import { fetchLegacyMigrationSource } from "./legacy-migration-source.js";

describe("fetchLegacyMigrationSource", () => {
  const originalSourceUrl = config.legacyMigration.sourceUrl;
  const originalToken = config.legacyMigration.token;

  beforeEach(() => {
    config.legacyMigration.sourceUrl = "http://agreements-api.internal";
    config.legacyMigration.token = "secret-token";
  });

  afterEach(() => {
    config.legacyMigration.sourceUrl = originalSourceUrl;
    config.legacyMigration.token = originalToken;
    vi.unstubAllGlobals();
  });

  it("deserializes canonical EJSON payload and computes sha256 checksum", async () => {
    const rawBody = JSON.stringify(
      BSON.EJSON.serialize(
        {
          code: "frps-private-beta",
          claimIdCounter: { counter: "claimIds", seq: 42 },
          agreements: [],
        },
        { relaxed: false },
      ),
    );

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        text: vi.fn().mockResolvedValue(rawBody),
      }),
    );

    const result = await fetchLegacyMigrationSource("frps-private-beta");
    expect(result.code).toBe("frps-private-beta");
    expect(result.claimIdCounter.seq).toBe(42);
    expect(result.sourceChecksum).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("wraps response body read failures as 502 Bad Gateway", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        text: vi.fn().mockRejectedValue(new Error("socket closed")),
      }),
    );

    await expect(
      fetchLegacyMigrationSource("frps-private-beta"),
    ).rejects.toMatchObject({
      output: { statusCode: 502 },
    });
  });

  it("fails with 502 on non-OK HTTP status or mismatched grant code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 409,
      }),
    );

    await expect(
      fetchLegacyMigrationSource("frps-private-beta"),
    ).rejects.toMatchObject({
      output: { statusCode: 502 },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        text: vi.fn().mockResolvedValue(
          JSON.stringify({
            code: "other-grant",
            claimIdCounter: { seq: 1 },
            agreements: [],
          }),
        ),
      }),
    );

    await expect(
      fetchLegacyMigrationSource("frps-private-beta"),
    ).rejects.toMatchObject({
      output: { statusCode: 502 },
    });
  });
});
