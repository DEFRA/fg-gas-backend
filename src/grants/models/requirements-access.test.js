import { describe, expect, it } from "vitest";
import {
  ACCESS_FULL,
  ACCESS_HIDDEN,
  ACCESS_VIEW_ONLY,
} from "./claims-access.js";
import {
  REQUIREMENTS_ACCESS_DENIED,
  assertMayChangeRequirements,
  assertMayViewRequirements,
  mayChangeRequirements,
  requirementsAccessFor,
} from "./requirements-access.js";

const denied = expect.objectContaining({
  output: expect.objectContaining({
    statusCode: 403,
    payload: expect.objectContaining({
      errorCode: REQUIREMENTS_ACCESS_DENIED,
    }),
  }),
});

describe("requirementsAccessFor", () => {
  const requiredRoles = { allOf: ["ROLE_REQS"], anyOf: [] };

  it("is full when the grant names no roles", () => {
    expect(requirementsAccessFor(undefined, [])).toBe(ACCESS_FULL);
  });

  it("is full, view-only or hidden by the roles the operator holds", () => {
    expect(requirementsAccessFor(requiredRoles, ["ROLE_REQS"])).toBe(
      ACCESS_FULL,
    );
    expect(requirementsAccessFor(requiredRoles, ["ROLE_OTHER"])).toBe(
      ACCESS_VIEW_ONLY,
    );
    expect(requirementsAccessFor(requiredRoles, [])).toBe(ACCESS_HIDDEN);
  });
});

describe("assertMayViewRequirements", () => {
  it.each([[ACCESS_FULL], [ACCESS_VIEW_ONLY]])("allows %s", (access) => {
    expect(() => assertMayViewRequirements(access)).not.toThrow();
  });

  it("refuses hidden with a 403 naming the refusal", () => {
    expect(() => assertMayViewRequirements(ACCESS_HIDDEN)).toThrow(denied);
  });
});

describe("assertMayChangeRequirements", () => {
  it("allows full access", () => {
    expect(() => assertMayChangeRequirements(ACCESS_FULL)).not.toThrow();
  });

  it.each([[ACCESS_VIEW_ONLY], [ACCESS_HIDDEN]])(
    "refuses %s with a 403 naming the refusal",
    (access) => {
      expect(() => assertMayChangeRequirements(access)).toThrow(denied);
    },
  );
});

describe("mayChangeRequirements", () => {
  it.each([
    [ACCESS_FULL, true],
    [ACCESS_VIEW_ONLY, false],
    [ACCESS_HIDDEN, false],
  ])("answers whether %s may change requirements", (access, expected) => {
    expect(mayChangeRequirements(access)).toBe(expected);
  });
});
