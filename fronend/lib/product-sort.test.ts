import { describe, expect, test } from "bun:test";
import { DEFAULT_SORT, PRODUCT_SORTS, parseSort } from "./product-sort";

describe("parseSort", () => {
  test("keeps every known sort", () => {
    for (const [s] of PRODUCT_SORTS) expect(parseSort(s)).toBe(s);
  });

  test("falls back to the default for absent or unknown values", () => {
    // An unknown value must never reach the API: the backend rejects it with a
    // 422, which would take the whole shop page down for a mistyped URL.
    expect(parseSort(undefined)).toBe(DEFAULT_SORT);
    expect(parseSort("cheapest")).toBe(DEFAULT_SORT);
    expect(parseSort("")).toBe(DEFAULT_SORT);
  });

  test("default is recommended", () => {
    expect(DEFAULT_SORT).toBe("recommended");
  });
});
