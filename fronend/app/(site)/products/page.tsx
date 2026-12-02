import type { Metadata } from "next";
import Link from "next/link";
import { ProductsBrowser } from "@/components/products-browser";
import { getProductPage, getSections } from "@/lib/api";
import { DEFAULT_SORT, parseSort } from "@/lib/product-sort";
import { site , jsonLd } from "@/lib/site";

export const metadata: Metadata = {
  title: "Products — IPS, Solar, Stabilizers & Switchgear",
  description:
    "Buy power products in Bangladesh from ZUP TECH: IPS + battery combos, solar home systems, voltage stabilizers, transformers, switchgear panels and more. bKash, Nagad & Cash on Delivery. Professional setup available.",
  alternates: { canonical: "/products" },
  openGraph: {
    title: "Products | ZUP TECH",
    description:
      "IPS, solar systems, stabilizers, transformers and switchgear — engineered hardware with professional installation across Bangladesh.",
    url: `${site.url}/products`,
  },
};

/** Products per page. Matches DEFAULT_PAGE_SIZE in the backend's rules.ts. */
const PAGE_SIZE = 48;

/**
 * Page numbers to show: always the first and last, the current one and its
 * neighbours, and `null` for a gap — 1 … 4 5 6 … 20. Short runs show in full.
 */
function pageList(current: number, last: number): (number | null)[] {
  if (last <= 7) return Array.from({ length: last }, (_, i) => i + 1);
  const keep = new Set([1, last, current - 1, current, current + 1]);
  const out: (number | null)[] = [];
  for (let n = 1; n <= last; n++) {
    if (keep.has(n)) out.push(n);
    else if (out.at(-1) !== null) out.push(null);
  }
  return out;
}

export default async function ProductsPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    page?: string;
    section?: string;
    category?: string;
    sort?: string;
  }>;
}) {
  /*
   * One page of the catalog, not the whole thing.
   *
   * This page used to render every visible product server-side: 1.4 MB of HTML
   * per request at 500 rows, and it got slower as the shop grew. It served 15
   * requests a second while the home page served over a thousand, which made
   * one route the ceiling for the entire site and drove the storefront into
   * repeated out-of-memory restarts under load.
   *
   * Search goes to the server with the request, so it reaches the whole
   * catalog rather than filtering whatever happened to be on the page.
   */
  /*
   * Sector and category filter on the server too, for the same reason: the
   * chips used to filter only the 48 products on this page, and the category
   * list was built from them — so categories on later pages never showed.
   * The list now comes from GET /api/sections, independent of paging.
   */
  const { q, page, section, category, sort: sortParam } = await searchParams;
  const sort = parseSort(sortParam);
  const current = Math.max(1, Number(page) || 1);
  const [{ products, total }, sections] = await Promise.all([
    getProductPage({
      q,
      section,
      category,
      sort,
      limit: PAGE_SIZE,
      offset: (current - 1) * PAGE_SIZE,
    }),
    getSections(q),
  ]);
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const href = (n: number) =>
    `/products?${new URLSearchParams({
      ...(q ? { q } : {}),
      ...(section ? { section } : {}),
      ...(category ? { category } : {}),
      ...(sort !== DEFAULT_SORT ? { sort } : {}),
      ...(n > 1 ? { page: String(n) } : {}),
    })}`;

  const itemListJsonLd = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: "ZUP TECH product catalog",
    numberOfItems: products.length,
    itemListElement: products.map((p, i) => ({
      "@type": "ListItem",
      position: i + 1,
      url: `${site.url}/products/${p.slug}`,
      name: p.name,
    })),
  };

  return (
    <main>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLd(itemListJsonLd) }}
      />
      {/*
        Keyed on the query so a new search from the header remounts the
        browser. `initialQuery` only seeds useState, so without this a visitor
        already on /products could search again, watch the URL change, and see the
        same results — the state kept the first query forever. That was
        invisible while the page had its own search box; now that the header's
        is the only one on desktop, it is the search.
      */}
      <ProductsBrowser
        key={q ?? ""}
        products={products}
        total={total}
        sections={sections}
        section={section ?? "All"}
        category={category ?? "All"}
        sort={sort}
        initialQuery={q ?? ""}
      />

      {/*
        Paging is plain links, not a button that fetches: each page is its own
        URL, so it is shareable, indexable and survives a back button. Sector
        and category chips are URL params too, so paging keeps the filter.
      */}
      {lastPage > 1 && (
        <nav
          aria-label="Catalog pages"
          className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 pb-16 pt-2 text-ui-sm"
        >
          {current > 1 ? (
            <Link
              href={href(current - 1)}
              rel="prev"
              className="rounded-full border border-zup-line px-4 py-2 font-bold transition-colors hover:bg-zup-mist"
            >
              ← Previous
            </Link>
          ) : (
            <span />
          )}

          <span className="flex flex-col items-center gap-2">
            <span className="flex flex-wrap items-center justify-center gap-1">
              {pageList(current, lastPage).map((n, i) =>
                n === null ? (
                  <span key={`gap-${i}`} className="px-1 text-zup-body" aria-hidden>
                    …
                  </span>
                ) : n === current ? (
                  <span
                    key={n}
                    aria-current="page"
                    className="grid h-9 min-w-9 place-items-center rounded-full bg-zup-ink px-2 font-bold text-white"
                  >
                    {n}
                  </span>
                ) : (
                  <Link
                    key={n}
                    href={href(n)}
                    aria-label={`Page ${n}`}
                    className="grid h-9 min-w-9 place-items-center rounded-full px-2 font-bold transition-colors hover:bg-zup-mist"
                  >
                    {n}
                  </Link>
                ),
              )}
            </span>
            <span className="text-xs text-zup-body">
              Page {current} of {lastPage} · {total} products
            </span>
          </span>

          {current < lastPage ? (
            <Link
              href={href(current + 1)}
              rel="next"
              className="rounded-full border border-zup-line px-4 py-2 font-bold transition-colors hover:bg-zup-mist"
            >
              Next →
            </Link>
          ) : (
            <span />
          )}
        </nav>
      )}
    </main>
  );
}
