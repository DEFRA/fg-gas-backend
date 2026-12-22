import hapi from "@hapi/hapi";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { withRequestContext } from "../../common/get-request-context.js";
import { db, mongoClient } from "../../common/mongo-client.js";
import { writeAuditEvent } from "../../events/write-audit-event.js";
import { ConfigVersion } from "../../grants/models/config-version.js";
import { GrantDocument } from "../../grants/models/grant-document.js";
import { Grant } from "../../grants/models/grant.js";
import { checkGrantAllowListUseCase } from "../../grants/use-cases/check-grant-allow-list.use-case.js";
import { findCwUserRoles } from "../repositories/cw-users.repository.js";
import { setAuditActor } from "../set-audit-actor.js";

vi.mock("../../common/mongo-client.js", () => ({
  db: { collection: vi.fn() },
  mongoClient: { startSession: vi.fn() },
}));
vi.mock("../../events/write-audit-event.js");
vi.mock("../repositories/cw-users.repository.js");

const headers = {
  "x-actor": "Jo Operator",
  "x-actor-id": "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
};
const url = "/grant-admin/grants/woodland/settings";
let server;
let documents;
let lists;
let grant;
let session;
let roles;
const applicant = {
  grantCode: "woodland",
  sbi: "900000002",
  crn: "9000000001",
  caller: "grants-ui",
};

beforeAll(async () => {
  server = hapi.server();
  server.ext("onRequest", (request, h) => {
    request.auth.credentials = { service: "fg-grants-platform-admin" };
    return h.continue;
  });
  server.ext("onPostAuth", setAuditActor);
  const { getGrantSettingsRoute, saveGrantSettingsRoute } =
    await import("./grant-settings.route.js");
  server.route([getGrantSettingsRoute, saveGrantSettingsRoute].filter(Boolean));
  await server.initialize();
});
afterAll(async () => server?.stop());
beforeEach(() => {
  documents = [];
  roles = ["ROLE_WOODLAND_ADMIN"];
  lists = {
    grantCode: "woodland",
    global: { sbi: ["900000002"], crn: ["9000000001"] },
  };
  grant = new GrantDocument(
    new Grant({
      code: "woodland",
      version: "1.0.0",
      metadata: { description: "Woodland", startDate: "2026-01-01" },
      admin: { role: "ROLE_WOODLAND_ADMIN" },
      actions: [],
      phases: [],
    }),
  );
  const version = ConfigVersion.new({
    grantCode: "woodland",
    version: "1.0.0",
    status: "active",
    s3Key: "woodland/1/gas.json",
    s3Bucket: "config",
  });
  version.fetchStatus = "fetched";
  db.collection.mockImplementation(
    (name) =>
      ({
        grants: { findOne: async () => grant },
        config_versions: {
          findOne: async () => (grant ? version.toDocument() : null),
        },
        allow_lists: { findOne: async () => lists },
        grant_settings: {
          findOne: async ({ grantCode }) =>
            documents.find((d) => d.grantCode === grantCode) ?? null,
          updateOne: async (filter, update, options) => {
            const atRevision = (d) =>
              d.grantCode === filter.grantCode &&
              (filter.revision.$in
                ? filter.revision.$in.includes(d.revision ?? null)
                : d.revision === filter.revision);
            const record = documents.find(atRevision);
            if (record) {
              Object.assign(record, update.$set);
              record.revision = (record.revision ?? 0) + 1;
              return { matchedCount: 1, upsertedCount: 0 };
            }
            if (!options.upsert) return { matchedCount: 0, upsertedCount: 0 };
            if (documents.some((d) => d.grantCode === filter.grantCode)) {
              throw Object.assign(new Error("duplicate key"), { code: 11000 });
            }
            documents.push({
              grantCode: filter.grantCode,
              ...update.$set,
              revision: 1,
            });
            return { matchedCount: 0, upsertedCount: 1 };
          },
        },
      })[name],
  );
  session = {
    withTransaction: async (callback) => {
      const before = structuredClone(documents);
      try {
        await callback(session);
      } catch (error) {
        documents.splice(0, documents.length, ...before);
        throw error;
      }
    },
    endSession: vi.fn(),
  };
  mongoClient.startSession.mockReturnValue(session);
  writeAuditEvent.mockResolvedValue();
  findCwUserRoles.mockImplementation(async () => ({ roles }));
});
const get = () =>
  withRequestContext({}, () => server.inject({ method: "GET", url, headers }));
const put = (open, revision = 0) =>
  withRequestContext({}, () =>
    server.inject({
      method: "PUT",
      url,
      headers,
      payload: { open, revision },
    }),
  );

