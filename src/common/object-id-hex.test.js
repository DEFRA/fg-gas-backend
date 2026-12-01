import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { OBJECT_ID_HEX } from "./object-id-hex.js";

describe("OBJECT_ID_HEX", () => {
  it.each(["665f1c2e9a1b2c3d4e5f6a7b", "665F1C2E9A1B2C3D4E5F6A7B"])(
    "accepts %s, which ObjectId parses",
    (value) => {
      expect(OBJECT_ID_HEX.test(value)).toBe(true);
      expect(() => ObjectId.createFromHexString(value)).not.toThrow();
    },
  );

  it.each([
    ["too short", "665f1c2e9a1b2c3d4e5f6a7"],
    ["too long", "665f1c2e9a1b2c3d4e5f6a7bc"],
    ["not hex", "665f1c2e9a1b2c3d4e5f6a7z"],
    ["a 12-character string ObjectId.isValid accepts", "aaaaaaaaaaaa"],
    ["a path", "../../etc/passwd"],
    ["empty", ""],
  ])("rejects %s", (_name, value) => {
    expect(OBJECT_ID_HEX.test(value)).toBe(false);
  });

  it("gives the same answer on repeated calls", () => {
    const id = "665f1c2e9a1b2c3d4e5f6a7b";

    expect([OBJECT_ID_HEX.test(id), OBJECT_ID_HEX.test(id)]).toEqual([
      true,
      true,
    ]);
  });
});
