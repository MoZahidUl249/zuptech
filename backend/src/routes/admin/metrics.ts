import { Elysia } from "elysia";
import { metricsQueryDto } from "../../dtos/metrics.dto";
import { prisma } from "../../lib/db";
import { assertCanAny } from "../../lib/rbac";
import { isLowStock } from "../../lib/rules";
import { staffGuard } from "./guard";

/**
 * Dashboard + analytics numbers (BACKEND.md §5). Everything is computed from
 * orders/customers/leads on the fly — fine at this catalog's scale; add
 * rollup tables if order volume ever makes this slow.
 *
 * Cancelled orders never count toward revenue or order totals.
 */

type Period = "week" | "month" | "year";

/*
 * Days and months are Dhaka days and months. They used to be the SERVER's
 * local time — UTC in the container — so "today" began at 6am in Dhaka and an
 * order placed at 2am landed on the previous day in every report.
 * Bangladesh is UTC+6 all year (no daylight saving), so a fixed offset is
 * exact; the labels format in Asia/Dhaka to match.
 */
const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const TZ = "Asia/Dhaka";

/** Start of the Dhaka day, `offset` days from today, as a real instant. */
export function dayStart(offset = 0, now: Date = new Date()): Date {
  const d = new Date(now.getTime() + DHAKA_OFFSET_MS);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + offset);
  return new Date(d.getTime() - DHAKA_OFFSET_MS);
}

/** Start of the Dhaka month, `offset` months from this one. */
export function monthStart(offset = 0, now: Date = new Date()): Date {
  const d = new Date(now.getTime() + DHAKA_OFFSET_MS);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + offset);
  return new Date(d.getTime() - DHAKA_OFFSET_MS);
}

/** Percentage change, guarding the divide-by-zero case. */
function pctChange(current: number, previous: number): number {
  if (previous === 0) return current > 0 ? 100 : 0;
  return Math.round(((current - previous) / previous) * 100);
}

/** Bucket boundaries for a period: N buckets now + N before for comparison. */
function bucketsFor(period: Period): { starts: Date[]; label: (d: Date) => string } {
  if (period === "year") {
    const starts = Array.from({ length: 25 }, (_, i) => monthStart(i - 24));
    return { starts, label: (d) => d.toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: TZ }) };
  }
  const days = period === "week" ? 7 : 30;
  const starts = Array.from({ length: days * 2 + 1 }, (_, i) => dayStart(i - days * 2));
  return { starts, label: (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: TZ }) };
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const avg = (total: number, n: number) => (n > 0 ? Math.round(total / n) : 0);

/** Add to a bucket, tolerating an out-of-range index instead of asserting. */
const addAt = (xs: number[], i: number, by: number) => {
  xs[i] = (xs[i] ?? 0) + by;
};

