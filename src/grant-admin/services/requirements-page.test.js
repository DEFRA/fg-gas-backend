import Boom from "@hapi/boom";
import { describe, expect, it, vi } from "vitest";
import { logger } from "../../common/logger.js";
import { requireRequirementsChange } from "../../grants/services/requirements-access.service.js";
import { prefetchOperatorRoles } from "./operator-roles.js";
import {
  requirementActorOf,
  requirementChangeAuthority,
  withRefusalPage,
} from "./requirements-page.js";

vi.mock("../../grants/services/requirements-access.service.js");
vi.mock("../../common/logger.js");
vi.mock("./operator-roles.js");

const refusal = (errorCode, status = 409) => {
  const error = new Boom.Boom("refused", { statusCode: status });
  error.output.payload.errorCode = errorCode;
  return error;
};

describe("requirements page", () => {
  it("names the operator from the actor headers, decoded", () => {
    expect(
      requirementActorOf({
        headers: {
          "x-actor-id": "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
          "x-actor": "UTF-8''%C5%81ukasz",
        },
      }),
    ).toEqual({
      id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
      name: "Łukasz",
    });
  });

  it("starts the roles lookup at once, and asks Grants only when authorised", async () => {
    const findHeldRoles = vi.fn();
    prefetchOperatorRoles.mockReturnValue(findHeldRoles);
    const authorise = requirementChangeAuthority({
      code: "woodland",
      clientRef: "app-1",
    });

    expect(prefetchOperatorRoles).toHaveBeenCalledOnce();
    expect(requireRequirementsChange).not.toHaveBeenCalled();

    await authorise();

    expect(requireRequirementsChange).toHaveBeenCalledWith({
      code: "woodland",
      clientRef: "app-1",
      findHeldRoles,
    });
  });

  describe("withRefusalPage", () => {
    it("answers the write's result without reading the page", async () => {
      const buildPage = vi.fn();

      await expect(
        withRefusalPage(async () => ({ agreementVersion: 2 }), buildPage),
      ).resolves.toEqual({ agreementVersion: 2 });
      expect(buildPage).not.toHaveBeenCalled();
    });

    const buildRefusal = (payload, page) => ({
      built: payload.errorCode,
      page,
    });

    it.each([
      "REQUIREMENT_REVISION_CONFLICT",
      "INVALID_REQUIREMENT_NOTE",
      "INVALID_REQUIREMENT_PARAMETERS",
      "INVALID_REQUIREMENT_SUBJECTS",
      "INVALID_REQUIREMENT_TEMPLATE",
      "INVALID_SPLIT_SUBJECTS",
      "REQUIREMENT_NOT_EDITABLE",
      "MANDATORY_REQUIREMENT_NOT_REMOVABLE",
      "REQUIREMENT_ALREADY_EXISTS",
      "REQUIREMENT_ALREADY_COVERED",
    ])("answers %s with the page drawn again", async (errorCode) => {
      const error = refusal(errorCode);

      await expect(
        withRefusalPage(
          () => Promise.reject(error),
          async () => ({ requirement: "as now" }),
          buildRefusal,
        ),
      ).rejects.toBe(error);
      expect(error.output.payload).toEqual({
        built: errorCode,
        page: { requirement: "as now" },
      });
    });

    it.each([
      ["a refused operator", "REQUIREMENTS_ACCESS_DENIED", 403],
      ["a state that keeps requirements fixed", "AGREEMENT_NOT_EDITABLE", 409],
    ])("answers %s with no page", async (_name, errorCode, statusCode) => {
      const error = refusal(errorCode, statusCode);
      const buildPage = vi.fn();

      await expect(
        withRefusalPage(() => Promise.reject(error), buildPage, buildRefusal),
      ).rejects.toBe(error);
      expect(buildPage).not.toHaveBeenCalled();
      expect(error.output.payload).toEqual({
        built: errorCode,
        page: undefined,
      });
    });

    it("leaves an unexpected failure as it is", async () => {
      const error = new Error("boom");
      const buildPage = vi.fn();
      const build = vi.fn();

      await expect(
        withRefusalPage(() => Promise.reject(error), buildPage, build),
      ).rejects.toBe(error);
      expect(buildPage).not.toHaveBeenCalled();
      expect(build).not.toHaveBeenCalled();
    });

    it("answers with no page when there is none to draw", async () => {
      const error = refusal("INVALID_REQUIREMENT_TEMPLATE", 422);

      await expect(
        withRefusalPage(
          () => Promise.reject(error),
          async () => null,
          buildRefusal,
        ),
      ).rejects.toBe(error);
      expect(error.output.payload.page).toBeUndefined();
    });

    it("still answers the refusal when the page cannot be read", async () => {
      const error = refusal("REQUIREMENT_REVISION_CONFLICT", 412);
      const pageError = new Error("read failed");

      await expect(
        withRefusalPage(
          () => Promise.reject(error),
          () => Promise.reject(pageError),
          buildRefusal,
        ),
      ).rejects.toBe(error);
      expect(error.output.payload.page).toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith(
        pageError,
        "The page for a refused requirement change could not be read",
      );
    });
  });
});
