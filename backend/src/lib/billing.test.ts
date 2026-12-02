import { describe, expect, test } from "bun:test";
import { invoiceStamps, planInvoiceStatus } from "./billing";

describe("bill status rules — Draft → Issued → Paid, Void any time and final", () => {
  const ok = (from: Parameters<typeof planInvoiceStatus>[0], to: Parameters<typeof planInvoiceStatus>[1]) =>
    planInvoiceStatus(from, to, "Delivered");

  test("the normal path is allowed", () => {
    expect(ok("Draft", "Issued")).toMatchObject({ ok: true, issue: true, pay: false });
    expect(ok("Issued", "Paid")).toMatchObject({ ok: true, issue: false, pay: true });
  });

  test("Draft → Paid issues it on the way", () => {
    expect(ok("Draft", "Paid")).toMatchObject({ ok: true, issue: true, pay: true });
  });

  test("anything can be voided", () => {
    for (const from of ["Draft", "Issued", "Paid"] as const) {
      expect(ok(from, "Void")).toMatchObject({ ok: true, changed: true });
    }
  });

  test("Void is final", () => {
    for (const to of ["Draft", "Issued", "Paid"] as const) expect(ok("Void", to).ok).toBe(false);
  });

  test("no going backwards", () => {
    expect(ok("Issued", "Draft").ok).toBe(false);
    expect(ok("Paid", "Draft").ok).toBe(false);
    expect(ok("Paid", "Issued").ok).toBe(false);
  });

  test("same status is a no-op, not an error", () => {
    expect(ok("Paid", "Paid")).toMatchObject({ ok: true, changed: false });
  });

  test("a cancelled order's bill can only be voided", () => {
    expect(planInvoiceStatus("Draft", "Paid", "Cancelled").ok).toBe(false);
    expect(planInvoiceStatus("Draft", "Issued", "Cancelled").ok).toBe(false);
    expect(planInvoiceStatus("Issued", "Void", "Cancelled").ok).toBe(true);
  });

  test("every refusal says why", () => {
    const r = ok("Void", "Paid");
    expect(r.ok === false && r.reason.length > 10).toBe(true);
  });
});

describe("bill dates", () => {
  const now = new Date("2026-12-02T06:00:00Z");
  const plan = (p: ReturnType<typeof planInvoiceStatus>) => {
    if (!p.ok) throw new Error("expected ok");
    return p;
  };

  test("paying a Draft stamps issue AND paid dates", () => {
    const s = invoiceStamps(plan(planInvoiceStatus("Draft", "Paid", "Delivered")), { issuedAt: null, paidAt: null }, now, "s1");
    expect(s).toEqual({ issuedAt: now, issuedById: "s1", paidAt: now });
  });

  test("an existing issue date is kept when paid later", () => {
    const issued = new Date("2026-11-01T00:00:00Z");
    const s = invoiceStamps(plan(planInvoiceStatus("Issued", "Paid", "Delivered")), { issuedAt: issued, paidAt: null }, now, "s1");
    expect(s).toEqual({ paidAt: now });
  });

  test("voiding stamps nothing", () => {
    expect(invoiceStamps(plan(planInvoiceStatus("Paid", "Void", "Delivered")), { issuedAt: now, paidAt: now }, now, "s1")).toEqual({});
  });
});
