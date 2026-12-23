import hapi from "@hapi/hapi";
import { up } from "migrate-mongo";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGREEMENT_STATUS_UPDATED_EVENT_TYPE } from "../agreements/events/agreement-status-updated.event.js";
import { clearBuckets, findBucket } from "../common/buckets/registry.js";
import {
  clearExploreSources,
  listExploreSources,
} from "../common/explore-sources/registry.js";
import { config } from "../common/config.js";
import {
  clearDefinitionStores,
  storedDefinitionVersions,
} from "../common/config-broker/definition-stores.js";
import { logger } from "../common/logger.js";
import { db, mongoClient } from "../common/mongo-client.js";
import {
  clearEventHandlers,
  dispatchEvent,
} from "../events/services/event-handlers.js";
import {
  CASE_STATUS_UPDATED_EVENT_TYPE,
  CONFIG_VERSION_UPDATED_EVENT_TYPE,
} from "./events/inbound-event-types.js";
import { handleConfigVersionMessage } from "./handlers/handle-config-version-message.js";
import { handleGrantStatusMessage } from "./handlers/handle-grant-status-message.js";
import { grants } from "./index.js";
import { findStoredVersions } from "./repositories/grant.repository.js";
import { configVersionUpdatedSubscriber } from "./subscribers/config-version-updated.subscriber.js";

vi.mock("../common/logger.js");

vi.mock("../common/mongo-client.js");
vi.mock("migrate-mongo");
vi.mock("./handlers/handle-grant-status-message.js");
vi.mock("./handlers/handle-config-version-message.js");
vi.mock("./subscribers/config-version-updated.subscriber.js");
vi.mock("./repositories/grant.repository.js");

