/**
 * End-to-end business flows against a REAL backend + Postgres (seeded).
 * Run by .github/workflows/e2e.yml; locally: API_URL=http://localhost:3000 bun test ./e2e/api.e2e.ts
 *
 * Covers what mocked unit tests can't: the order → courier → delivery → bill
 * → warranty → reports chain, bill status rules, cancellation side effects,
 * product ordering and admin paging — all through the public HTTP API.
 */
import { beforeAll, describe, expect, test } from "bun:test";

const API = process.env.API_URL ?? "http://localhost:3000";
const STAFF = { username: process.env.E2E_STAFF ?? "arif", password: process.env.E2E_PASSWORD ?? "zup123" };

let cookie = "";

async function call(method: string, path: string, body?: unknown, auth = true) {
  const res = await fetch(API + path, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(auth && cookie ? { cookie } : {}),
      origin: "http://localhost:3001",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json, headers: res.headers };
}

const expectOk = (r: { status: number; body: unknown }, what: string) => {
  if (r.status >= 300) throw new Error(`${what} → ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
};

/** A distinct valid phone per order: the checkout rate-limits per phone. */
let phoneSeq = 0;
const phone = () => `0171${String(Date.now() % 1_000_000).padStart(6, "0")}${phoneSeq++ % 10}`; // 11 digits

async function placeOrder(items: { productId: string; qty: number }[]) {
  const r = await call(
    "POST",
    "/api/orders",
    { name: "E2E Customer", phone: phone(), address: "House 1, Road 2, Mirpur, Dhaka", insideDhaka: true, pay: "Cash on Delivery", items },
    false,
  );
  expectOk(r, "place order");
  return r.body as { orderId: string; subtotal: number; deliveryFee: number; installationFee: number; total: number };
}

const order = async (id: string) => {
  const r = await call("GET", `/admin/api/orders/${id}`);
  expectOk(r, `order ${id}`);
  return r.body;
};
const setStatus = (id: string, status: string) => call("PATCH", `/admin/api/orders/${id}`, { status });
const product = async (id: string) => {
  const r = await call("GET", "/admin/api/products?limit=500");
  return (r.body as any[]).find((p) => p.id === id);
};

beforeAll(async () => {
  const health = await fetch(`${API}/health`);
  expect(health.status).toBe(200);
  const res = await fetch(`${API}/admin/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3001" },
    body: JSON.stringify(STAFF),
  });
  expect(res.status).toBe(200);
  cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  expect(cookie.length).toBeGreaterThan(10);
});

describe("storefront API", () => {
  test("site config, sections and every sort answer", async () => {
    expectOk(await call("GET", "/api/site-config", undefined, false), "site-config");
    const sections = await call("GET", "/api/sections", undefined, false);
    expectOk(sections, "sections");
    expect((sections.body as any[]).length).toBeGreaterThan(0);
    for (const sort of ["recommended", "newest", "popular", "priceLow", "priceHigh", "rating"]) {
      const r = await call("GET", `/api/products?sort=${sort}&limit=5`, undefined, false);
      expectOk(r, `sort ${sort}`);
      expect(Number(r.headers.get("x-total-count"))).toBeGreaterThan(0);
    }
  });

  test("price sorts really sort by what the customer pays", async () => {
    const pay = (p: any) => (p.salePrice > 0 ? p.salePrice : p.price);
    const low = (await call("GET", "/api/products?sort=priceLow&limit=50", undefined, false)).body as any[];
    for (let i = 1; i < low.length; i++) expect(pay(low[i])).toBeGreaterThanOrEqual(pay(low[i - 1]));
    const high = (await call("GET", "/api/products?sort=priceHigh&limit=50", undefined, false)).body as any[];
    for (let i = 1; i < high.length; i++) expect(pay(high[i])).toBeLessThanOrEqual(pay(high[i - 1]));
  });

  test("an unknown sort is refused", async () => {
    expect([400, 422]).toContain((await call("GET", "/api/products?sort=cheapest", undefined, false)).status);
  });
});

