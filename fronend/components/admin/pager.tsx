"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

export const PAGE_SIZES = [25, 50, 100] as const;

/**
 * One page of an already-filtered list.
 *
 * Filters and search run over EVERY row (the admin loads all of them — see
 * allPages in lib/admin-http.ts); this only decides which slice is drawn.
 * `resetKey` changes whenever the filters do, which sends the view back to
 * page 1 — otherwise narrowing a search from page 7 shows an empty page.
 * The page also clamps when the list shrinks under it (e.g. a row deleted).
 */
export function usePaged<T>(
  rows: T[],
  resetKey: string,
  initialSize: number = PAGE_SIZES[0],
) {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(initialSize);
  const pages = Math.max(1, Math.ceil(rows.length / size));

  // Back to page 1 when the filters or the page size change. Adjusted during
  // render (React's pattern for state derived from props), not in an effect,
  // so the wrong page is never drawn first.
  const key = `${resetKey}|${size}`;
  const [seenKey, setSeenKey] = useState(key);
  if (seenKey !== key) {
    setSeenKey(key);
    setPage(1);
  }
  const current = Math.min(page, pages);

  const pageRows = useMemo(
    () => rows.slice((current - 1) * size, current * size),
    [rows, current, size],
  );

  return {
    pageRows,
    pager: { page: current, pages, size, total: rows.length, setPage, setSize },
  };
}

type PagerState = ReturnType<typeof usePaged>["pager"];

/** Page numbers to show: first, last, current ±1, and gaps — 1 … 4 5 6 … 20. */
export function pageList(current: number, last: number): (number | null)[] {
  if (last <= 7) return Array.from({ length: last }, (_, i) => i + 1);
  const keep = new Set([1, last, current - 1, current, current + 1]);
  const out: (number | null)[] = [];
  for (let n = 1; n <= last; n++) {
    if (keep.has(n)) out.push(n);
    else if (out.at(-1) !== null) out.push(null);
  }
  return out;
}

/** Controls under a table: "1–25 of 312", page numbers, rows per page. */
export function Pager({ pager, label }: { pager: PagerState; label: string }) {
  const { page, pages, size, total, setPage, setSize } = pager;
  if (total === 0) return null;
  const from = (page - 1) * size + 1;
  const to = Math.min(page * size, total);

  return (
    <nav
      aria-label={`${label} pages`}
      className="flex flex-wrap items-center justify-between gap-3 px-3 pt-3 pb-1 text-ui-sm"
    >
      <span className="text-zup-gray tabular-nums">
        {from}–{to} of {total} {label}
      </span>

      {pages > 1 ? (
        <span className="flex items-center gap-1">
          <PageBtn
            label="Previous page"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </PageBtn>
          {pageList(page, pages).map((n, i) =>
            n === null ? (
              <span
                key={`gap-${i}`}
                className="px-1 text-zup-faint"
                aria-hidden
              >
                …
              </span>
            ) : (
              <PageBtn
                key={n}
                label={`Page ${n}`}
                current={n === page}
                onClick={() => setPage(n)}
              >
                {n}
              </PageBtn>
            ),
          )}
          <PageBtn
            label="Next page"
            disabled={page === pages}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight className="h-4 w-4" aria-hidden />
          </PageBtn>
        </span>
      ) : null}

      <label className="flex items-center gap-2 text-zup-gray">
        Rows
        <select
          value={size}
          onChange={(e) => setSize(Number(e.target.value))}
          className="cursor-pointer rounded-lg border border-zup-body/10 bg-white px-2 py-1 font-semibold text-zup-body"
          aria-label={`${label} per page`}
        >
          {PAGE_SIZES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
    </nav>
  );
}

function PageBtn({
  label,
  current,
  disabled,
  onClick,
  children,
}: {
  label: string;
  current?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-current={current ? "page" : undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "grid h-9 min-w-9 place-items-center rounded-lg px-2 font-bold tabular-nums transition-colors disabled:pointer-events-none disabled:opacity-30",
        current ? "bg-zup-ink text-white" : "text-zup-body hover:bg-zup-bg",
      )}
    >
      {children}
    </button>
  );
}

/**
 * Render-prop wrapper: pages `rows` and draws the controls under whatever the
 * child renders. A component rather than the hook so it can sit below an
 * early return in a screen (hooks can't).
 */
export function Paged<T>({
  rows,
  resetKey,
  label,
  children,
}: {
  rows: T[];
  resetKey: string;
  label: string;
  children: (pageRows: T[]) => React.ReactNode;
}) {
  const { pageRows, pager } = usePaged(rows, resetKey);
  return (
    <>
      {children(pageRows)}
      <Pager pager={pager} label={label} />
    </>
  );
}
