import { describe, expect, it } from "vitest";
import { rowCapOf } from "./query-schema.js";

describe("rowCapOf", () => {
  it("holds an answer to 5,000 rows and 20,000 cells", () => {
    expect(rowCapOf([{}])).toBe(5000);
    expect(rowCapOf(Array(10).fill({}))).toBe(2000);
  });
});