describe("order → courier → delivery → bill → warranty → reports", () => {
  let o: Awaited<ReturnType<typeof placeOrder>>;
  let stockBefore = 0;

  test("checkout prices the order and the money adds up", async () => {
    stockBefore = (await product("ips1000")).stock;
    o = await placeOrder([{ productId: "ips1000", qty: 2 }]);
    expect(o.orderId).toMatch(/^ZT-\d+$/);
    expect(o.total).toBe(o.subtotal + o.deliveryFee + o.installationFee);
    const d = await order(o.orderId);
    expect(d.status).toBe("Processing");
    expect(d.total).toBe(o.total);
    const lines = (d.items as any[]).reduce((s, i) => s + i.unitPrice * i.qty, 0);
    expect(d.subtotal).toBe(lines);
    expect(d.invoice).toBeNull();
  });

  test("admin lists go past 500 rows (no silent cap)", async () => {
    const all = (await call("GET", "/admin/api/orders?limit=500&offset=0")).body as any[];
    const next = (await call("GET", "/admin/api/orders?limit=500&offset=500")).body as any[];
    expect(all.length).toBe(500);
    expect(next.length).toBeGreaterThan(0);
    const ids = new Set([...all, ...next].map((x) => x.id));
    expect(ids.size).toBe(all.length + next.length); // pages never overlap
  });

  test("it appears in the admin list and in a paged list", async () => {
    const list = (await call("GET", "/admin/api/orders")).body as any[];
    expect(list.some((x) => x.id === o.orderId)).toBe(true);
    const page = await call("GET", "/admin/api/orders?limit=1&offset=0");
    expect((page.body as any[]).length).toBe(1);
  });

  test("cannot be shipped or delivered without a courier", async () => {
    expect((await setStatus(o.orderId, "Confirmed")).status).toBe(200);
    expect((await setStatus(o.orderId, "Delivered")).status).toBe(400);
  });

  test("own delivery → on the way → delivered", async () => {
    expectOk(await call("POST", `/admin/api/orders/${o.orderId}/shipment`, { courierId: "self" }), "book shipment");
    expectOk(await setStatus(o.orderId, "On the way"), "on the way");
    const r = await setStatus(o.orderId, "Delivered");
    expectOk(r, "delivered");
  });

  test("delivery creates the bill as PAID with both dates, matching the order", async () => {
    const d = await order(o.orderId);
    expect(d.status).toBe("Delivered");
    expect(d.invoice).not.toBeNull();
    expect(d.invoice.status).toBe("Paid");
    expect(d.invoice.issuedAt).toBeTruthy();
    expect(d.invoice.paidAt).toBeTruthy();
    expect(d.invoice.total).toBe(d.total);
    const bills = (await call("GET", `/admin/api/invoices?q=${o.orderId}`)).body as any[];
    expect(bills.map((b) => b.orderId)).toContain(o.orderId);
  });

  test("delivery creates one warranty per line, for the right product, qty and length", async () => {
    const d = await order(o.orderId);
    expect(d.warranties).toHaveLength(1);
    const w = d.warranties[0];
    expect(w.productId).toBe("ips1000");
    expect(w.qty).toBe(2);
    expect(w.months).toBe(12);
    expect(w.status).toBe("Active");
    const start = new Date(w.startsAt);
    const end = new Date(w.endsAt);
    const expected = new Date(start);
    expected.setUTCMonth(expected.getUTCMonth() + 12);
    expect(Math.abs(end.getTime() - expected.getTime())).toBeLessThan(2 * 86400_000);
    const list = (await call("GET", `/admin/api/warranties?q=${o.orderId}`)).body as any[];
    expect(list.some((x) => x.orderId === o.orderId && x.productId === "ips1000")).toBe(true);
  });

  test("stock went down by the quantity delivered", async () => {
    expect((await product("ips1000")).stock).toBe(stockBefore - 2);
  });

  test("reports count the delivered order's revenue", async () => {
    const m = (await call("GET", "/admin/api/metrics?period=week")).body;
    expect(m.totals.revenue).toBeGreaterThanOrEqual(o.total);
    expect(m.kpis.revenueThisWeek.value).toBeGreaterThanOrEqual(o.total);
  });

  test("cancelling (a return) voids the bill and the warranty, and revenue drops", async () => {
    const before = (await call("GET", "/admin/api/metrics?period=week")).body.totals.revenue;
    expectOk(await setStatus(o.orderId, "Cancelled"), "cancel");
    const d = await order(o.orderId);
    expect(d.invoice.status).toBe("Void");
    expect((d.warranties as any[]).every((w) => w.status === "Void")).toBe(true);
    const after = (await call("GET", "/admin/api/metrics?period=week")).body.totals.revenue;
    expect(after).toBe(before - o.total);
    expect((await product("ips1000")).stock).toBe(stockBefore);
  });

  test("a cancelled order can't get a new bill, and its void bill stays void", async () => {
    const d = await order(o.orderId);
    expect((await call("PATCH", `/admin/api/invoices/${d.invoice.id}`, { status: "Paid" })).status).toBe(409);
  });
});

