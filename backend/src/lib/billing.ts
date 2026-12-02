import type { Tx } from "./db";
import type { StaffContext } from "./rbac";
import { nextId } from "./ids";
import { logOrderEvent } from "./order-events";
import type { InvoiceStatus, OrderStatus } from "./rules";

/**
 * Bills (invoices) follow one path: Draft → Issued → Paid, and can be voided
 * at any point. Void is final. (Owner's rule, 2026-12-02.)
 *
 * Before this, any status could follow any other: a Draft went straight to
 * Paid with no issue date, a Void bill could be revived as Paid, a Paid bill
 * could be put back to Draft — and a cancelled order's bill could be marked
 * paid. The admin PATCH and the automatic paths below all go through
 * `planInvoiceStatus`, so the rule lives in one place.
 */
export type InvoicePlan =
  | { ok: true; changed: boolean; issue: boolean; pay: boolean }
  | { ok: false; reason: string };

export function planInvoiceStatus(
  from: InvoiceStatus,
  to: InvoiceStatus,
  orderStatus: OrderStatus,
): InvoicePlan {
  if (from === to) return { ok: true, changed: false, issue: false, pay: false };
  if (from === "Void") return { ok: false, reason: "A void bill is final — it can't be reopened" };
  if (to === "Void") return { ok: true, changed: true, issue: false, pay: false };
  if (orderStatus === "Cancelled") {
    return { ok: false, reason: "The order is cancelled — its bill can only be voided" };
  }
  if (to === "Draft") return { ok: false, reason: `A ${from.toLowerCase()} bill can't go back to Draft` };
  if (to === "Issued") {
    return from === "Draft"
      ? { ok: true, changed: true, issue: true, pay: false }
      : { ok: false, reason: "A paid bill can't go back to Issued — void it instead" };
  }
  // to === "Paid": from Draft issues it on the way (both dates are stamped).
  return { ok: true, changed: true, issue: from === "Draft", pay: true };
}

/** Timestamp fields to write for a planned change; existing dates are kept. */
export function invoiceStamps(
  plan: Extract<InvoicePlan, { ok: true }>,
  existing: { issuedAt: Date | null; paidAt: Date | null },
  now: Date,
  staffId: string | null,
) {
  // Paying a Draft issues it too, so a paid bill always has an issue date.
  return {
    ...((plan.issue || plan.pay) && !existing.issuedAt ? { issuedAt: now, issuedById: staffId } : {}),
    ...(plan.pay && !existing.paidAt ? { paidAt: now } : {}),
  };
}

/**
 * Delivered = paid (Cash on Delivery collects on the doorstep; online orders
 * were paid before shipping). Creates the bill if the order has none, and
 * brings a Draft or Issued bill to Paid. A void bill is left void — someone
 * voided it on purpose — and the order history says so.
 */
export async function settleInvoiceOnDelivery(
  tx: Tx,
  orderId: string,
  actor: StaffContext | null,
  now: Date = new Date(),
): Promise<void> {
  const staffId = actor?.staff.id ?? null;
  const invoice = await tx.invoice.findUnique({ where: { orderId } });

  if (!invoice) {
    const { id, number } = await nextId(tx, "invoice");
    await tx.invoice.create({
      data: { id, number, orderId, status: "Paid", issuedAt: now, paidAt: now, issuedById: staffId },
    });
    await logOrderEvent(tx, orderId, "invoice", `Invoice ${id} created as Paid on delivery`, actor);
    return;
  }
  if (invoice.status === "Paid") return;
  if (invoice.status === "Void") {
    await logOrderEvent(tx, orderId, "invoice", `Invoice ${invoice.id} is void — not marked paid`, actor);
    return;
  }

  const plan = planInvoiceStatus(invoice.status as InvoiceStatus, "Paid", "Delivered");
  if (!plan.ok) return;
  await tx.invoice.update({
    where: { id: invoice.id },
    data: { status: "Paid", ...invoiceStamps(plan, invoice, now, staffId) },
  });
  await logOrderEvent(tx, orderId, "invoice", `Invoice ${invoice.id} ${invoice.status} → Paid on delivery`, actor);
}

/** Warranty statuses voided when the order is cancelled. Claimed / Replaced
 *  are service history and stay as they are. */
const VOIDABLE_WARRANTY = ["Active", "Expired"];

/**
 * A cancelled order (including a return after delivery) has no valid bill and
 * no warranty cover: the bill is voided, and so is every Active or Expired
 * warranty on it. Both are logged on the order.
 */
export async function voidOnCancel(
  tx: Tx,
  orderId: string,
  actor: StaffContext | null,
): Promise<void> {
  const invoice = await tx.invoice.findUnique({ where: { orderId } });
  if (invoice && invoice.status !== "Void") {
    await tx.invoice.update({ where: { id: invoice.id }, data: { status: "Void" } });
    await logOrderEvent(tx, orderId, "invoice", `Invoice ${invoice.id} ${invoice.status} → Void (order cancelled)`, actor);
  }
  const { count } = await tx.warranty.updateMany({
    where: { orderId, status: { in: VOIDABLE_WARRANTY } },
    data: { status: "Void" },
  });
  if (count > 0) {
    await logOrderEvent(
      tx,
      orderId,
      "warranty",
      `${count} warranty record${count === 1 ? "" : "s"} voided (order cancelled)`,
      actor,
    );
  }
}

/** Every bill/warranty consequence of an order changing status, in one place. */
export async function afterOrderStatusChange(
  tx: Tx,
  orderId: string,
  from: OrderStatus,
  to: OrderStatus,
  actor: StaffContext | null,
): Promise<void> {
  if (from === to) return;
  if (to === "Delivered") await settleInvoiceOnDelivery(tx, orderId, actor);
  if (to === "Cancelled") await voidOnCancel(tx, orderId, actor);
}
