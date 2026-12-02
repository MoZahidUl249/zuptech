"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, ChevronsDown, ChevronsUp, GripVertical } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAdmin, type AdminProduct } from "@/lib/admin";
import { setAllProductOrder, setCategoryProductOrder } from "@/lib/admin-api";
import { Card, BtnPrimary, BtnGhost } from "../ui";

/** Which list is being arranged: one category, or the shop's "All products". */
export type OrderScope = { kind: "category"; id: string; name: string } | { kind: "all" };

type PositionKey = "sort" | "allSort";
const keyFor = (scope: OrderScope): PositionKey => (scope.kind === "all" ? "allSort" : "sort");

/**
 * Products in shop order for one position field — the server's own
 * `position ASC NULLS LAST, createdAt DESC`: placed products by position,
 * then unplaced ones (null) newest first. `products` arrives newest-first
 * from GET /admin/api/products, so a stable sort reproduces it exactly.
 */
export function inStoreOrder(products: AdminProduct[], key: PositionKey = "sort"): AdminProduct[] {
  const rank = (p: AdminProduct) => p[key] ?? Number.POSITIVE_INFINITY;
  return [...products].sort((a, b) => rank(a) - rank(b));
}

/**
 * Arrange the order products appear in on the shop — inside one category, or
 * in "All products" (a separate list). Placed products show first in this
 * order; anything not placed (new products) shows after them, newest first.
 *
 * Saved server-first (the button is the confirmation, like Rule B in
 * lib/admin.tsx) rather than staged through the Save engine: one write
 * renumbers the whole list, which is not a per-row diff. The result is then
 * `adopt`ed so the diff engine sees nothing to send. Because `adopt` replaces
 * the products list wholesale, it is refused while other edits are unsaved —
 * adopting would mark those edits as already sent.
 */
