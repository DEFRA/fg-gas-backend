import Boom from "@hapi/boom";
import { describe, expect, it } from "vitest";
import { asExpectedRefusal } from "./expected-refusal.js";

describe("asExpectedRefusal", () => {
  it("logs the refusal at info, keeping its data and payload", () => {
    const boom = Boom.conflict("Taken", { requirementId: "requirement:1" });
    boom.output.payload.errorCode = "TAKEN";

    expect(asExpectedRefusal(boom)).toBe(boom);
    expect(boom.data).toEqual({
      requirementId: "requirement:1",
      logLevel: "info",
    });
    expect(boom.output.payload).toMatchObject({ errorCode: "TAKEN" });
  });
});
