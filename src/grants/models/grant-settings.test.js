import { describe, expect, it } from "vitest";
import { GrantSettings, settingsChanged } from "./grant-settings.js";

describe("grant settings", () => {
  it("serialises a new grant as closed at revision 0", () => {
    expect(GrantSettings.closed("woodland").toDocument()).toEqual({
      grantCode: "woodland",
      open: false,
      revision: 0,
      windows: [],
    });
  });
  it.each([undefined, null, "true", 1])(
    "rejects invalid status %j without opening the grant",
    (open) => {
      const settings = GrantSettings.closed("woodland");
      expect(() => settings.setOpen(open)).toThrow();
      expect(settings.isOpen()).toBe(false);
    },
  );
  it.each([
    null,
    {},
    { grantCode: "woodland" },
    { grantCode: "", open: true },
    { grantCode: "woodland", open: "false" },
    { grantCode: "woodland", open: true, revision: -1 },
    { grantCode: "woodland", open: true, revision: 1.5 },
    { grantCode: "woodland", open: true, revision: "1" },
  ])("rejects malformed stored settings %j", (document) => {
    expect(() => GrantSettings.fromDocument(document)).toThrow(
      expect.objectContaining({
        output: expect.objectContaining({ statusCode: 500 }),
      }),
    );
  });
  it("hydrates only the grant settings from a persisted document", () => {
    const settings = GrantSettings.fromDocument({
      _id: "ignored",
      grantCode: "woodland",
      open: true,
    });
    expect(settings.isOpen()).toBe(true);
    expect(settings.toDocument()).toEqual({
      grantCode: "woodland",
      open: true,
      revision: 0,
      windows: [],
    });
  });

  it("keeps the stored revision", () => {
    const settings = GrantSettings.fromDocument({
      grantCode: "woodland",
      open: true,
      revision: 5,
    });
    expect(settings.revision).toBe(5);
    settings.advanceRevision();
    expect(settings.revision).toBe(6);
  });

  it("accepts only the current revision", () => {
    const settings = new GrantSettings({
      grantCode: "woodland",
      open: true,
      revision: 5,
    });
    expect(() => settings.checkRevision(5)).not.toThrow();
    expect(() => settings.checkRevision(4)).toThrow(
      expect.objectContaining({
        output: expect.objectContaining({
          statusCode: 409,
          payload: expect.objectContaining({
            errorCode: "GRANT_SETTINGS_CHANGED",
            details: {
              current: {
                grantCode: "woodland",
                open: true,
                revision: 5,
                windows: [],
              },
            },
          }),
        }),
      }),
    );
  });

  it("builds a conflict carrying the latest settings", () => {
    const error = settingsChanged(GrantSettings.closed("woodland"));
    expect(error.output.payload.details.current.revision).toBe(0);
  });

  describe("removing a window", () => {
    const stored = (id, opensAt, closesAt) => ({
      id,
      name: `Window ${id}`,
      opensAt: new Date(opensAt),
      closesAt: new Date(closesAt),
    });
    const settings = () =>
      new GrantSettings({
        grantCode: "woodland",
        open: true,
        windows: [
          stored("aaaa", "2020-01-01T00:00:00Z", "2020-02-01T00:00:00Z"),
          stored("bbbb", "2099-01-01T00:00:00Z", "2099-02-01T00:00:00Z"),
        ],
      });

    it("removes the window and hands it back", () => {
      const current = settings();
      expect(current.removeWindow("aaaa").id).toBe("aaaa");
      expect(current.windows.map(({ id }) => id)).toEqual(["bbbb"]);
    });

    it("refuses a window that is not there, changing nothing", () => {
      const current = settings();
      expect(() => current.removeWindow("cccc")).toThrow(
        expect.objectContaining({
          output: expect.objectContaining({ statusCode: 404 }),
          data: { auditCode: "GRANT_WINDOW_NOT_FOUND" },
        }),
      );
      expect(current.windows).toHaveLength(2);
    });

    it("describes one window with its status at the time given", () => {
      expect(
        settings().windowRepresentation(
          "bbbb",
          new Date("2099-01-15T00:00:00Z"),
        ),
      ).toEqual({
        id: "bbbb",
        name: "Window bbbb",
        opensAt: "2099-01-01T00:00:00.000Z",
        closesAt: "2099-02-01T00:00:00.000Z",
        status: "open",
      });
    });
  });

  describe("changing a window", () => {
    const stored = (id, opensAt, closesAt) => ({
      id,
      name: `Window ${id}`,
      opensAt: new Date(opensAt),
      closesAt: new Date(closesAt),
    });
    const settings = () =>
      new GrantSettings({
        grantCode: "woodland",
        open: true,
        windows: [
          stored("aaaa", "2020-01-01T00:00:00Z", "2020-02-01T00:00:00Z"),
          stored("bbbb", "2099-01-01T00:00:00Z", "2099-02-01T00:00:00Z"),
        ],
      });
    const change = (overrides) => ({
      name: "Renamed",
      opensAt: "2020-01-01T00:00:00Z",
      closesAt: "2020-02-01T00:00:00Z",
      ...overrides,
    });

    it("changes the window, keeping its id", () => {
      const current = settings();
      const changed = current.changeWindow("aaaa", change());
      expect(changed.id).toBe("aaaa");
      expect(current.windows[0]).toMatchObject({ id: "aaaa", name: "Renamed" });
    });

    it("leaves the window out of its own overlap check", () => {
      const current = settings();
      expect(() =>
        current.changeWindow(
          "aaaa",
          change({ closesAt: "2020-03-01T00:00:00Z" }),
        ),
      ).not.toThrow();
    });

    it("refuses an overlap with another window, changing nothing", () => {
      const current = settings();
      expect(() =>
        current.changeWindow(
          "aaaa",
          change({ closesAt: "2099-01-15T00:00:00Z" }),
        ),
      ).toThrow(
        expect.objectContaining({
          output: expect.objectContaining({
            payload: expect.objectContaining({
              errorCode: "GRANT_WINDOW_VALIDATION_FAILED",
            }),
          }),
        }),
      );
      expect(current.windows[0].name).toBe("Window aaaa");
    });

    it("keeps the windows in opening order", () => {
      const current = settings();
      current.changeWindow(
        "aaaa",
        change({
          opensAt: "2100-01-01T00:00:00Z",
          closesAt: "2100-02-01T00:00:00Z",
        }),
      );
      expect(current.windows.map(({ id }) => id)).toEqual(["bbbb", "aaaa"]);
    });

    it("refuses a window that is not there", () => {
      expect(() => settings().changeWindow("cccc", change())).toThrow(
        expect.objectContaining({
          output: expect.objectContaining({ statusCode: 404 }),
        }),
      );
    });
  });
});
