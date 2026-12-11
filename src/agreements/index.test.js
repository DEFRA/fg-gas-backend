import hapi from "@hapi/hapi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearDefinitionStores,
  findStoredDefinition,
  storeDefinition,
  storedDefinitionVersions,
} from "../common/config-broker/definition-stores.js";
import {
  checkDefinition,
  clearDefinitionChecks,
} from "../common/config-broker/definition-checks.js";
import { config } from "../common/config.js";
import {
  clearExploreSources,
  listExploreSources,
} from "../common/explore-sources/registry.js";
import {
  canHandleInternalCommand,
  clearInternalCommandHandlers,
  getInternalCommandHandler,
} from "../common/internal-command-handlers.js";
import { internalCommandTypes } from "../common/internal-command-types.js";
import { agreements } from "./index.js";
import { RequirementsDefinition } from "./models/requirement-definitions/requirements-definition.js";
import { findStoredVersions } from "./repositories/agreement-definition.repository.js";
import { findStoredVersions as findStoredRequirementVersions } from "./repositories/requirement-definition.repository.js";
import { findStoredAgreementDefinition } from "./use-cases/find-stored-agreement-definition.js";
import { storeAgreementDefinition } from "./use-cases/store-agreement-definition.js";
import { storeRequirementsDefinition } from "./use-cases/store-requirements-definition.js";
import { handleCreateAgreementCommandUseCase } from "./use-cases/handle-create-agreement-command.use-case.js";
import { handleUpdateAgreementStatusCommandUseCase } from "./use-cases/handle-update-agreement-status-command.use-case.js";

vi.mock("./repositories/agreement-definition.repository.js");
vi.mock("./use-cases/find-stored-agreement-definition.js");
vi.mock("./use-cases/store-agreement-definition.js");
vi.mock("./repositories/requirement-definition.repository.js");
vi.mock("./use-cases/store-requirements-definition.js");

