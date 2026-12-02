import { Elysia } from "elysia";
import { pageOf } from "../../lib/paging";
import {
  createInvoiceDto,
  listInvoicesQueryDto,
  updateInvoiceDto,
} from "../../dtos/invoices.dto";
import { prisma } from "../../lib/db";
import { parseInvoiceStatus, parseOrderStatus } from "../../lib/rules";
import { conflict, notFound } from "../../lib/http";
import { logOrderEvent } from "../../lib/order-events";
import { nextId } from "../../lib/ids";
import { assertCan } from "../../lib/rbac";
import { toInvoice } from "../../lib/serialize";
import { staffGuard } from "./guard";
import { invoiceStamps, planInvoiceStatus } from "../../lib/billing";

/** Relations `toInvoice` needs — the document is rendered from the order. */
const invoiceInclude = {
  issuedBy: true,
  order: {
    include: {
      items: { include: { product: { select: { name: true, sku: true, slug: true } } } },
      preparedBy: true,
    },
  },
};

export const adminInvoices = new Elysia({
  name: "routes/admin/invoices",
  detail: { tags: ["Admin · Invoices"] },
})
  .use(staffGuard)

  .get(
    "/admin/api/invoices",
    async ({ query, staffCtx }) => {
      assertCan(staffCtx, "invoices", "view");

      const q = query.q?.trim();
      const invoices = await prisma.invoice.findMany({
        ...pageOf(query),
        where: {
          ...(query.status ? { status: query.status } : {}),
          ...(q
            ? {
                OR: [
                  { id: { contains: q, mode: "insensitive" } },
                  { orderId: { contains: q, mode: "insensitive" } },
                  { order: { name: { contains: q, mode: "insensitive" } } },
                  { order: { phone: { contains: q.replace(/[\s-]/g, "") } } },
                ],
              }
            : {}),
        },
        include: invoiceInclude,
        /*
         * Newest first by TIME, not by counter.
         *
         * `number` is a surrogate the Counter hands out, and sorting on it only
         * means "newest" while that counter has always been the sole source of
         * these rows. It stops being true the moment any row arrives with a
         * number from somewhere else — an import, a migration, a restored
         * backup, or a seeded fixture — and then the newest real row sorts
         * BELOW the imported block and falls off the end of LIST_CAP entirely.
         * That is not hypothetical: it hid a just-issued warranty behind 799
         * fixture rows numbered from 900000.
         *
         * In production the two orderings are identical, so this costs nothing
         * and removes the assumption.
         */
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      });
      return invoices.map(toInvoice);
    },
    { query: listInvoicesQueryDto },
  )

  .get("/admin/api/invoices/:id", async ({ params, staffCtx }) => {
    assertCan(staffCtx, "invoices", "view");

    const invoice = await prisma.invoice.findUnique({
      where: { id: params.id },
      include: invoiceInclude,
    });
    if (!invoice) throw notFound("Invoice");
    return toInvoice(invoice);
  })

  /** Raise a Draft invoice against an existing order. One per order. */
  .post(
    "/admin/api/invoices",
    async ({ body, staffCtx, set }) => {
      assertCan(staffCtx, "invoices", "manage");

      const order = await prisma.order.findUnique({
        where: { id: body.orderId },
        select: { id: true, status: true, invoice: { select: { id: true } } },
      });
      if (!order) throw notFound("Order");
      if (order.status === "Cancelled") {
        throw conflict(`Order ${order.id} is cancelled — it can't get a new bill`);
      }
      if (order.invoice) {
        throw conflict(`Order ${order.id} already has invoice ${order.invoice.id}`);
      }

      const invoice = await prisma.$transaction(async (tx) => {
        const { id, number } = await nextId(tx, "invoice");
        const created = await tx.invoice.create({
          data: {
            id,
            number,
            orderId: order.id,
            notes: body.notes ?? "",
          },
          include: invoiceInclude,
        });
        await logOrderEvent(tx, order.id, "invoice", `Invoice ${id} created`, staffCtx);
        return created;
      });

      set.status = 201;
      return toInvoice(invoice);
    },
    { body: createInvoiceDto },
  )

  /**
   * Status/notes change. Issued and Paid stamp their timestamps the first time
   * they are reached and keep them afterwards — an invoice that was issued on
   * the 3rd is still an invoice issued on the 3rd after it is paid. There is
   * deliberately no DELETE: a raised invoice is voided, never erased.
   */
  .patch(
    "/admin/api/invoices/:id",
    async ({ params, body, staffCtx }) => {
      assertCan(staffCtx, "invoices", "manage");

      const existing = await prisma.invoice.findUnique({
        where: { id: params.id },
        include: { order: { select: { status: true } } },
      });
      if (!existing) throw notFound("Invoice");

      const now = new Date();
      // Draft → Issued → Paid, Void any time and final (lib/billing.ts).
      const plan =
        body.status === undefined
          ? null
          : planInvoiceStatus(
              parseInvoiceStatus(existing.status),
              body.status,
              parseOrderStatus(existing.order.status),
            );
      if (plan && !plan.ok) throw conflict(plan.reason);
      const statusChanged = plan?.ok === true && plan.changed;

      const updated = await prisma.$transaction(async (tx) => {
        const saved = await tx.invoice.update({
          where: { id: existing.id },
          data: {
            ...(statusChanged ? { status: body.status } : {}),
            ...(body.notes !== undefined ? { notes: body.notes } : {}),
            ...(plan?.ok && plan.changed ? invoiceStamps(plan, existing, now, staffCtx.staff.id) : {}),
          },
          include: invoiceInclude,
        });

        if (statusChanged) {
          await logOrderEvent(
            tx,
            existing.orderId,
            "invoice",
            `Invoice ${existing.id} ${existing.status} → ${body.status}`,
            staffCtx,
          );
        }
        return saved;
      });

      return toInvoice(updated);
    },
    { body: updateInvoiceDto },
  );
