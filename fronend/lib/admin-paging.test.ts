import { describe, expect, test } from "bun:test";
import { ADMIN_PAGE_SIZE, allPages } from "./admin-http";

/** A fake list endpoint over `total` rows, newest-first, honouring limit/offset. */
function endpoint(total: number) {
  const calls: { limit: number; offset: number }[] = [];
  const rows = Array.from({ length: total }, (_, i) => ({ id: `r${i}` }));
  return {
    calls,
    rows,
    page: async (q: { limit: number; offset: number }) => {
      calls.push(q);
      return rows.slice(q.offset, q.offset + q.limit);
    },
  };
}

describe("allPages — admin lists past the 500-row cap", () => {
  test("returns every row of a list longer than one page", async () => {
    const e = endpoint(1234);
    const got = await allPages(e.page);
    expect(got).toHaveLength(1234);
    expect(e.calls.map((c) => c.offset)).toEqual([0, 500, 1000]);
    expect(e.calls.every((c) => c.limit === ADMIN_PAGE_SIZE)).toBe(true);
  });

  test("one request when everything fits", async () => {
    const e = endpoint(168);
    expect(await allPages(e.page)).toHaveLength(168);
    expect(e.calls).toHaveLength(1);
  });

  test("exactly one full page asks once more and stops on the empty page", async () => {
    const e = endpoint(500);
    expect(await allPages(e.page)).toHaveLength(500);
    expect(e.calls).toHaveLength(2);
  });

  test("a row created mid-walk (shifting pages) is not listed twice", async () => {
    const e = endpoint(600);
    let first = true;
    const got = await allPages(async (q) => {
      const page = await e.page(q);
      if (first) {
        first = false;
        e.rows.unshift({ id: "new" }); // newest-first: everything shifts by one
      }
      return page;
    });
    const ids = got.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("r599");
  });

  test("stops at maxPages if a server ignores offset", async () => {
    let n = 0;
    const got = await allPages(async () => {
      n++;
      return Array.from({ length: ADMIN_PAGE_SIZE }, (_, i) => ({ id: `${n}-${i}` }));
    }, 3);
    expect(n).toBe(3);
    expect(got).toHaveLength(1500);
  });
});
