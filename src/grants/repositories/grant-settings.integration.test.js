import { Collection } from "mongodb";
import hapi from "@hapi/hapi";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
let replSet;
let db;
let mongoClient;
let up;
let server;
let withRequestContext;
const headers = {
  "x-actor": "Jo Operator",
  "x-actor-id": "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
};
const url = "/grant-admin/grants/woodland/settings";
const allowListUrl = "/grant-admin/grants/woodland/allow-list";
const checkUrl = "/api/allow-list/grants/woodland/sbi/900000002/crn/9000000001";
const request = (method, path, payload) =>
  withRequestContext({}, () =>
    server.inject({ method, url: path, headers, ...(payload && { payload }) }),
  );
vi.mock("../../grant-admin/repositories/cw-users.repository.js", () => ({
  findCwUserRoles: vi.fn(async () => ({ roles: ["ROLE_WOODLAND_ADMIN"] })),
}));

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  vi.stubEnv("MONGO_URI", replSet.getUri());
  vi.stubEnv("MONGO_DATABASE", "grant-settings-test");
  vi.resetModules();
  ({ mongoClient, db } = await import("../../common/mongo-client.js"));
  await mongoClient.connect();
  ({ withRequestContext } =
    await import("../../common/get-request-context.js"));
  const { getGrantSettingsRoute, saveGrantSettingsRoute } =
    await import("../../grant-admin/routes/grant-settings.route.js");
  const { getAllowListRoute } =
    await import("../../grant-admin/routes/get-allow-list.route.js");
  const { replaceAllowListRoute } =
    await import("../../grant-admin/routes/replace-allow-list.route.js");
  const { checkAllowListRoute } =
    await import("../routes/check-allow-list.route.js");
  const { setAuditActor } =
    await import("../../grant-admin/set-audit-actor.js");
  server = hapi.server();
  server.ext("onRequest", (req, h) => {
    req.auth.credentials = { service: "fg-grants-platform-admin" };
    return h.continue;
  });
  server.ext("onPostAuth", setAuditActor);
  server.route([
    getGrantSettingsRoute,
    saveGrantSettingsRoute,
    getAllowListRoute,
    replaceAllowListRoute,
    checkAllowListRoute,
  ]);
  await server.initialize();
});
beforeEach(async () => {
  await db.dropDatabase();
  const { Grant } = await import("../models/grant.js");
  const { save } = await import("./grant.repository.js");
  const { ConfigVersion, FetchStatus } =
    await import("../models/config-version.js");
  const version = ConfigVersion.new({
    grantCode: "woodland",
    version: "1.0.0",
    status: "active",
    s3Key: "woodland/gas.json",
    s3Bucket: "config",
  });
  version.fetchStatus = FetchStatus.Fetched;
  await db.collection("config_versions").insertOne(version.toDocument());
  await save(
    new Grant({
      code: "woodland",
      version: "1.0.0",
      metadata: { description: "Woodland", startDate: "2026-01-01" },
      admin: { role: "ROLE_WOODLAND_ADMIN" },
      actions: [],
      phases: [],
    }),
  );
});
afterAll(async () => {
  await server?.stop();
  await mongoClient?.close();
  await replSet?.stop();
  vi.unstubAllEnvs();
});
describe("grant settings Mongo integration", () => {
  it("creates an idempotent unique grant-code index without seeding records", async () => {
    ({ up } =
      await import("../../../migrations/20261023120000-add-grant-settings-index.js"));
    await up(db);
    await up(db);
    const settings = db.collection("grant_settings");
    expect(await settings.countDocuments()).toBe(0);
    await settings.insertOne({ grantCode: "woodland", open: false });
    await expect(
      settings.insertOne({ grantCode: "woodland", open: true }),
    ).rejects.toMatchObject({ code: 11000 });
  });
  it("persists settings through HTTP, defaults to closed and retains restrictions across close/reopen", async () => {
    await up(db);
    await db.collection("allow_lists").insertOne({
      grantCode: "woodland",
      global: { sbi: ["900000002"], crn: ["9000000001"] },
    });
    expect((await request("GET", url)).result).toEqual({
      grantCode: "woodland",
      open: false,
      revision: 0,
    });
    expect((await request("GET", checkUrl)).result).toEqual({ allowed: false });
    expect(await db.collection("grant_settings").countDocuments()).toBe(0);
    expect(
      (await request("PUT", url, { open: true, revision: 0 })).statusCode,
    ).toBe(200);
    expect((await request("GET", url)).result).toEqual({
      grantCode: "woodland",
      open: true,
      revision: 1,
    });
    expect((await request("GET", checkUrl)).result).toEqual({ allowed: true });
    await request("PUT", url, { open: false, revision: 1 });
    expect((await request("GET", checkUrl)).result).toEqual({ allowed: false });
    await request("PUT", url, { open: true, revision: 2 });
    expect((await request("GET", checkUrl)).result).toEqual({ allowed: true });
    expect(
      (await request("GET", checkUrl.replace("900000002", "900000004"))).result,
    ).toEqual({ allowed: false });
    expect(await db.collection("grant_settings").countDocuments()).toBe(1);
    const audits = await db
      .collection("outbox")
      .find({ "event.audit.entities.action": "SAVE_GRANT_SETTINGS" })
      .toArray();
    expect(audits).toHaveLength(3);
    expect(audits[0].event).toMatchObject({
      user: `AAD/${headers["x-actor-id"]}`,
      audit: {
        status: "success",
        details: {
          oldSettings: { grantCode: "woodland", open: false, revision: 0 },
          newSettings: { grantCode: "woodland", open: true, revision: 1 },
        },
      },
    });
  });

  it("does not change the revision when settings are only viewed", async () => {
    await up(db);
    await db
      .collection("grant_settings")
      .insertOne({ grantCode: "woodland", open: true, revision: 5 });
    await request("GET", url);
    await request("GET", allowListUrl);
    expect(
      await db.collection("grant_settings").findOne({ grantCode: "woodland" }),
    ).toMatchObject({ revision: 5 });
  });

  it("treats settings stored before revisions existed as revision 0", async () => {
    await up(db);
    await db
      .collection("grant_settings")
      .insertOne({ grantCode: "woodland", open: true });
    expect((await request("GET", url)).result.revision).toBe(0);
    const saved = await request("PUT", url, { open: false, revision: 0 });
    expect(saved.result).toEqual({
      grantCode: "woodland",
      open: false,
      revision: 1,
    });
  });

  it("refuses a stale save, keeps the newer revision and audits the refusal", async () => {
    await up(db);
    await request("PUT", url, { open: true, revision: 0 });
    const stale = await request("PUT", url, { open: false, revision: 0 });
    expect(stale.statusCode).toBe(409);
    expect(stale.result).toMatchObject({
      errorCode: "GRANT_SETTINGS_CHANGED",
      details: {
        current: { grantCode: "woodland", open: true, revision: 1 },
      },
    });
    expect(
      await db.collection("grant_settings").findOne({ grantCode: "woodland" }),
    ).toMatchObject({ open: true, revision: 1 });
    const refusals = await db
      .collection("outbox")
      .find({ "event.audit.status": "failure" })
      .toArray();
    expect(refusals).toHaveLength(1);
    expect(refusals[0].event.audit.details.errorCode).toBe(
      "GRANT_SETTINGS_CHANGED",
    );
  });

  it("lets only one of two simultaneous saves at the same revision through", async () => {
    await up(db);
    const responses = await Promise.all([
      request("PUT", url, { open: true, revision: 0 }),
      request("PUT", url, { open: false, revision: 0 }),
    ]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await db.collection("grant_settings").countDocuments()).toBe(1);
    expect((await db.collection("grant_settings").findOne({})).revision).toBe(
      1,
    );
    const audits = await db
      .collection("outbox")
      .find({
        "event.audit.entities.action": "SAVE_GRANT_SETTINGS",
        "event.audit.status": "success",
      })
      .toArray();
    expect(audits).toHaveLength(1);
  });

  it("lets only one of a status save and an allow-list save at the same revision through", async () => {
    await up(db);
    const responses = await Promise.all([
      request("PUT", url, { open: true, revision: 0 }),
      request("PUT", allowListUrl, { sbi: "900000002", crn: "", revision: 0 }),
    ]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect((await db.collection("grant_settings").findOne({})).revision).toBe(
      1,
    );
    expect(await db.collection("allow_lists").countDocuments()).toBe(
      responses.find((r) => r.statusCode === 200).result.sbi ? 1 : 0,
    );
  });

  it("refuses a double submit of the same save", async () => {
    await up(db);
    const first = await request("PUT", url, { open: true, revision: 0 });
    const second = await request("PUT", url, { open: true, revision: 0 });
    expect([first.statusCode, second.statusCode]).toEqual([200, 409]);
  });

  it("bumps the same revision when the allow list is saved", async () => {
    await up(db);
    const saved = await request("PUT", allowListUrl, {
      sbi: "900000002",
      crn: "",
      revision: 0,
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.result.revision).toBe(1);
    expect(await db.collection("allow_lists").countDocuments()).toBe(1);
    expect((await request("GET", url)).result).toMatchObject({
      open: false,
      revision: 1,
    });
    expect((await request("GET", allowListUrl)).result.revision).toBe(1);
  });

  it("refuses a stale allow-list save without changing the list or the revision", async () => {
    await up(db);
    await request("PUT", url, { open: true, revision: 0 });
    const stale = await request("PUT", allowListUrl, {
      sbi: "900000002",
      crn: "",
      revision: 0,
    });
    expect(stale.statusCode).toBe(409);
    expect(await db.collection("allow_lists").countDocuments()).toBe(0);
    expect((await request("GET", url)).result.revision).toBe(1);
  });

  it("keeps the revision when an allow list is refused by the rules", async () => {
    await up(db);
    const refused = await request("PUT", allowListUrl, {
      sbi: "bad",
      crn: "",
      revision: 0,
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.result.revision).toBe(0);
    expect(await db.collection("grant_settings").countDocuments()).toBe(0);
  });

  it("rolls back the allow list and revision if the audit insert fails", async () => {
    await up(db);
    const original = Collection.prototype.insertMany;
    const insert = vi
      .spyOn(Collection.prototype, "insertMany")
      .mockImplementation(function (...args) {
        if (this.collectionName === "outbox")
          throw new Error("Audit unavailable");
        return original.apply(this, args);
      });
    const response = await request("PUT", allowListUrl, {
      sbi: "900000002",
      crn: "",
      revision: 0,
    });
    insert.mockRestore();
    expect(response.statusCode).toBe(500);
    expect(await db.collection("allow_lists").countDocuments()).toBe(0);
    expect(await db.collection("grant_settings").countDocuments()).toBe(0);
  });

  it("rolls back the actual settings write if the audit insert fails", async () => {
    await up(db);
    const original = Collection.prototype.insertMany;
    const insert = vi
      .spyOn(Collection.prototype, "insertMany")
      .mockImplementation(function (...args) {
        if (this.collectionName === "outbox")
          throw new Error("Audit unavailable");
        return original.apply(this, args);
      });
    const response = await request("PUT", url, { open: true, revision: 0 });
    insert.mockRestore();
    expect(response.statusCode).toBe(500);
    expect((await request("GET", url)).result).toEqual({
      grantCode: "woodland",
      open: false,
      revision: 0,
    });
    expect(await db.collection("grant_settings").countDocuments()).toBe(0);
  });
});
