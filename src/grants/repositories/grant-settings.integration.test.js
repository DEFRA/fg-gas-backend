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
const windowsUrl = "/grant-admin/grants/woodland/windows";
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
  const { addGrantWindowRoute } =
    await import("../../grant-admin/routes/add-grant-window.route.js");
  const { getGrantWindowRoute } =
    await import("../../grant-admin/routes/get-grant-window.route.js");
  const { changeGrantWindowRoute } =
    await import("../../grant-admin/routes/change-grant-window.route.js");
  const { removeGrantWindowRoute } =
    await import("../../grant-admin/routes/remove-grant-window.route.js");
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
    addGrantWindowRoute,
    getGrantWindowRoute,
    changeGrantWindowRoute,
    removeGrantWindowRoute,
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
      windows: [],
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
      windows: [],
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
      windows: [],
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
        current: {
          grantCode: "woodland",
          open: true,
          revision: 1,
          windows: [],
        },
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

  it("lists every window earliest first with the status it has now, whatever order they were stored in", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2027-03-01T12:00:00Z"),
    });
    try {
      const stored = (id, opensAt, closesAt) => ({
        id,
        name: `Window ${id}`,
        opensAt: new Date(opensAt),
        closesAt: new Date(closesAt),
      });
      await up(db);
      await db.collection("grant_settings").insertOne({
        grantCode: "woodland",
        open: true,
        revision: 7,
        windows: [
          stored("late", "2027-06-01T08:00:00Z", "2027-09-30T23:00:00Z"),
          stored("now", "2027-02-01T09:00:00Z", "2027-05-01T00:00:00Z"),
          stored("past", "2026-06-01T08:00:00Z", "2026-09-01T00:00:00Z"),
        ],
      });
      const response = await request("GET", url);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.result.revision).toBe(7);
      expect(
        response.result.windows.map(({ id, status }) => [id, status]),
      ).toEqual([
        ["past", "ended"],
        ["now", "open"],
        ["late", "upcoming"],
      ]);
      expect(response.result.windows[0]).toEqual({
        id: "past",
        name: "Window past",
        opensAt: "2026-06-01T08:00:00.000Z",
        closesAt: "2026-09-01T00:00:00.000Z",
        status: "ended",
      });
    } finally {
      vi.useRealTimers();
    }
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
      windows: [],
    });
    expect(await db.collection("grant_settings").countDocuments()).toBe(0);
  });

  describe("adding windows", () => {
    const round = (name, opensAt, closesAt, revision) => ({
      name,
      opensAt,
      closesAt,
      revision,
    });
    const addWindow = (body) => request("POST", windowsUrl, body);
    const auditsFor = (action) =>
      db
        .collection("outbox")
        .find({ "event.audit.entities.action": action })
        .toArray();
    const first = round(
      "Round 1",
      "2099-01-01T00:00:00Z",
      "2099-02-01T00:00:00Z",
      0,
    );

    beforeEach(async () => {
      ({ up } =
        await import("../../../migrations/20261023120000-add-grant-settings-index.js"));
      await up(db);
    });

    it("saves the window, answers 201 and moves the revision on", async () => {
      const response = await addWindow(first);
      expect(response.statusCode).toBe(201);
      expect(response.result).toMatchObject({
        grantCode: "woodland",
        open: false,
        revision: 1,
        windows: [
          {
            name: "Round 1",
            opensAt: "2099-01-01T00:00:00.000Z",
            closesAt: "2099-02-01T00:00:00.000Z",
            status: "upcoming",
          },
        ],
      });
      expect((await request("GET", url)).result).toEqual(response.result);
      const stored = await db
        .collection("grant_settings")
        .findOne({ grantCode: "woodland" });
      expect(stored.windows[0].opensAt).toBeInstanceOf(Date);
      expect(stored.windows[0]).not.toHaveProperty("status");
      const audits = await auditsFor("ADD_GRANT_WINDOW");
      expect(audits).toHaveLength(1);
      expect(audits[0].event.audit).toMatchObject({
        status: "success",
        details: {
          windowId: response.result.windows[0].id,
          oldSettings: { revision: 0, windows: [] },
          newSettings: { revision: 1 },
        },
      });
    });

    it("keeps the windows when the status or allow list is saved", async () => {
      await addWindow(first);
      await request("PUT", url, { open: true, revision: 1 });
      await request("PUT", allowListUrl, {
        sbi: "900000002",
        crn: "",
        revision: 2,
      });
      const { result } = await request("GET", url);
      expect(result).toMatchObject({ open: true, revision: 3 });
      expect(result.windows).toHaveLength(1);
    });

    it("refuses a stale revision, keeping the settings and recording only the refusal", async () => {
      await addWindow(first);
      const stale = await addWindow(
        round("Round 2", "2099-03-01T00:00:00Z", "2099-04-01T00:00:00Z", 0),
      );
      expect(stale.statusCode).toBe(409);
      expect(stale.result.errorCode).toBe("GRANT_SETTINGS_CHANGED");
      const { result } = await request("GET", url);
      expect(result.revision).toBe(1);
      expect(result.windows).toHaveLength(1);
      const audits = await auditsFor("ADD_GRANT_WINDOW");
      expect(audits.map(({ event }) => event.audit.status).sort()).toEqual([
        "failure",
        "success",
      ]);
    });

    it("lets only one of two overlapping windows saved at the same moment win", async () => {
      const [one, other] = await Promise.all([
        addWindow(
          round("Admin one", "2099-01-01T00:00:00Z", "2099-03-01T00:00:00Z", 0),
        ),
        addWindow(
          round("Admin two", "2099-02-01T00:00:00Z", "2099-04-01T00:00:00Z", 0),
        ),
      ]);
      expect([one.statusCode, other.statusCode].sort()).toEqual([201, 409]);
      const { result } = await request("GET", url);
      expect(result.windows).toHaveLength(1);
      expect(result.revision).toBe(1);
      const loser = one.statusCode === 409 ? one : other;
      expect(loser.result.errorCode).toBe("GRANT_SETTINGS_CHANGED");

      const retry = await addWindow(
        round(
          "Admin two",
          loser === one ? "2099-01-01T00:00:00Z" : "2099-02-01T00:00:00Z",
          loser === one ? "2099-03-01T00:00:00Z" : "2099-04-01T00:00:00Z",
          1,
        ),
      );
      expect(retry.statusCode).toBe(400);
      expect(retry.result.errorCode).toBe("GRANT_WINDOW_VALIDATION_FAILED");
      expect(retry.result.details.overlaps).toHaveLength(1);
    });

    it("refuses a window that breaks a rule, with every problem, and saves nothing", async () => {
      const refused = await addWindow(
        round("  ", "2099-01-01T00:00:00Z", "2098-01-01T00:00:00Z", 0),
      );
      expect(refused.statusCode).toBe(400);
      expect(refused.result).toMatchObject({
        errorCode: "GRANT_WINDOW_VALIDATION_FAILED",
        details: {
          name: ["NAME_REQUIRED"],
          closesAt: ["CLOSES_AT_NOT_AFTER_OPENS_AT"],
        },
      });
      expect(await db.collection("grant_settings").countDocuments()).toBe(0);
      const audits = await auditsFor("ADD_GRANT_WINDOW");
      expect(audits).toHaveLength(1);
      expect(audits[0].event.audit).toMatchObject({
        status: "failure",
        details: { errorCode: "GRANT_WINDOW_VALIDATION_FAILED" },
      });
    });

    it("checks the revision before any other rule", async () => {
      await addWindow(first);
      const stale = await addWindow(round("", "", "", 0));
      expect(stale.statusCode).toBe(409);
    });

    it("checks access before the revision", async () => {
      const { findCwUserRoles } =
        await import("../../grant-admin/repositories/cw-users.repository.js");
      findCwUserRoles.mockResolvedValueOnce({ roles: ["ROLE_OTHER_ADMIN"] });
      await addWindow(first);
      const denied = await (async () => {
        findCwUserRoles.mockResolvedValueOnce({ roles: ["ROLE_OTHER_ADMIN"] });
        return addWindow({ ...first, revision: 99 });
      })();
      expect(denied.statusCode).toBe(403);
    });

    it.each([
      ["no revision", { ...first, revision: undefined }],
      ["a text revision", { ...first, revision: "0" }],
      ["a fractional revision", { ...first, revision: 0.5 }],
      ["an unknown field", { ...first, extra: true }],
      ["a numeric name", { ...first, name: 7 }],
    ])("answers 400 with no errorCode for %s", async (_, body) => {
      const response = await addWindow(body);
      expect(response.statusCode).toBe(400);
      expect(response.result.errorCode).toBeUndefined();
      expect(await db.collection("grant_settings").countDocuments()).toBe(0);
    });

    it("answers 400 for an empty name or a missing date, saving nothing", async () => {
      const response = await addWindow({ revision: 0, name: "" });
      expect(response.statusCode).toBe(400);
      expect(response.result.details).toEqual({
        name: ["NAME_REQUIRED"],
        opensAt: ["OPENS_AT_REQUIRED"],
        closesAt: ["CLOSES_AT_REQUIRED"],
      });
    });

    it("keeps nothing when the audit insert fails", async () => {
      const original = Collection.prototype.insertMany;
      const insert = vi
        .spyOn(Collection.prototype, "insertMany")
        .mockImplementation(function (...args) {
          if (this.collectionName === "outbox")
            throw new Error("Audit unavailable");
          return original.apply(this, args);
        });
      const response = await addWindow(first);
      insert.mockRestore();
      expect(response.statusCode).toBe(500);
      expect(await db.collection("grant_settings").countDocuments()).toBe(0);
      expect((await request("GET", url)).result).toMatchObject({
        revision: 0,
        windows: [],
      });
    });

    it("does not change the revision when only viewing", async () => {
      await addWindow(first);
      await request("GET", url);
      await request("GET", allowListUrl);
      expect((await request("GET", url)).result.revision).toBe(1);
    });

    it("saves an unescaped name as plain text", async () => {
      const name = "<script>alert(1)</script>";
      const response = await addWindow({ ...first, name });
      expect(response.result.windows[0].name).toBe(name);
    });
  });

  describe("removing windows", () => {
    const addWindow = (name, opensAt, closesAt, revision) =>
      request("POST", windowsUrl, { name, opensAt, closesAt, revision });
    const windowUrl = (id) => `${windowsUrl}/${id}`;
    const remove = (id, revision) =>
      request("POST", `${windowUrl(id)}/remove`, { revision });
    const auditsFor = (action) =>
      db
        .collection("outbox")
        .find({ "event.audit.entities.action": action })
        .toArray();
    const windowIds = async () =>
      (await request("GET", url)).result.windows.map(({ id }) => id);
    const past = ["2020-01-01T00:00:00Z", "2020-02-01T00:00:00Z"];
    const current = ["2020-03-01T00:00:00Z", "2099-03-01T00:00:00Z"];
    const upcoming = ["2099-04-01T00:00:00Z", "2099-05-01T00:00:00Z"];

    beforeEach(async () => {
      ({ up } =
        await import("../../../migrations/20261023120000-add-grant-settings-index.js"));
      await up(db);
      await addWindow("Ended", ...past, 0);
      await addWindow("Open", ...current, 1);
      await addWindow("Upcoming", ...upcoming, 2);
    });

    it("shows one window with the revision, and changes nothing", async () => {
      const [, openId] = await windowIds();
      const response = await request("GET", windowUrl(openId));
      expect(response.statusCode).toBe(200);
      expect(response.result).toEqual({
        revision: 3,
        window: {
          id: openId,
          name: "Open",
          opensAt: "2020-03-01T00:00:00.000Z",
          closesAt: "2099-03-01T00:00:00.000Z",
          status: "open",
        },
      });
      expect((await request("GET", url)).result.revision).toBe(3);
      expect(await auditsFor("VIEW_GRANT_WINDOW")).toHaveLength(1);
    });

    it("answers 404 for a window that does not exist", async () => {
      const response = await request("GET", windowUrl("ffff"));
      expect(response.statusCode).toBe(404);
      expect(response.result.errorCode).toBeUndefined();
    });

    it.each([
      ["ended", 0],
      ["open", 1],
      ["upcoming", 2],
    ])("removes a window that is %s", async (status, index) => {
      const ids = await windowIds();
      const response = await remove(ids[index], 3);
      expect(response.statusCode).toBe(200);
      expect(response.result.revision).toBe(4);
      expect(response.result.windows.map(({ id }) => id)).toEqual(
        ids.filter((id) => id !== ids[index]),
      );
      expect(await windowIds()).toEqual(
        response.result.windows.map(({ id }) => id),
      );
      const [audit] = await auditsFor("REMOVE_GRANT_WINDOW");
      expect(audit.event.audit).toMatchObject({
        status: "success",
        details: {
          windowId: ids[index],
          removedWindow: { id: ids[index], status },
          oldSettings: { revision: 3 },
          newSettings: { revision: 4 },
        },
      });
    });

    it("keeps the other windows, the status and the allow list", async () => {
      await request("PUT", url, { open: true, revision: 3 });
      const [first] = await windowIds();
      await remove(first, 4);
      const { result } = await request("GET", url);
      expect(result).toMatchObject({ open: true, revision: 5 });
      expect(result.windows).toHaveLength(2);
    });

    it("refuses a stale revision, removing nothing and keeping the revision", async () => {
      const [first] = await windowIds();
      const response = await remove(first, 2);
      expect(response.statusCode).toBe(409);
      expect(response.result.errorCode).toBe("GRANT_SETTINGS_CHANGED");
      const { result } = await request("GET", url);
      expect(result.revision).toBe(3);
      expect(result.windows).toHaveLength(3);
      const audits = await auditsFor("REMOVE_GRANT_WINDOW");
      expect(audits.map(({ event }) => event.audit.status)).toEqual([
        "failure",
      ]);
    });

    it("answers 409 when the window was already removed by someone else", async () => {
      const [first] = await windowIds();
      expect((await remove(first, 3)).statusCode).toBe(200);
      const again = await remove(first, 3);
      expect(again.statusCode).toBe(409);
      expect(again.result.errorCode).toBe("GRANT_SETTINGS_CHANGED");
      expect((await request("GET", url)).result.revision).toBe(4);
    });

    it("answers 409 when any other change was made since the page opened", async () => {
      const [first] = await windowIds();
      await request("PUT", url, { open: true, revision: 3 });
      expect((await remove(first, 3)).statusCode).toBe(409);
      expect(await windowIds()).toHaveLength(3);
    });

    it("lets only one of two removals at the same revision through", async () => {
      const [first, second] = await windowIds();
      const results = await Promise.all([remove(first, 3), remove(second, 3)]);
      expect(results.map(({ statusCode }) => statusCode).sort()).toEqual([
        200, 409,
      ]);
      expect(await windowIds()).toHaveLength(2);
    });

    it("answers 404 for a window that never existed, at the current revision", async () => {
      const response = await remove("ffff", 3);
      expect(response.statusCode).toBe(404);
      expect(response.result.errorCode).toBeUndefined();
      expect((await request("GET", url)).result.revision).toBe(3);
    });

    it("checks the revision before whether the window exists", async () => {
      expect((await remove("ffff", 0)).statusCode).toBe(409);
    });

    it("checks access before the revision, for the view and the removal", async () => {
      const { findCwUserRoles } =
        await import("../../grant-admin/repositories/cw-users.repository.js");
      const [first] = await windowIds();
      findCwUserRoles.mockResolvedValueOnce({ roles: ["ROLE_OTHER_ADMIN"] });
      expect((await remove(first, 99)).statusCode).toBe(403);
      findCwUserRoles.mockResolvedValueOnce({ roles: ["ROLE_OTHER_ADMIN"] });
      expect((await request("GET", windowUrl(first))).statusCode).toBe(403);
      expect(await windowIds()).toHaveLength(3);
    });

    it.each([
      ["no revision", {}],
      ["a text revision", { revision: "3" }],
      ["a fractional revision", { revision: 3.5 }],
      ["an unknown field", { revision: 3, extra: true }],
    ])("answers 400 with no errorCode for %s", async (_, body) => {
      const [first] = await windowIds();
      const response = await request(
        "POST",
        `${windowUrl(first)}/remove`,
        body,
      );
      expect(response.statusCode).toBe(400);
      expect(response.result.errorCode).toBeUndefined();
      expect(await windowIds()).toHaveLength(3);
    });

    it("keeps everything when the audit insert fails", async () => {
      const [first] = await windowIds();
      const original = Collection.prototype.insertMany;
      const insert = vi
        .spyOn(Collection.prototype, "insertMany")
        .mockImplementation(function (...args) {
          if (this.collectionName === "outbox")
            throw new Error("Audit unavailable");
          return original.apply(this, args);
        });
      const response = await remove(first, 3);
      insert.mockRestore();
      expect(response.statusCode).toBe(500);
      const { result } = await request("GET", url);
      expect(result.revision).toBe(3);
      expect(result.windows).toHaveLength(3);
    });
  });

  describe("saving the availability of a grant with windows", () => {
    const ended = {
      name: "Ended",
      opensAt: "2020-01-01T00:00:00Z",
      closesAt: "2020-02-01T00:00:00Z",
    };
    const upcoming = {
      name: "Upcoming",
      opensAt: "2099-04-01T00:00:00Z",
      closesAt: "2099-05-01T00:00:00Z",
    };
    const later = {
      name: "Later",
      opensAt: "2099-06-01T00:00:00Z",
      closesAt: "2099-07-01T00:00:00Z",
    };
    const loadedAt = 2;
    const addWindow = (window, revision) =>
      request("POST", windowsUrl, { ...window, revision });
    const idOf = async (name) =>
      (await request("GET", url)).result.windows.find((w) => w.name === name)
        .id;
    const denyAccessOnce = async () => {
      const { findCwUserRoles } =
        await import("../../grant-admin/repositories/cw-users.repository.js");
      findCwUserRoles.mockResolvedValueOnce({ roles: ["ROLE_OTHER_ADMIN"] });
    };

    beforeEach(async () => {
      ({ up } =
        await import("../../../migrations/20261023120000-add-grant-settings-index.js"));
      await up(db);
      await addWindow(ended, 0);
      await addWindow(upcoming, 1);
    });

    it.each([true, false])(
      "changes only the status to open=%s, leaving every window exactly as it was",
      async (open) => {
        await request("PUT", url, { open: !open, revision: loadedAt });
        const before = (await request("GET", url)).result;
        const response = await request("PUT", url, {
          open,
          revision: loadedAt + 1,
        });
        expect(response.statusCode).toBe(200);
        expect(response.result).toEqual({
          ...before,
          open,
          revision: loadedAt + 2,
        });
        expect((await request("GET", url)).result).toEqual(response.result);
      },
    );

    it("audits the old and new status and revision", async () => {
      await request("PUT", url, { open: true, revision: loadedAt });
      await request("PUT", url, { open: false, revision: loadedAt + 1 });
      const audit = await db.collection("outbox").findOne({
        "event.audit.entities.action": "SAVE_GRANT_SETTINGS",
        "event.audit.details.newSettings.revision": loadedAt + 2,
      });
      expect(audit.event.audit).toMatchObject({
        status: "success",
        details: {
          oldSettings: { open: true, revision: loadedAt + 1 },
          newSettings: { open: false, revision: loadedAt + 2 },
        },
      });
      expect(audit.event.audit.details.newSettings.windows).toHaveLength(2);
    });

    it("checks access before the revision", async () => {
      await denyAccessOnce();
      const response = await request("PUT", url, { open: true, revision: 99 });
      expect(response.statusCode).toBe(403);
      expect((await request("GET", url)).result.revision).toBe(loadedAt);
    });

    it("checks the request shape before access", async () => {
      await denyAccessOnce();
      const response = await request("PUT", url, {
        open: "yes",
        revision: loadedAt,
      });
      expect(response.statusCode).toBe(400);
      // The queued denial was never used, so the next call meets it.
      expect((await request("GET", url)).statusCode).toBe(403);
      expect(
        await db
          .collection("grant_settings")
          .findOne({ grantCode: "woodland" }),
      ).toMatchObject({ revision: loadedAt });
    });

    it.each([
      ["added", 201, () => addWindow(later, loadedAt)],
      [
        "changed",
        200,
        async () =>
          request("PUT", `${windowsUrl}/${await idOf("Upcoming")}`, {
            ...upcoming,
            name: "Upcoming changed",
            revision: loadedAt,
          }),
      ],
      [
        "removed",
        200,
        async () =>
          request("POST", `${windowsUrl}/${await idOf("Upcoming")}/remove`, {
            revision: loadedAt,
          }),
      ],
    ])(
      "refuses a status saved at the old revision after a window was %s",
      async (_change, changeStatusCode, changeWindows) => {
        expect((await changeWindows()).statusCode).toBe(changeStatusCode);
        const before = (await request("GET", url)).result;
        const response = await request("PUT", url, {
          open: true,
          revision: loadedAt,
        });
        expect(response.statusCode).toBe(409);
        expect(response.result.errorCode).toBe("GRANT_SETTINGS_CHANGED");
        expect((await request("GET", url)).result).toEqual(before);
      },
    );
  });

  describe("changing windows", () => {
    const addWindow = (name, opensAt, closesAt, revision) =>
      request("POST", windowsUrl, { name, opensAt, closesAt, revision });
    const windowUrl = (id) => `${windowsUrl}/${id}`;
    const change = (id, body) => request("PUT", windowUrl(id), body);
    const auditsFor = (action) =>
      db
        .collection("outbox")
        .find({ "event.audit.entities.action": action })
        .toArray();
    const windows = async () => (await request("GET", url)).result.windows;
    const idOf = async (name) =>
      (await windows()).find((window) => window.name === name).id;
    const ended = ["2020-01-01T00:00:00Z", "2020-02-01T00:00:00Z"];
    const open = ["2020-03-01T00:00:00Z", "2099-03-01T00:00:00Z"];
    const upcoming = ["2099-04-01T00:00:00Z", "2099-05-01T00:00:00Z"];
    const edit = (name, [opensAt, closesAt], revision) => ({
      name,
      opensAt,
      closesAt,
      revision,
    });

    beforeEach(async () => {
      ({ up } =
        await import("../../../migrations/20261023120000-add-grant-settings-index.js"));
      await up(db);
      await addWindow("Ended", ...ended, 0);
      await addWindow("Open", ...open, 1);
      await addWindow("Upcoming", ...upcoming, 2);
    });

    it.each([["Ended"], ["Open"], ["Upcoming"]])(
      "changes the %s window, moves the revision on and audits it",
      async (name) => {
        const id = await idOf(name);
        const before = (await windows()).find((window) => window.id === id);
        const response = await change(id, {
          ...edit(`${name} changed`, [
            before.opensAt.replace(".000Z", "Z"),
            before.closesAt.replace(".000Z", "Z"),
          ]),
          revision: 3,
        });
        expect(response.statusCode).toBe(200);
        expect(response.result.revision).toBe(4);
        expect(response.result.windows).toHaveLength(3);
        expect(response.result.windows.find((w) => w.id === id).name).toBe(
          `${name} changed`,
        );
        expect((await request("GET", url)).result).toEqual(response.result);
        const audits = await auditsFor("CHANGE_GRANT_WINDOW");
        expect(audits).toHaveLength(1);
        expect(audits[0].event.audit).toMatchObject({
          status: "success",
          details: {
            windowId: id,
            oldWindow: { name },
            newWindow: { name: `${name} changed` },
            oldSettings: { revision: 3 },
            newSettings: { revision: 4 },
          },
        });
      },
    );

    it("extends an ended window so it becomes open", async () => {
      await request("POST", `${windowUrl(await idOf("Open"))}/remove`, {
        revision: 3,
      });
      const id = await idOf("Ended");
      const response = await change(
        id,
        edit("Ended", [ended[0], "2099-03-01T00:00:00Z"], 4),
      );
      expect(response.statusCode).toBe(200);
      expect(response.result.windows.find((w) => w.id === id).status).toBe(
        "open",
      );
    });

    it("leaves the window out of its own overlap check but not the others", async () => {
      const id = await idOf("Upcoming");
      const own = await change(id, {
        name: "Upcoming",
        opensAt: "2099-04-10T00:00:00Z",
        closesAt: "2099-05-10T00:00:00Z",
        revision: 3,
      });
      expect(own.statusCode).toBe(200);
      const overlap = await change(id, {
        name: "Upcoming",
        opensAt: "2099-02-01T00:00:00Z",
        closesAt: "2099-03-15T00:00:00Z",
        revision: 4,
      });
      expect(overlap.statusCode).toBe(400);
      expect(overlap.result.errorCode).toBe("GRANT_WINDOW_VALIDATION_FAILED");
      expect(overlap.result.details.overlaps).toHaveLength(1);
      expect((await request("GET", url)).result.revision).toBe(4);
    });

    it("refuses a window that breaks a rule, saving nothing and auditing the refusal", async () => {
      const id = await idOf("Open");
      const refused = await change(id, edit("  ", open, 3));
      expect(refused.statusCode).toBe(400);
      expect(refused.result.details).toEqual({ name: ["NAME_REQUIRED"] });
      expect((await request("GET", url)).result.revision).toBe(3);
      const audits = await auditsFor("CHANGE_GRANT_WINDOW");
      expect(audits).toHaveLength(1);
      expect(audits[0].event.audit).toMatchObject({
        status: "failure",
        details: { errorCode: "GRANT_WINDOW_VALIDATION_FAILED" },
      });
    });

    it("refuses a stale revision, changing nothing", async () => {
      const id = await idOf("Open");
      const stale = await change(id, edit("Late", open, 2));
      expect(stale.statusCode).toBe(409);
      expect(stale.result.errorCode).toBe("GRANT_SETTINGS_CHANGED");
      expect(await idOf("Open")).toBe(id);
      expect((await request("GET", url)).result.revision).toBe(3);
    });

    it("answers 409 for a window someone else removed, as the revision moved on", async () => {
      const id = await idOf("Open");
      await request("POST", `${windowUrl(id)}/remove`, { revision: 3 });
      const response = await change(id, edit("Open", open, 3));
      expect(response.statusCode).toBe(409);
    });

    it("lets only one of two changes at the same revision through", async () => {
      const [one, other] = await Promise.all([
        change(await idOf("Ended"), edit("One", ended, 3)),
        change(await idOf("Upcoming"), edit("Two", upcoming, 3)),
      ]);
      expect([one.statusCode, other.statusCode].sort()).toEqual([200, 409]);
      expect((await request("GET", url)).result.revision).toBe(4);
    });

    it("answers 404 for a window that never existed, at the current revision", async () => {
      const response = await change("ffff", edit("Nope", open, 3));
      expect(response.statusCode).toBe(404);
      expect(response.result.errorCode).toBeUndefined();
    });

    it("checks the revision before any other rule", async () => {
      const response = await change(await idOf("Open"), edit("", ["", ""], 2));
      expect(response.statusCode).toBe(409);
    });

    it("checks access before the revision", async () => {
      const { findCwUserRoles } =
        await import("../../grant-admin/repositories/cw-users.repository.js");
      const id = await idOf("Open");
      findCwUserRoles.mockResolvedValueOnce({ roles: ["ROLE_OTHER_ADMIN"] });
      const denied = await change(id, edit("Open", open, 99));
      expect(denied.statusCode).toBe(403);
      expect(await idOf("Open")).toBe(id);
    });

    it.each([
      ["no revision", { ...edit("A", open), revision: undefined }],
      ["a text revision", edit("A", open, "3")],
      ["a fractional revision", edit("A", open, 0.5)],
      ["an unknown field", { ...edit("A", open, 3), extra: true }],
      ["a numeric name", { ...edit("A", open, 3), name: 7 }],
    ])("answers 400 with no errorCode for %s", async (_, body) => {
      const response = await change(await idOf("Open"), body);
      expect(response.statusCode).toBe(400);
      expect(response.result.errorCode).toBeUndefined();
      expect((await request("GET", url)).result.revision).toBe(3);
    });

    it("keeps everything when the audit insert fails", async () => {
      const id = await idOf("Open");
      const original = Collection.prototype.insertMany;
      const insert = vi
        .spyOn(Collection.prototype, "insertMany")
        .mockImplementation(function (...args) {
          if (this.collectionName === "outbox")
            throw new Error("Audit unavailable");
          return original.apply(this, args);
        });
      const response = await change(id, edit("Changed", open, 3));
      insert.mockRestore();
      expect(response.statusCode).toBe(500);
      const { result } = await request("GET", url);
      expect(result.revision).toBe(3);
      expect(result.windows.map(({ name }) => name)).toContain("Open");
    });
  });
});
