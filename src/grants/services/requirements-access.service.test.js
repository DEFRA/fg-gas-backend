import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  pinnedVersionOf,
  resolveCurrentGrantUseCase,
} from "../use-cases/resolve-current-grant.use-case.js";
import { mapApplicationNotFound } from "./entitlement-application.js";
import {
  getRequirementsPageContext,
  requireRequirementsChange,
  requirementsViewAuthority,
} from "./requirements-access.service.js";

vi.mock("../use-cases/resolve-current-grant.use-case.js");
vi.mock("./entitlement-application.js");

const banner = { title: { text: "$.clientRef", type: "string" } };
const requirementsPage = { details: { banner } };
const requiredRoles = { allOf: ["ROLE_REQS"], anyOf: [] };

const grantWith = (overrides) => ({
  version: "1.2.0",
  pages: { requirements: requirementsPage },
  ...overrides,
});

const application = {
  currentConfigVersion: "1.2.0",
  referenceContext: () => ({ clientRef: "client-1" }),
};

const findHeldRoles = vi.fn();
const command = { code: "test-grant", clientRef: "client-1", findHeldRoles };

const denied = {
  output: {
    statusCode: 403,
    payload: { errorCode: "REQUIREMENTS_ACCESS_DENIED" },
  },
};

describe("requirements access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mapApplicationNotFound.mockResolvedValue(application);
    pinnedVersionOf.mockReturnValue("1.2.0");
    resolveCurrentGrantUseCase.mockResolvedValue({ grant: grantWith() });
  });

  describe("getRequirementsPageContext", () => {
    it("is full without reading roles when the grant names none", async () => {
      await expect(getRequirementsPageContext(command)).resolves.toEqual({
        requirementsPage,
        applicationContext: { clientRef: "client-1" },
        access: "full",
        mayChange: true,
        availableTabs: ["requirements"],
        configVersion: "1.2.0",
      });
      expect(findHeldRoles).not.toHaveBeenCalled();
      expect(resolveCurrentGrantUseCase).toHaveBeenCalledWith(
        "test-grant",
        "1.2.0",
      );
    });

    it("answers hidden access for an operator with no roles when the grant names some, for Agreements to refuse", async () => {
      resolveCurrentGrantUseCase.mockResolvedValue({
        grant: grantWith({ requirements: { requiredRoles } }),
      });
      findHeldRoles.mockResolvedValue([]);

      const { access, mayChange } = await getRequirementsPageContext(command);

      expect(access).toBe("hidden");
      expect(mayChange).toBe(false);
      expect(requirementsViewAuthority(access)).toThrow(
        expect.objectContaining({
          output: expect.objectContaining({ statusCode: 403 }),
        }),
      );
      expect(() => requirementsViewAuthority("view-only")()).not.toThrow();
    });

    it("refuses a grant that configures no requirements page", async () => {
      resolveCurrentGrantUseCase.mockResolvedValue({
        grant: grantWith({ pages: {} }),
      });

      await expect(getRequirementsPageContext(command)).rejects.toMatchObject({
        output: {
          statusCode: 404,
          payload: { errorCode: "REQUIREMENTS_NOT_CONFIGURED" },
        },
      });
      expect(findHeldRoles).not.toHaveBeenCalled();
    });

    it("answers a copy of the page, not the grant's own", async () => {
      const { requirementsPage: page } =
        await getRequirementsPageContext(command);

      expect(page).not.toBe(requirementsPage);
    });
  });

  describe("requireRequirementsChange", () => {
    it("allows anyone when the grant names no roles", async () => {
      await expect(requireRequirementsChange(command)).resolves.toBeUndefined();
      expect(findHeldRoles).not.toHaveBeenCalled();
    });

    it("refuses an operator without the required roles", async () => {
      resolveCurrentGrantUseCase.mockResolvedValue({
        grant: grantWith({ requirements: { requiredRoles } }),
      });
      findHeldRoles.mockResolvedValue(["ROLE_OTHER"]);

      await expect(requireRequirementsChange(command)).rejects.toMatchObject(
        denied,
      );
    });
  });
});
