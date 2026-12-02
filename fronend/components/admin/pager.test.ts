import { describe, expect, test } from "bun:test";
import { pageList } from "./pager";

describe("admin pager page numbers", () => {
  test("short runs show every page", () => {
    expect(pageList(1, 1)).toEqual([1]);
    expect(pageList(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  test("long runs keep first, last, current ±1, with gaps", () => {
    expect(pageList(5, 20)).toEqual([1, null, 4, 5, 6, null, 20]);
    expect(pageList(1, 20)).toEqual([1, 2, null, 20]);
    expect(pageList(20, 20)).toEqual([1, null, 19, 20]);
  });

  test("never two gaps in a row", () => {
    const l = pageList(10, 40);
    for (let i = 1; i < l.length; i++) expect(l[i] === null && l[i - 1] === null).toBe(false);
  });
});