describe("grants", () => {
  let server;

  beforeEach(() => {
    server = hapi.server();
    up.mockResolvedValue([]);
    vi.clearAllMocks();
    clearEventHandlers();
    clearBuckets();
    clearDefinitionStores();
    clearExploreSources();
  });

  it("runs migrations on startup", async () => {
    await server.register(grants);
    await server.initialize();

    expect(up).toHaveBeenCalledWith(db, mongoClient);
  });

  it("registers the applications and grants buckets once the migrations have run", async () => {
    up.mockImplementation(async () => {
      expect(findBucket("gas.applications")).toBeUndefined();
      expect(findBucket("gas.grants")).toBeUndefined();
      return [];
    });

    await server.register(grants);

    expect(findBucket("gas.applications")).toMatchObject({
      collection: "applications",
      audited: true,
    });
    expect(findBucket("gas.grants")).toMatchObject({
      collection: "config_versions",
      audited: false,
    });
  });

  it("registers the applications and grants Explore sources", async () => {
    await server.register(grants);

    expect(listExploreSources().map(({ name }) => name)).toEqual([
      "applications",
      "grants",
    ]);
  });

  it("logs applied migrations", async () => {
    up.mockResolvedValue(["001-initial-migration.js", "002-add-some-data.js"]);

    await server.register(grants);
    await server.initialize();

    expect(logger.info).toHaveBeenCalledWith("Running migrations");
    expect(logger.info).toHaveBeenCalledWith(
      "Migrated: 001-initial-migration.js",
    );
    expect(logger.info).toHaveBeenCalledWith("Migrated: 002-add-some-data.js");
    expect(logger.info).toHaveBeenCalledWith("Finished running migrations");
  });

  it("starts the Grants-owned subscriber on startup", async () => {
    await server.register(grants);
    await server.initialize();

    server.events.emit("start");

    expect(configVersionUpdatedSubscriber.start).toHaveBeenCalled();
  });

  it("stops the Grants-owned subscriber on stop", async () => {
    await server.register(grants);
    await server.initialize();

    server.events.emit("stop");

    expect(configVersionUpdatedSubscriber.stop).toHaveBeenCalled();
  });

  it("registers Grants handlers for every exact event type", async () => {
    await server.register(grants);

    const agreementMessage = {
      type: AGREEMENT_STATUS_UPDATED_EVENT_TYPE,
      source: "urn:service:agreement",
    };
    const caseWorkingMessage = {
      type: CASE_STATUS_UPDATED_EVENT_TYPE,
      source: "fg-cw-backend",
    };
    const configBrokerMessage = {
      type: CONFIG_VERSION_UPDATED_EVENT_TYPE,
      source: "config-broker",
    };
    await dispatchEvent(agreementMessage);
    await dispatchEvent(caseWorkingMessage);
    await dispatchEvent(configBrokerMessage);

    expect(handleGrantStatusMessage).toHaveBeenNthCalledWith(1, {
      ...agreementMessage,
      source: "AS",
    });
    expect(handleGrantStatusMessage).toHaveBeenNthCalledWith(2, {
      ...caseWorkingMessage,
      source: "CW",
    });
    expect(handleConfigVersionMessage).toHaveBeenCalledWith(
      configBrokerMessage,
    );
  });

  it("registers the grant definition store's stored-version read", async () => {
    findStoredVersions.mockResolvedValue(["1.0.1"]);
    await server.register(grants);

    await expect(
      storedDefinitionVersions("grant", "woodland", ["1.0.1"], {
        id: "transaction",
      }),
    ).resolves.toEqual(new Set(["1.0.1"]));
    expect(findStoredVersions).toHaveBeenCalledWith("woodland", ["1.0.1"], {
      id: "transaction",
    });
  });

  it("registers routes", async () => {
    await server.register(grants);
    await server.initialize();

    const routePaths = server.table().map((r) => ({
      path: r.path,
      method: r.method,
    }));

    expect(routePaths).toEqual(
      expect.arrayContaining([
        {
          method: "get",
          path: "/api/allow-list/grants/sbi/{sbi}",
        },
        { method: "get", path: "/api/allow-list/grants" },
        {
          method: "get",
          path: "/api/allow-list/grants/{grantCode}/sbi/{sbi}/crn/{crn}",
        },
        {
          method: "get",
          path: "/api/allow-list/grants/{grantCode}/{remainder*}",
        },
        { method: "post", path: "/grants/{code}/applications" },
        { method: "post", path: "/grants/{code}/actions/{name}/invoke" },
        { method: "get", path: "/grants/{code}/actions/{name}/invoke" },
        {
          method: "get",
          path: "/grants/{code}/applications/{clientRef}/status",
        },
        {
          method: "get",
          path: "/grants/{grantCode}/entitlements/{clientRef}/available-claims",
        },
        {
          method: "post",
          path: "/grants/{grantCode}/applications/{clientRef}/claims",
        },
      ]),
    );
    expect(routePaths).toHaveLength(10);
  });

  it.each(["/grants", "/grants/woodland"])(
    "does not expose GET %s",
    async (url) => {
      await server.register(grants);
      await server.initialize();

      const response = await server.inject({ method: "GET", url });

      expect(response.statusCode).toBe(404);
    },
  );

  describe("applicant API stubs", () => {
    const applicationPath = "/grants/{code}/applications/{clientRef}";
    const stubRoutes = [
      { method: "get", path: "/grants/{code}/applications" },
      {
        method: "get",
        path: `${applicationPath}/stages/{externalStage}/answers`,
      },
      {
        method: "post",
        path: `${applicationPath}/stages/{externalStage}/submission`,
      },
      {
        method: "post",
        path: `${applicationPath}/stages/{externalStage}/update`,
      },
      { method: "post", path: `${applicationPath}/withdrawal` },
    ];
    const originalFlag = config.applicantApiStubsEnabled;

    afterEach(() => {
      config.applicantApiStubsEnabled = originalFlag;
    });

    it("registers the stub routes when the flag is on", async () => {
      config.applicantApiStubsEnabled = true;
      await server.register(grants);

      const routes = server
        .table()
        .map(({ method, path }) => ({ method, path }));

      expect(routes).toEqual(expect.arrayContaining(stubRoutes));
      expect(routes).toHaveLength(15);
    });

    it.each(stubRoutes)(
      "returns 404 for $method $path when the flag is off",
      async ({ method, path }) => {
        config.applicantApiStubsEnabled = false;
        await server.register(grants);

        const { statusCode } = await server.inject({
          method,
          url: `${path
            .replace("{code}", "water-management")
            .replace("{clientRef}", "exg-6tn-r4w")
            .replace("{externalStage}", "stage-1")}?sbi=800000001`,
        });

        expect(statusCode).toBe(404);
      },
    );
  });
});
