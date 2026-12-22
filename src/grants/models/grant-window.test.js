import { describe, expect, it } from "vitest";
import {
  cleanWindowName,
  newWindowId,
  parseInstant,
  validateNewWindow,
  windowStatus,
} from "./grant-window.js";
import { GrantSettings } from "./grant-settings.js";

const at = (iso) => new Date(iso);
const existing = [
  {
    id: "b7c1",
    name: "Round 2 applications",
    opensAt: at("2027-02-01T09:00:00Z"),
    closesAt: at("2027-05-01T00:00:00Z"),
  },
];
const valid = {
  name: "Round 3",
  opensAt: "2027-07-01T08:00:00Z",
  closesAt: "2027-08-01T08:00:00Z",
};
const refusalOf = (candidate, windows = existing) => {
  try {
    validateNewWindow(candidate, windows);
  } catch (error) {
    expect(error.output.statusCode).toBe(400);
    expect(error.output.payload.errorCode).toBe(
      "GRANT_WINDOW_VALIDATION_FAILED",
    );
    return error.output.payload.details;
  }
  throw new Error("expected a refusal");
};

describe("window names", () => {
  it.each([
    ["  Round   3  ", "Round 3"],
    ["\u00a0Round\n3\t", "Round 3"],
    ["Round 3 – Ceredigion & Powys (O'Brien's scheme)", undefined],
    ["Cafe\u0301", "Caf\u00e9"],
  ])("cleans %j", (name, expected) => {
    expect(cleanWindowName(name)).toBe(expected ?? name);
  });

  it("keeps the admin's capitals and allows the same name as another window", () => {
    const sameName = validateNewWindow(
      { ...valid, name: "Round 2 applications" },
      existing,
    );
    expect(sameName.name).toBe("Round 2 applications");
    const otherCase = validateNewWindow(
      { ...valid, name: "ROUND 2 applications" },
      existing,
    );
    expect(otherCase.name).toBe("ROUND 2 applications");
  });

  it.each([undefined, null, "", "   ", "\u00a0\n"])(
    "requires a name (%j)",
    (name) => {
      expect(refusalOf({ ...valid, name })).toEqual({
        name: ["NAME_REQUIRED"],
      });
    },
  );

  it("accepts 100 characters and refuses 101 after cleaning", () => {
    expect(
      validateNewWindow({ ...valid, name: `  ${"a".repeat(100)} ` }, []).name,
    ).toHaveLength(100);
    expect(refusalOf({ ...valid, name: "a".repeat(101) })).toEqual({
      name: ["NAME_TOO_LONG"],
    });
  });

  it("counts characters, not UTF-16 units", () => {
    expect(() =>
      validateNewWindow({ ...valid, name: "😀".repeat(100) }, []),
    ).not.toThrow();
  });

  it.each(["Round\u00003", "Round\u00073", "Round\u007f3"])(
    "refuses control characters in %j",
    (name) => {
      expect(refusalOf({ ...valid, name })).toEqual({
        name: ["NAME_INVALID_CHARACTERS"],
      });
    },
  );
});

describe("window dates", () => {
  it.each([
    ["2028-02-29T00:00:00Z", "2028-02-29T00:00:00.000Z"],
    ["2027-03-28T01:30:00Z", "2027-03-28T01:30:00.000Z"],
    ["2027-07-01T23:45:00.000Z", "2027-07-01T23:45:00.000Z"],
    ["2027-07-01T09:10:00Z", "2027-07-01T09:10:00.000Z"],
  ])("accepts %s", (value, expected) => {
    expect(parseInstant(value).toISOString()).toBe(expected);
  });

  it.each([
    "2027-02-29T09:00:00Z",
    "2027-09-01T24:00:00Z",
    "2027-09-01T09:00:30Z",
    "2027-09-01T09:00:00+01:00",
    "2027-09-01T09:00",
    "01/09/27",
    "2027-13-01T09:00:00Z",
    "not a date",
  ])("does not accept %s", (value) => {
    expect(parseInstant(value)).toBeNull();
  });

  it("reports missing and unreadable dates with their own codes", () => {
    expect(
      refusalOf({ ...valid, opensAt: undefined, closesAt: "01/09/27" }),
    ).toEqual({
      opensAt: ["OPENS_AT_REQUIRED"],
      closesAt: ["CLOSES_AT_INVALID"],
    });
    expect(refusalOf({ ...valid, opensAt: "", closesAt: null })).toEqual({
      opensAt: ["OPENS_AT_REQUIRED"],
      closesAt: ["CLOSES_AT_REQUIRED"],
    });
  });

  it.each(["2027-07-01T08:00:00Z", "2027-06-30T08:00:00Z"])(
    "refuses a closing time at or before the opening time (%s)",
    (closesAt) => {
      expect(refusalOf({ ...valid, closesAt })).toEqual({
        closesAt: ["CLOSES_AT_NOT_AFTER_OPENS_AT"],
      });
    },
  );

  it("reports every problem at once", () => {
    expect(refusalOf({ name: " ", opensAt: "x", closesAt: undefined })).toEqual(
      {
        name: ["NAME_REQUIRED"],
        opensAt: ["OPENS_AT_INVALID"],
        closesAt: ["CLOSES_AT_REQUIRED"],
      },
    );
  });

  it("accepts past dates", () => {
    expect(() =>
      validateNewWindow(
        {
          name: "Old",
          opensAt: "2020-01-01T00:00:00Z",
          closesAt: "2020-02-01T00:00:00Z",
        },
        [],
      ),
    ).not.toThrow();
  });
});

