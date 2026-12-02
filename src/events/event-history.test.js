import { describe, expect, it } from "vitest";
import {
  DEAD_LETTER,
  TERMINAL_STATUSES,
  claimExpiredUpdate,
  completedSave,
  editedEntry,
  failedSave,
  historyOf,
  purgedEntry,
  redrivenEntry,
  saveUpdate,
} from "./event-history.js";

const AT = "2026-06-16T10:00:00.000Z";

const failed = (error) => failedSave(error, { at: AT, dies: false });

const attemptOf = (error) => failed(error).entries[0];

describe("failedSave", () => {
  it("gives the attempt and the last error the same name and message", () => {
    const { state, entries } = failed(new TypeError("y".repeat(4000)));

    expect(state.lastError).toEqual({
      name: "TypeError",
      message: "y".repeat(1024),
    });
    expect(entries[0]).toMatchObject(state.lastError);
  });

  it("caps an attempt's stack", () => {
    const error = new Error("boom");
    error.stack = "s".repeat(9000);

    expect(attemptOf(error).stack).toBe("s".repeat(4096));
  });

  it("stores a thrown string as its message, with no stack", () => {
    expect(attemptOf("a plain string")).toEqual({
      kind: "attempt",
      at: AT,
      name: "Error",
      message: "a plain string",
      stack: null,
    });
  });

  it("stores a name that is not a string as its text", () => {
    expect(attemptOf({ name: 42, message: "odd" }).name).toBe("42");
  });

  it.each([undefined, null, "", 0])(
    "counts a rejection with %j as an attempt",
    (error) => {
      const { state, entries } = failed(error);

      expect(entries).toEqual([
        { kind: "attempt", at: AT, name: "Error", message: "", stack: null },
      ]);
      expect(state.errorKey).toBe("Error");
    },
  );

  it("dies at the instant it failed", () => {
    const { state, entries } = failedSave(new Error("boom"), {
      at: AT,
      dies: true,
    });

    expect(state.status).toBe(DEAD_LETTER);
    expect(entries.map(({ kind, at }) => [kind, at])).toEqual([
      ["attempt", AT],
      ["dead-lettered", AT],
    ]);
  });
});

describe("saveUpdate", () => {
  it("only sets a completion's state", () => {
    const save = completedSave({ at: AT, expireAt: new Date(AT) });

    expect(saveUpdate(save)).toEqual({ $set: save.state });
  });

  it("counts a failure in the write that appends its attempt", () => {
    const save = failed(new Error("boom"));

    expect(saveUpdate(save)).toEqual({
      $set: save.state,
      $push: { history: { $each: save.entries } },
      $inc: { completionAttempts: 1 },
    });
  });
});

describe("claimExpiredUpdate", () => {
  it("records an attempt that says why, with no stack", () => {
    const { $set, $push, $inc } = claimExpiredUpdate("FAILED", AT);

    expect($set).toEqual({
      status: "FAILED",
      lastError: {
        name: "ClaimExpired",
        message: "claim expired before completion",
      },
      errorKey: "ClaimExpired: claim expired before completion",
      completionDate: null,
      claimedBy: null,
      claimExpiresAt: null,
    });
    expect($push.history).toEqual({
      kind: "attempt",
      at: AT,
      ...$set.lastError,
      stack: null,
    });
    expect($inc).toEqual({ completionAttempts: 1 });
  });
});

describe("the operators' entries", () => {
  it("hold who, when and why", () => {
    expect(redrivenEntry({ at: AT, by: null })).toEqual({
      kind: "redriven",
      at: AT,
      by: null,
    });
    expect(
      purgedEntry({ at: AT, by: "Ada", reasonCode: "OTHER", note: "twice" }),
    ).toEqual({
      kind: "purged",
      at: AT,
      by: "Ada",
      reasonCode: "OTHER",
      note: "twice",
    });
    expect(editedEntry({ at: AT, by: "Ada", note: "typo" })).toEqual({
      kind: "payload-edited",
      at: AT,
      by: "Ada",
      note: "typo",
    });
  });
});

describe("historyOf", () => {
  it("is empty until something has happened", () => {
    expect(historyOf({})).toEqual([]);
  });

  it("is the stored list as it is", () => {
    const history = [{ kind: "dead-lettered", at: AT }];

    expect(historyOf({ history })).toBe(history);
  });

  it.each([null, {}, "attempt"])("refuses %j", (history) => {
    expect(() => historyOf({ history })).toThrow(TypeError);
  });
});

describe("TERMINAL_STATUSES", () => {
  it("are those no sweep may change", () => {
    expect(TERMINAL_STATUSES).toEqual(["DEAD_LETTER", "COMPLETED", "PURGED"]);
  });
});
