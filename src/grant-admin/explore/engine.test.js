import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { engine } from "./engine.js";

describe("engine", () => {
  it("is the lowercase hex sha256 of the shared pin's bytes", () => {
    const pin = readFileSync(
      new URL("../../common/explore/SHARED.sha256", import.meta.url),
    );

    expect(engine).toMatch(/^[0-9a-f]{64}$/);
    expect(engine).toBe(createHash("sha256").update(pin).digest("hex"));
  });
});