export function ProductOrderPanel({ scope, onClose }: { scope: OrderScope; onClose: () => void }) {
  const { state, adopt, pending } = useAdmin();
  const key = keyFor(scope);
  const title = scope.kind === "all" ? "All products" : scope.name;
  const scopeId = scope.kind === "all" ? null : scope.id;

  const inScope = useMemo(
    () => (scopeId === null ? state.products : state.products.filter((p) => p.categoryId === scopeId)),
    [state.products, scopeId],
  );
  const initial = useMemo(() => inStoreOrder(inScope, key).map((p) => p.id), [inScope, key]);
  // Which were placed when the panel opened; the rest are flagged.
  const placedAtOpen = useMemo(
    () => new Set(inScope.filter((p) => p[key] != null).map((p) => p.id)),
    [inScope, key],
  );

  const [order, setOrder] = useState<string[]>(initial);
  const [saving, setSaving] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);

  const byId = useMemo(() => new Map(state.products.map((p) => [p.id, p])), [state.products]);
  const unplacedCount = initial.length - placedAtOpen.size;
  const moved = order.join() !== initial.join();
  // Saving places every listed product, so it is worth doing even with the
  // order untouched while some are still unplaced.
  const changed = moved || unplacedCount > 0;
  const blocked = pending > 0;

  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length || from === to) return;
    setOrder((o) => {
      const next = [...o];
      const [id] = next.splice(from, 1);
      next.splice(to, 0, id);
      return next;
    });
  };

  const save = async () => {
    setSaving(true);
    try {
      const res =
        scopeId === null
          ? await setAllProductOrder(order)
          : await setCategoryProductOrder(scopeId, order);
      const pos = new Map<string, number>(res.ids.map((id: string, i: number) => [id, i + 1]));
      const scopeIds = new Set(inScope.map((p) => p.id));
      adopt({
        products: state.products.map((p) =>
          scopeIds.has(p.id) ? { ...p, [key]: pos.get(p.id) ?? null } : p,
        ),
      });
      toast(`Order saved for ${title}`);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the order");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="px-5 py-5 sm:px-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="max-w-prose">
          <p className="text-ui-sm font-bold uppercase tracking-[0.06em] text-zup-soft">
            Shop order · {title}
          </p>
          <p className="text-xs text-zup-soft">
            {scopeId === null
              ? "The order of the shop's “All products” view — separate from each category's order."
              : `The order of the ${title} category in the shop.`}{" "}
            Drag a row or use the arrows, then save. Products without a position (new ones) always
            show after the placed ones, newest first.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <BtnGhost onClick={() => setOrder(initial)} disabled={!moved || saving}>
            Undo changes
          </BtnGhost>
          <BtnGhost onClick={onClose} disabled={saving}>
            Close
          </BtnGhost>
          <BtnPrimary onClick={() => void save()} disabled={!changed || saving || blocked}>
            {saving ? "Saving…" : "Save order"}
          </BtnPrimary>
        </div>
      </div>

      {unplacedCount > 0 ? (
        <p className="mb-3 rounded-xl bg-zup-blue/6 px-3.5 py-2.5 text-ui-sm text-zup-body">
          {unplacedCount} product{unplacedCount === 1 ? " has" : "s have"} no position yet (marked
          &ldquo;Not placed&rdquo;) and {unplacedCount === 1 ? "shows" : "show"} last. Saving places
          everything in the order below.
        </p>
      ) : null}

      {blocked ? (
        <p
          role="alert"
          className="mb-3 rounded-xl bg-destructive/8 px-3.5 py-2.5 text-ui-sm font-semibold text-destructive"
        >
          You have unsaved changes elsewhere in the admin. Save or discard them first, then save
          this order.
        </p>
      ) : null}

      {order.length === 0 ? (
        <p className="py-6 text-center text-ui-sm text-zup-soft">No products here yet.</p>
      ) : (
        <ol className="flex max-h-[70vh] flex-col gap-1.5 overflow-y-auto">
          {order.map((id, i) => {
            const p = byId.get(id);
            if (!p) return null;
            return (
              <li
                key={id}
                draggable
                onDragStart={() => setDragId(id)}
                onDragEnd={() => setDragId(null)}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (dragId && dragId !== id) move(order.indexOf(dragId), i);
                }}
                className={cn(
                  "flex items-center gap-3 rounded-xl border border-zup-body/10 bg-white px-3 py-2",
                  dragId === id && "opacity-50",
                )}
              >
                <GripVertical className="h-4 w-4 shrink-0 cursor-grab text-zup-faint" aria-hidden />
                <span className="w-10 shrink-0 text-ui-sm font-bold tabular-nums text-zup-soft">
                  #{i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui-sm font-semibold">{p.name}</span>
                  <span className="block truncate text-xs text-zup-soft">
                    {p.sku}
                    {scopeId === null && p.category ? ` · ${p.category}` : ""}
                    {p.visible ? "" : " · hidden"}
                    {placedAtOpen.has(id) ? "" : " · Not placed"}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <OrderBtn label={`Move ${p.name} to top`} onClick={() => move(i, 0)} disabled={i === 0}>
                    <ChevronsUp className="h-4 w-4" aria-hidden />
                  </OrderBtn>
                  <OrderBtn label={`Move ${p.name} up`} onClick={() => move(i, i - 1)} disabled={i === 0}>
                    <ArrowUp className="h-4 w-4" aria-hidden />
                  </OrderBtn>
                  <OrderBtn
                    label={`Move ${p.name} down`}
                    onClick={() => move(i, i + 1)}
                    disabled={i === order.length - 1}
                  >
                    <ArrowDown className="h-4 w-4" aria-hidden />
                  </OrderBtn>
                  <OrderBtn
                    label={`Move ${p.name} to bottom`}
                    onClick={() => move(i, order.length - 1)}
                    disabled={i === order.length - 1}
                  >
                    <ChevronsDown className="h-4 w-4" aria-hidden />
                  </OrderBtn>
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}

function OrderBtn({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="grid h-8 w-8 place-items-center rounded-lg text-zup-soft hover:bg-zup-bg hover:text-zup-ink disabled:pointer-events-none disabled:opacity-30"
    >
      {children}
    </button>
  );
}