describe("grant settings HTTP interface", () => {
  it("reports a grant with no settings as closed without creating a record", async () => {
    const response = await get();
    expect(response.statusCode).toBe(200);
    expect(response.result).toEqual({
      grantCode: "woodland",
      open: false,
      revision: 0,
      windows: [],
    });
    expect(documents).toEqual([]);
    expect(response.headers["cache-control"]).toBe("no-store");
  });
  it("opens the grant on first save and uses the existing identifier rules", async () => {
    expect((await put(true)).statusCode).toBe(200);
    expect((await get()).result).toEqual({
      grantCode: "woodland",
      open: true,
      revision: 1,
      windows: [],
    });
    await expect(checkGrantAllowListUseCase(applicant)).resolves.toEqual({
      allowed: true,
    });
    await expect(
      checkGrantAllowListUseCase({ ...applicant, sbi: "900000004" }),
    ).resolves.toEqual({ allowed: false });
  });

  it("can close and reopen without losing identifier restrictions or changing other grants", async () => {
    documents.push({ grantCode: "other", open: true });
    await put(true, 0);
    await put(false, 1);
    await expect(checkGrantAllowListUseCase(applicant)).resolves.toEqual({
      allowed: false,
    });
    await put(true, 2);
    await expect(checkGrantAllowListUseCase(applicant)).resolves.toEqual({
      allowed: true,
    });
    await expect(
      checkGrantAllowListUseCase({ ...applicant, crn: "9000000003" }),
    ).resolves.toEqual({ allowed: false });
    expect(documents).toEqual([
      { grantCode: "other", open: true },
      { grantCode: "woodland", open: true, revision: 3, windows: [] },
    ]);
  });
  it.each([undefined, null, "true", "false", 0, 1])(
    "rejects invalid status %j without creating settings",
    async (open) => {
      expect((await put(open)).statusCode).toBe(400);
      expect(documents).toEqual([]);
    },
  );
  it("enforces grant-specific roles on reads and writes", async () => {
    roles = ["ROLE_OTHER_ADMIN"];
    expect((await get()).statusCode).toBe(403);
    expect((await put(true)).statusCode).toBe(403);
    expect(documents).toEqual([]);
  });
  it("preserves an unavailable role lookup as a 503", async () => {
    findCwUserRoles.mockResolvedValue({ roles: null, failure: "unavailable" });
    expect((await get()).statusCode).toBe(503);
    expect((await put(true)).statusCode).toBe(503);
    expect(documents).toEqual([]);
  });
  it("returns not found for unknown grants without creating settings", async () => {
    grant = null;
    expect((await get()).statusCode).toBe(404);
    expect((await put(true)).statusCode).toBe(404);
    expect(documents).toEqual([]);
  });
  it("records the old and new settings with the write transaction", async () => {
    await put(true);
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "success",
        entities: [
          {
            entity: "GRANT",
            action: "SAVE_GRANT_SETTINGS",
            entityid: "woodland",
          },
        ],
        details: {
          caller: "fg-grants-platform-admin",
          oldSettings: {
            grantCode: "woodland",
            open: false,
            revision: 0,
            windows: [],
          },
          newSettings: {
            grantCode: "woodland",
            open: true,
            revision: 1,
            windows: [],
          },
        },
      }),
      session,
    );
  });
  it.each([
    ["text", "0"],
    ["fractional", 0.5],
    ["negative", -1],
    ["null", null],
  ])("rejects a %s revision as 400 with no errorCode", async (_, revision) => {
    const response = await put(true, revision);
    expect(response.statusCode).toBe(400);
    expect(response.result.errorCode).toBeUndefined();
    expect(documents).toEqual([]);
  });
  it("rejects a missing revision as 400 with no errorCode", async () => {
    const response = await withRequestContext({}, () =>
      server.inject({
        method: "PUT",
        url,
        headers,
        payload: { open: true },
      }),
    );
    expect(response.statusCode).toBe(400);
    expect(response.result.errorCode).toBeUndefined();
    expect(documents).toEqual([]);
  });
  it("refuses a stale revision with 409 and the latest settings, saving nothing", async () => {
    documents.push({ grantCode: "woodland", open: true, revision: 6 });
    const response = await put(false, 5);
    expect(response.statusCode).toBe(409);
    expect(response.result).toMatchObject({
      errorCode: "GRANT_SETTINGS_CHANGED",
      details: {
        current: {
          grantCode: "woodland",
          open: true,
          revision: 6,
          windows: [],
        },
      },
    });
    expect(documents).toEqual([
      { grantCode: "woodland", open: true, revision: 6 },
    ]);
  });
  it("refuses revision 0 once settings exist", async () => {
    documents.push({ grantCode: "woodland", open: true, revision: 1 });
    expect((await put(false, 0)).statusCode).toBe(409);
  });
  it("treats settings stored before revisions existed as revision 0", async () => {
    documents.push({ grantCode: "woodland", open: true });
    expect((await get()).result.revision).toBe(0);
    expect((await put(false, 0)).result).toEqual({
      grantCode: "woodland",
      open: false,
      revision: 1,
      windows: [],
    });
  });
  it("checks access before the revision", async () => {
    roles = ["ROLE_OTHER_ADMIN"];
    documents.push({ grantCode: "woodland", open: true, revision: 6 });
    expect((await put(false, 5)).statusCode).toBe(403);
  });
  it("checks the revision before the rules", async () => {
    documents.push({ grantCode: "woodland", open: true, revision: 6 });
    const response = await put(false, 5);
    expect(response.result.errorCode).toBe("GRANT_SETTINGS_CHANGED");
  });
  it("audits a refused stale save with the conflict code", async () => {
    documents.push({ grantCode: "woodland", open: true, revision: 6 });
    await put(false, 5);
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failure",
        details: {
          caller: "fg-grants-platform-admin",
          errorCode: "GRANT_SETTINGS_CHANGED",
        },
      }),
      null,
    );
  });
  it("does not persist settings when the success audit fails", async () => {
    writeAuditEvent.mockRejectedValue(new Error("audit unavailable"));
    expect((await put(true)).statusCode).toBe(500);
    expect(documents).toEqual([]);
  });
  it("does not treat a failed settings read as a closed grant", async () => {
    const original = db.collection.getMockImplementation();
    db.collection.mockImplementation((name) =>
      name === "grant_settings"
        ? {
            findOne: async () => {
              throw new Error("database unavailable");
            },
          }
        : original(name),
    );
    expect((await get()).statusCode).toBe(500);
    await expect(checkGrantAllowListUseCase(applicant)).rejects.toThrow(
      "database unavailable",
    );
  });
});