describe("window overlaps", () => {
  const overlapOf = (opensAt, closesAt) =>
    refusalOf({ ...valid, opensAt, closesAt }).overlaps;

  it("names a window the new one opens inside", () => {
    expect(overlapOf("2027-04-15T08:00:00Z", "2027-06-01T08:00:00Z")).toEqual([
      {
        windowId: "b7c1",
        name: "Round 2 applications",
        opensAt: "2027-02-01T09:00:00.000Z",
        closesAt: "2027-05-01T00:00:00.000Z",
        overlap: "OPENS_INSIDE",
      },
    ]);
  });

  it("names a window the new one closes inside", () => {
    expect(
      overlapOf("2027-01-01T00:00:00Z", "2027-02-16T00:00:00Z")[0].overlap,
    ).toBe("CLOSES_INSIDE");
  });

  it("names a window the new one covers", () => {
    expect(
      overlapOf("2027-01-01T00:00:00Z", "2027-06-01T00:00:00Z")[0].overlap,
    ).toBe("COVERS");
  });

  it("treats an identical window as opening inside", () => {
    expect(
      overlapOf("2027-02-01T09:00:00Z", "2027-05-01T00:00:00Z")[0].overlap,
    ).toBe("OPENS_INSIDE");
  });

  it("allows windows that touch at either end", () => {
    expect(() =>
      validateNewWindow(
        {
          ...valid,
          opensAt: "2027-05-01T00:00:00Z",
          closesAt: "2027-06-01T00:00:00Z",
        },
        existing,
      ),
    ).not.toThrow();
    expect(() =>
      validateNewWindow(
        {
          ...valid,
          opensAt: "2027-01-01T00:00:00Z",
          closesAt: "2027-02-01T09:00:00Z",
        },
        existing,
      ),
    ).not.toThrow();
  });

  it("compares real time across a clock change", () => {
    const closing = [
      {
        id: "aaaa",
        name: "Autumn",
        opensAt: at("2027-10-01T00:00:00Z"),
        closesAt: at("2027-10-30T23:45:00Z"),
      },
    ];
    expect(() =>
      validateNewWindow(
        {
          ...valid,
          opensAt: "2027-10-31T02:00:00Z",
          closesAt: "2027-12-01T00:00:00Z",
        },
        closing,
      ),
    ).not.toThrow();
  });

  it("reports every window overlapped", () => {
    const two = [
      ...existing,
      {
        id: "c2d3",
        name: "Round 4",
        opensAt: at("2027-06-01T00:00:00Z"),
        closesAt: at("2027-07-01T00:00:00Z"),
      },
    ];
    expect(
      refusalOf(
        {
          ...valid,
          opensAt: "2027-01-01T00:00:00Z",
          closesAt: "2027-09-01T00:00:00Z",
        },
        two,
      ).overlaps.map(({ windowId }) => windowId),
    ).toEqual(["b7c1", "c2d3"]);
  });
});

describe("window status and ids", () => {
  const window = {
    opensAt: at("2027-02-01T09:00:00Z"),
    closesAt: at("2027-05-01T00:00:00Z"),
  };
  it.each([
    ["2027-01-31T23:59:59Z", "upcoming"],
    ["2027-02-01T09:00:00Z", "open"],
    ["2027-04-30T23:59:59Z", "open"],
    ["2027-05-01T00:00:00Z", "ended"],
  ])("at %s the window is %s", (now, status) => {
    expect(windowStatus(window, at(now))).toBe(status);
  });

  it("makes a new random id each time, so a removed window's id is not reused", () => {
    const ids = new Set(Array.from({ length: 1000 }, () => newWindowId()));
    expect(ids.size).toBe(1000);
    expect([...ids][0]).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("settings with windows", () => {
  it("adds a window, keeps them in opening order and answers with status", () => {
    const settings = GrantSettings.closed("woodland");
    settings.addWindow({
      name: "Later",
      opensAt: "2099-03-01T00:00:00Z",
      closesAt: "2099-04-01T00:00:00Z",
    });
    settings.addWindow({
      name: "Earlier",
      opensAt: "2099-01-01T00:00:00Z",
      closesAt: "2099-02-01T00:00:00Z",
    });
    const { windows } = settings.toRepresentation(at("2098-12-01T00:00:00Z"));
    expect(windows.map(({ name }) => name)).toEqual(["Earlier", "Later"]);
    expect(windows[0]).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      name: "Earlier",
      opensAt: "2099-01-01T00:00:00.000Z",
      closesAt: "2099-02-01T00:00:00.000Z",
      status: "upcoming",
    });
  });

  it("does not store status", () => {
    const settings = GrantSettings.closed("woodland");
    settings.addWindow(valid);
    expect(Object.keys(settings.toDocument().windows[0]).sort()).toEqual([
      "closesAt",
      "id",
      "name",
      "opensAt",
    ]);
  });

  it("keeps nothing when a window is refused", () => {
    const settings = GrantSettings.closed("woodland");
    expect(() => settings.addWindow({ ...valid, name: "" })).toThrow();
    expect(settings.windows).toEqual([]);
  });

  it.each([
    [{ windows: "none" }],
    [{ windows: [null] }],
    [{ windows: [{ id: "a", name: "x", opensAt: "2027-01-01" }] }],
  ])("rejects malformed stored windows %j", (extra) => {
    expect(() =>
      GrantSettings.fromDocument({
        grantCode: "woodland",
        open: true,
        ...extra,
      }),
    ).toThrow(expect.objectContaining({ isBoom: true }));
  });
});
