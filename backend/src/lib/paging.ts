import { t } from "elysia";
import { LIST_CAP } from "./rules";

/**
 * `limit` / `offset` for admin list endpoints.
 *
 * Every admin list used to be `take: LIST_CAP` (500) with no way past it, so
 * the 501st order, customer or invoice silently vanished from the panel. Now
 * a page is still at most LIST_CAP rows, and the admin asks for the next page
 * until one comes back short (see fetchAllPages in the frontend). Each list's
 * orderBy ends on `id` so pages never overlap or skip a row when timestamps
 * tie.
 */
export const pageQueryFields = {
  limit: t.Optional(t.Integer({ minimum: 1, maximum: LIST_CAP })),
  offset: t.Optional(t.Integer({ minimum: 0 })),
};

export const pageQueryDto = t.Object(pageQueryFields);

/** Prisma `take`/`skip` for one page; defaults to the first LIST_CAP rows. */
export function pageOf(query: { limit?: number; offset?: number } | undefined): {
  take: number;
  skip: number;
} {
  return { take: Math.min(query?.limit ?? LIST_CAP, LIST_CAP), skip: query?.offset ?? 0 };
}
