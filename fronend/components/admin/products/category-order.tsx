"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, ChevronsDown, ChevronsUp, GripVertical } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAdmin, type AdminProduct } from "@/lib/admin";
import { setCategoryProductOrder } from "@/lib/admin-api";
import { Card, BtnPrimary, BtnGhost } from "../ui";

/**
 * A category's products in storefront order — the server's own
 * `sort asc, createdAt desc`. New products are created at the end of their
 * category (max + 1), so 0 only remains on rows from before ordering existed.
 * `products` arrives newest-first from GET /admin/api/products, so a stable
 * sort on `sort` reproduces that exactly.
 */
export function inStoreOrder(products: AdminProduct[]): AdminProduct[] {
  return [...products].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
}

/**
 * Arrange the order a category's products appear in on the storefront
 * ("Recommended" sort on the category page).
 *
 * Saved server-first (the button is the confirmation, like Rule B in
 * lib/admin.tsx) rather than staged through the Save engine: the write
 * renumbers every product in the category at once, which is not a per-row
 * diff. The result is then `adopt`ed so the diff engine sees nothing to send.
 * Because `adopt` replaces the products list wholesale, it is refused while
 * other edits are unsaved — adopting would mark those edits as already sent.
 */
export function CategoryOrderPanel({
  categoryId,
  categoryName,
  onClose,
}: {
  categoryId: string;
  categoryName: string;
  onClose: () => void;
}) {
  const { state, adopt, pending } = useAdmin();
  const initial = useMemo(
    () => inStoreOrder(state.products.filter((p) => p.categoryId === categoryId)).map((p) => p.id),
    [state.products, categoryId],
  );
  const [order, setOrder] = useState<string[]>(initial);
  const [saving, setSaving] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);

  const byId = useMemo(() => new Map(state.products.map((p) => [p.id, p])), [state.products]);
  const changed = order.join() !== initial.join();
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
      const res = await setCategoryProductOrder(categoryId, order);
      const pos = new Map(res.ids.map((id, i) => [id, i + 1]));
      adopt({
        products: state.products.map((p) => (pos.has(p.id) ? { ...p, sort: pos.get(p.id)! } : p)),
      });
      toast(`Order saved for ${categoryName}`);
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
        <div>
          <p className="text-ui-sm font-bold uppercase tracking-[0.06em] text-zup-soft">
            Storefront order · {categoryName}
          </p>
          <p className="text-xs text-zup-soft">
            Drag a row, or use the arrows. The shop shows this order on the {categoryName}{" "}
            page and in &ldquo;All products&rdquo;. New products join at the end — they never
            jump ahead of your order.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <BtnGhost onClick={() => setOrder(initial)} disabled={!changed || saving}>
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

      {blocked ? (
        <p
          role="alert"
          className="mb-3 rounded-xl bg-destructive/8 px-3.5 py-2.5 text-ui-sm font-semibold text-destructive"
        >
          You have unsaved changes elsewhere in the admin. Save or discard them first, then
          save this order.
        </p>
      ) : null}

      {order.length === 0 ? (
        <p className="py-6 text-center text-ui-sm text-zup-soft">No products in this category yet.</p>
      ) : (
        <ol className="flex flex-col gap-1.5">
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
                <span className="w-8 shrink-0 text-ui-sm font-bold tabular-nums text-zup-soft">
                  #{i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui-sm font-semibold">{p.name}</span>
                  <span className="block truncate text-xs text-zup-soft">
                    {p.sku}
                    {p.visible ? "" : " · hidden"}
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
