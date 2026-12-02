import { describe, expect, mock, test } from "bun:test";

// products.ts imports the real db/auth modules; neither is touched by
// nextSortIn, which only uses the client it is handed.
mock.module("../../lib/db", () => ({ prisma: {} }));
mock.module("../../lib/auth", () => ({ auth: { api: { getSession: async () => null } } }));

const { nextSortIn } = await import("./products");

function fakeDb(max: number | null) {
  const seen: unknown[] = [];
  return {
    seen,
    db: {
      product: {
        aggregate: async (args: unknown) => {
          seen.push(args);
          return { _max: { sort: max } };
        },
      },
    } as never,
  };
}

describe("nextSortIn — where a new or moved product lands", () => {
  test("after the last arranged product, never at the top", async () => {
    const { db, seen } = fakeDb(7);
    expect(await nextSortIn(db, "cat-solar")).toBe(8);
    expect(seen[0]).toEqual({ where: { categoryId: "cat-solar" }, _max: { sort: true } });
  });

  test("an empty category starts at 1", async () => {
    expect(await nextSortIn(fakeDb(null).db, "cat-new")).toBe(1);
  });

  test("a never-arranged category (all 0) puts it after them", async () => {
    // Every existing row is 0 and orders newest-first among themselves; the
    // newcomer at 1 sorts after all of them instead of jumping ahead.
    expect(await nextSortIn(fakeDb(0).db, "cat-old")).toBe(1);
  });
});