describe("agreements", () => {
  const originalLegacyCodes = config.legacyAgreementGrantCodes;

  beforeEach(() => {
    config.legacyAgreementGrantCodes = ["legacy-test-code"];
  });

  afterEach(() => {
    clearInternalCommandHandlers();
    clearDefinitionStores();
    clearDefinitionChecks();
    clearExploreSources();
    config.legacyAgreementGrantCodes = originalLegacyCodes;
    vi.resetAllMocks();
  });

  it("registers as a hapi plugin", async () => {
    const server = hapi.server();
    await server.register(agreements);
    expect(server.registrations.agreements).toBeDefined();
  });

  it("registers the agreements Explore source", async () => {
    await hapi.server().register(agreements);

    expect(listExploreSources().map(({ name }) => name)).toEqual([
      "agreements",
    ]);
  });

  it("registers current-page and Agreement action endpoints", async () => {
    const server = hapi.server();
    await server.register(agreements);

    const routes = server.table().map(({ method, path }) => ({ method, path }));

    expect(routes).toEqual(
      expect.arrayContaining([
        { method: "get", path: "/agreements/current" },
        {
          method: "get",
          path: "/agreements/{agreementNumber}/document",
        },
        {
          method: "get",
          path: "/agreements/{agreementNumber}/actions/{actionName}",
        },
        {
          method: "post",
          path: "/agreements/{agreementNumber}/actions/{actionName}",
        },
      ]),
    );
    expect(routes).not.toContainEqual({
      method: "get",
      path: "/agreements/render",
    });
    expect(
      routes.filter(({ path }) =>
        path.startsWith("/admin/migrations/woodland"),
      ),
    ).toEqual([]);
  });

  it.each(["dry-run", "apply", "catch-up"])(
    "does not expose the former Woodland %s migration endpoint",
    async (operation) => {
      const server = hapi.server();
      await server.register(agreements);

      const response = await server.inject({
        method: "POST",
        url: `/admin/migrations/woodland/${operation}`,
      });

      expect(response.statusCode).toBe(404);
    },
  );

  it("registers the internal handler for agreement.create commands", async () => {
    const server = hapi.server();
    await server.register(agreements);

    expect(
      getInternalCommandHandler(internalCommandTypes.AGREEMENT_CREATE),
    ).toBe(handleCreateAgreementCommandUseCase);
  });

  it("registers the internal handler for agreement.status.update commands", async () => {
    const server = hapi.server();
    await server.register(agreements);

    expect(
      getInternalCommandHandler(internalCommandTypes.AGREEMENT_STATUS_UPDATE),
    ).toBe(handleUpdateAgreementStatusCommandUseCase);
  });

  it.each([
    internalCommandTypes.AGREEMENT_CREATE,
    internalCommandTypes.AGREEMENT_STATUS_UPDATE,
  ])("handles non-legacy %s commands internally", async (type) => {
    const server = hapi.server();
    await server.register(agreements);

    await expect(
      canHandleInternalCommand(type, {
        data: { code: "future-grant", currentConfigVersion: "1.0.1" },
      }),
    ).resolves.toBe(true);
  });

  it.each([
    internalCommandTypes.AGREEMENT_CREATE,
    internalCommandTypes.AGREEMENT_STATUS_UPDATE,
  ])(
    "leaves explicitly legacy grants to the external service for %s",
    async (type) => {
      const server = hapi.server();
      await server.register(agreements);

      await expect(
        canHandleInternalCommand(type, {
          data: { code: "legacy-test-code", currentConfigVersion: "1.0.0" },
        }),
      ).resolves.toBe(false);
    },
  );

  it.each([
    internalCommandTypes.AGREEMENT_CREATE,
    internalCommandTypes.AGREEMENT_STATUS_UPDATE,
  ])("handles Woodland %s commands internally", async (type) => {
    const server = hapi.server();
    await server.register(agreements);

    await expect(
      canHandleInternalCommand(type, {
        data: { code: "woodland", currentConfigVersion: "1.0.0" },
      }),
    ).resolves.toBe(true);
  });

  it("treats an explicitly empty legacy list as GAS owning every grant", async () => {
    config.legacyAgreementGrantCodes = [];
    const server = hapi.server();
    await server.register(agreements);

    await expect(
      canHandleInternalCommand(internalCommandTypes.AGREEMENT_CREATE, {
        data: { code: "future-grant" },
      }),
    ).resolves.toBe(true);
  });

  it("registers the agreement definition store's stored-version read", async () => {
    findStoredVersions.mockResolvedValue(["1.0.1"]);
    const server = hapi.server();
    await server.register(agreements);

    await expect(
      storedDefinitionVersions("agreement", "woodland", ["1.0.1"], {
        id: "transaction",
      }),
    ).resolves.toEqual(new Set(["1.0.1"]));
    expect(findStoredVersions).toHaveBeenCalledWith("woodland", ["1.0.1"], {
      id: "transaction",
    });
  });

  it("registers the agreement definition store's read of a stored definition", async () => {
    const found = { definition: null, addresses: [], problem: null };
    findStoredAgreementDefinition.mockResolvedValue(found);
    const server = hapi.server();
    await server.register(agreements);

    const ref = { grantCode: "woodland", version: "1.0.1" };

    await expect(
      findStoredDefinition("agreement", ref, { maxBytes: 1024 }),
    ).resolves.toBe(found);
    expect(findStoredAgreementDefinition).toHaveBeenCalledWith(ref, {
      maxBytes: 1024,
    });
  });

  it("registers the agreement definition store's check-and-store", async () => {
    const server = hapi.server();
    await server.register(agreements);
    const file = { grantCode: "woodland", version: "1.0.1", definition: {} };
    const session = { id: "transaction" };

    await storeDefinition("agreement", file, session);

    expect(storeAgreementDefinition).toHaveBeenCalledWith(file, session);
  });

  it("registers the requirements definition check", async () => {
    const compiled = { code: "woodland" };
    vi.spyOn(RequirementsDefinition, "fromPublished").mockReturnValue(compiled);
    await hapi.server().register(agreements);
    const definition = { code: "woodland" };

    expect(
      checkDefinition("requirements", {
        definition,
        grantCode: "woodland",
        version: "1.0.1",
      }),
    ).toBe(compiled);
    expect(RequirementsDefinition.fromPublished).toHaveBeenCalledWith(
      definition,
      "woodland",
      "1.0.1",
    );
  });

  it("registers the requirements definition store, which no one reads back whole", async () => {
    findStoredRequirementVersions.mockResolvedValue(["1.0.1"]);
    await hapi.server().register(agreements);
    const ref = { grantCode: "woodland", version: "1.0.1" };
    const file = { ...ref, definition: {} };
    const session = { id: "transaction" };

    await expect(
      storedDefinitionVersions("requirements", "woodland", ["1.0.1"], session),
    ).resolves.toEqual(new Set(["1.0.1"]));
    await expect(
      findStoredDefinition("requirements", ref, { maxBytes: 1024 }),
    ).rejects.toThrow(
      "The requirements definition store cannot find a stored definition",
    );
    await storeDefinition("requirements", file, session);

    expect(findStoredRequirementVersions).toHaveBeenCalledWith(
      "woodland",
      ["1.0.1"],
      session,
    );
    expect(storeRequirementsDefinition).toHaveBeenCalledWith(file, session);
  });
});
