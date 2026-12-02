/**
 * Shop sort options. The value is sent to GET /api/products?sort= and sorted
 * on the server, before paging — so every page agrees with it. (It used to
 * re-sort only the 48 products of the current page in the browser, which made
 * "Price: low to high" show the cheapest of the newest 48.)
 *
 * Keep in step with `sort` in backend/src/dtos/products.dto.ts.
 */
export const PRODUCT_SORTS = [
  ["recommended", "Recommended"],
  ["popular", "Most popular"],
  ["newest", "Newest"],
  ["priceLow", "Price: low to high"],
  ["priceHigh", "Price: high to low"],
  ["rating", "Highest rated"],
] as const;

export type ProductSort = (typeof PRODUCT_SORTS)[number][0];

export const DEFAULT_SORT: ProductSort = "recommended";

/** A `?sort=` value from the URL, or the default when absent or unknown. */
export function parseSort(v: string | undefined): ProductSort {
  return PRODUCT_SORTS.some(([s]) => s === v) ? (v as ProductSort) : DEFAULT_SORT;
}