export const adminMetrics = new Elysia({ name: "routes/admin/metrics", detail: { tags: ["Admin · Metrics"] } })
  .use(staffGuard)

  .get(
    "/admin/api/metrics",
    async ({ query, staffCtx }) => {
      // One endpoint, two screens: Today (dashboard) and Reports (analytics).
      // `analytics` gates the Reports nav item client-side, so it has to mean
      // something here too, or the permission is decorative.
      assertCanAny(staffCtx, ["dashboard", "analytics"], "view");

      const period: Period = query.period ?? "week";
      const { starts, label } = bucketsFor(period);
      const bucketCount = (starts.length - 1) / 2; // previous half + current half
      const rangeStart = starts[0];
      if (!rangeStart) throw new Error(`bucketsFor("${period}") returned no buckets`);

      /*
       * Two order sets, because they answer different questions:
       * - `orders` (placed, not cancelled, by createdAt) → order COUNTS.
       * - `delivered` (by deliveredAt) → REVENUE. Money is in at delivery;
       *   counting every non-cancelled order made unconfirmed "Processing"
       *   orders look like income (owner's rule, 2026-12-02).
       */
      const [orders, delivered, customers, products, openLeads, leadsToday, openPoCount, sections] =
        await Promise.all([
          prisma.order.findMany({
            where: { createdAt: { gte: rangeStart }, status: { not: "Cancelled" } },
            select: { createdAt: true },
          }),
          prisma.order.findMany({
            where: { status: "Delivered", deliveredAt: { gte: rangeStart } },
            include: {
              items: {
                include: {
                  product: { select: { category: { select: { section: { select: { name: true } } } } } },
                },
              },
            },
          }),
          prisma.customer.findMany({
            where: { joinedAt: { gte: rangeStart } },
            select: { joinedAt: true },
          }),
          prisma.product.findMany({ select: { stock: true, reserved: true, reorderAt: true } }),
          prisma.serviceLead.count({ where: { status: { notIn: ["Won", "Lost"] } } }),
          prisma.serviceLead.count({ where: { createdAt: { gte: dayStart(0) } } }),
          prisma.purchaseOrder.count({ where: { status: { in: ["Confirmed", "In transit"] } } }),
          prisma.section.findMany({ orderBy: { sort: "asc" }, select: { name: true } }),
        ]);

      // ---- bucket the range: [0..bucketCount) = previous, rest = current ----
      const revenue = new Array<number>(bucketCount * 2).fill(0);
      // Delivered orders per bucket — the divisor for average order value, so
      // it divides delivered revenue by delivered orders, not by all placed.
      const deliveredCounts = new Array<number>(bucketCount * 2).fill(0);
      const orderCounts = new Array<number>(bucketCount * 2).fill(0);
      const newCustomers = new Array<number>(bucketCount * 2).fill(0);
      const bucketIndex = (at: Date) => {
        for (let i = starts.length - 2; i >= 0; i--) {
          const start = starts[i];
          if (start && at >= start) return i;
        }
        return -1;
      };

      // Keyed by section name, so adding a section to the catalog shows up
      // here without a code change. "Services" is not a section — service
      // revenue isn't invoiced through orders yet, so it stays 0 for now.
      const categorySplit: Record<string, number> = { Services: 0 };
      for (const s of sections) categorySplit[s.name] = 0;

      for (const order of orders) {
        const i = bucketIndex(order.createdAt);
        if (i >= 0) addAt(orderCounts, i, 1);
      }
      for (const order of delivered) {
        if (!order.deliveredAt) continue;
        const i = bucketIndex(order.deliveredAt);
        if (i < 0) continue;
        addAt(revenue, i, order.total);
        addAt(deliveredCounts, i, 1);
        if (i >= bucketCount) {
          // Section revenue split, current period only.
          for (const item of order.items) {
            const section = item.product.category.section.name;
            categorySplit[section] = (categorySplit[section] ?? 0) + item.unitPrice * item.qty;
          }
        }
      }
      for (const c of customers) {
        const i = bucketIndex(c.joinedAt);
        if (i >= 0) addAt(newCustomers, i, 1);
      }

      const current = {
        revenue: revenue.slice(bucketCount),
        orders: orderCounts.slice(bucketCount),
        newCustomers: newCustomers.slice(bucketCount),
      };
      const previous = {
        revenue: sum(revenue.slice(0, bucketCount)),
        orders: sum(orderCounts.slice(0, bucketCount)),
        newCustomers: sum(newCustomers.slice(0, bucketCount)),
      };
      const totals = {
        revenue: sum(current.revenue),
        orders: sum(current.orders),
        newCustomers: sum(current.newCustomers),
      };

      // ---- KPI cards (always week-based, whatever the series period) ----
      const weekAgo = dayStart(-6);
      const twoWeeksAgo = dayStart(-13);
      const thisWeek = orders.filter((o) => o.createdAt >= weekAgo);
      const lastWeek = orders.filter((o) => o.createdAt >= twoWeeksAgo && o.createdAt < weekAgo);
      const deliveredIn = (from: Date, to?: Date) =>
        delivered.filter((o) => o.deliveredAt && o.deliveredAt >= from && (!to || o.deliveredAt < to));
      const revThisWeek = sum(deliveredIn(weekAgo).map((o) => o.total));
      const revLastWeek = sum(deliveredIn(twoWeeksAgo, weekAgo).map((o) => o.total));

      // ---- revenue, last 14 days (daily bars) ----
      const revenue14d = Array.from({ length: 14 }, (_, i) => {
        const from = dayStart(i - 13);
        const to = dayStart(i - 12);
        const day = deliveredIn(from, to);
        // The Dhaka calendar date (the instant `from` is 18:00 UTC the day before).
        const date = new Date(from.getTime() + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
        return { date, revenue: sum(day.map((o) => o.total)) };
      });

      return {
        kpis: {
          ordersThisWeek: { value: thisWeek.length, pctChange: pctChange(thisWeek.length, lastWeek.length) },
          revenueThisWeek: { value: revThisWeek, pctChange: pctChange(revThisWeek, revLastWeek) },
          openLeads: { value: openLeads, newToday: leadsToday },
          lowStockCount: products.filter(isLowStock).length,
          openPoCount,
        },
        revenue14d,
        series: {
          period,
          labels: starts.slice(bucketCount, bucketCount * 2).map(label),
          revenue: current.revenue,
          orders: current.orders,
          newCustomers: current.newCustomers,
          aov: current.revenue.map((r, i) => {
            const n = deliveredCounts[bucketCount + i] ?? 0;
            return n > 0 ? Math.round(r / n) : 0;
          }),
        },
        totals: {
          ...totals,
          aov: avg(totals.revenue, sum(deliveredCounts.slice(bucketCount))),
        },
        previousTotals: {
          ...previous,
          aov: avg(previous.revenue, sum(deliveredCounts.slice(0, bucketCount))),
        },
        categorySplit,
      };
    },
    { query: metricsQueryDto },
  );