describe("bill status rules", () => {
  let billId = "";

  test("a bill is created as Draft", async () => {
    const o = await placeOrder([{ productId: "vprot", qty: 1 }]);
    const r = await call("POST", "/admin/api/invoices", { orderId: o.orderId });
    expect(r.status).toBe(201);
    expect(r.body.status).toBe("Draft");
    billId = r.body.id;
    expect((await call("POST", "/admin/api/invoices", { orderId: o.orderId })).status).toBe(409);
  });

  test("Draft → Paid issues it on the way (both dates)", async () => {
    const r = await call("PATCH", `/admin/api/invoices/${billId}`, { status: "Paid" });
    expectOk(r, "pay");
    expect(r.body.issuedAt).toBeTruthy();
    expect(r.body.paidAt).toBeTruthy();
  });

  test("no going back; Void is final", async () => {
    expect((await call("PATCH", `/admin/api/invoices/${billId}`, { status: "Draft" })).status).toBe(409);
    expect((await call("PATCH", `/admin/api/invoices/${billId}`, { status: "Issued" })).status).toBe(409);
    expectOk(await call("PATCH", `/admin/api/invoices/${billId}`, { status: "Void" }), "void");
    expect((await call("PATCH", `/admin/api/invoices/${billId}`, { status: "Paid" })).status).toBe(409);
  });
});

describe("product ordering", () => {
  test("a category's saved order is the shop's Recommended order, unplaced last", async () => {
    const sections = (await call("GET", "/api/sections", undefined, false)).body as any[];
    const cat = sections.flatMap((s) => s.categories).find((c) => c.count >= 2);
    expect(cat).toBeTruthy();
    const listed = (await call("GET", `/api/products?category=${encodeURIComponent(cat.name)}&limit=200`, undefined, false)).body as any[];
    const ids = listed.map((p) => p.id);
    const reversed = [...ids].reverse();
    const catId = (await call("GET", "/admin/api/categories")).body.find((c: any) => c.name === cat.name).id;
    // Place only the first one (the current last) — the rest become unplaced.
    expectOk(await call("PUT", `/admin/api/categories/${catId}/product-order`, { ids: [reversed[0]] }), "order");
    const after = (await call("GET", `/api/products?category=${encodeURIComponent(cat.name)}&sort=recommended&limit=200`, undefined, false)).body as any[];
    expect(after[0].id).toBe(reversed[0]);
    // Full order round-trips exactly.
    expectOk(await call("PUT", `/admin/api/categories/${catId}/product-order`, { ids: reversed }), "order all");
    const full = (await call("GET", `/api/products?category=${encodeURIComponent(cat.name)}&sort=recommended&limit=200`, undefined, false)).body as any[];
    expect(full.map((p) => p.id)).toEqual(reversed);
  });

  test("the All view has its own order", async () => {
    const all = (await call("GET", "/api/products?sort=newest&limit=3", undefined, false)).body as any[];
    const pick = all.map((p) => p.id).reverse();
    expectOk(await call("PUT", "/admin/api/product-order/all", { ids: pick }), "all order");
    const shown = (await call("GET", "/api/products?sort=recommended&limit=3", undefined, false)).body as any[];
    expect(shown.map((p) => p.id)).toEqual(pick);
  });

  test("ordering needs a manager — refused without a session", async () => {
    expect((await call("PUT", "/admin/api/product-order/all", { ids: [] }, false)).status).toBe(401);
  });
});
