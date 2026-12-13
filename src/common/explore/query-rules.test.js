import { describe, expect, it } from "vitest";
import { refusedPathsOf } from "./query-rules.js";

const query = (overrides = {}) => ({
  v: 4,
  source: "cases",
  mode: "rows",
  columns: [{ path: "caseRef" }],
  where: null,
  groupBy: null,
  orderBy: null,
  limit: 50,
  positions: null,
  ...overrides,
});

describe("refusedPathsOf", () => {
  it("counts no path a source may read: every well-formed one", () => {
    expect(
      refusedPathsOf(
        query({
          where: {
            all: [
              { path: "comments.text", op: "eq", values: ["x"] },
              { path: "_id", op: "eq", values: [{ oid: "0".repeat(24) }] },
            ],
          },
          columns: [{ path: "payload.bank" }, { fn: "count", path: "*" }],
          orderBy: { path: "timeline", fn: null, desc: false },
        }),
      ),
    ).toBe(0);
  });

  it("counts each malformed path once, wherever it is", () => {
    expect(
      refusedPathsOf(
        query({
          mode: "distinct",
          columns: [{ path: "$where" }],
          groupBy: { path: "$where" },
          where: {
            all: [
              { path: "$where", op: "filled", values: [] },
              { path: "a..b", op: "filled", values: [] },
            ],
          },
        }),
      ),
    ).toBe(2);
  });
});
