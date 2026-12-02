import { Elysia, t } from "elysia";
import { productsQueryDto, type ProductSort } from "../../dtos/products.dto";
import { Prisma } from "../../generated/client";
import { prisma } from "../../lib/db";
import { DEFAULT_PAGE_SIZE, LIST_CAP } from "../../lib/rules";
import { notFound } from "../../lib/http";
import { productInclude, toPublicProduct } from "../../lib/serialize";

/**
 * Order for every sort that Prisma can express directly. Each ends on
 * `createdAt desc` (then `id`) so ties never shuffle between pages.
 *
 * `recommended` is the admin's arranged order and nothing else decides it:
 * within one category, Product.sort; across categories (the "All" view or a
 * whole sector), sections in their admin order, then categories in theirs,
 * then products by position. It used to fall back to newest-first outside a
 * single category, so a new upload jumped ahead of everything arranged.
 */
function orderFor(
  sort: Exclude<ProductSort, "priceLow" | "priceHigh">,
  oneCategory: boolean,
): Prisma.ProductOrderByWithRelationInput[] {
  const newest: Prisma.ProductOrderByWithRelationInput[] = [{ createdAt: "desc" }, { id: "asc" }];
  switch (sort) {
    case "popular":
      return [{ sold: "desc" }, ...newest];
    case "rating":
      return [{ rating: "desc" }, { sold: "desc" }, ...newest];
    case "newest":
      return newest;
    case "recommended":
      return oneCategory
        ? [{ sort: "asc" }, ...newest]
        : [
            { category: { section: { sort: "asc" } } },
            { category: { section: { name: "asc" } } },
            { category: { sort: "asc" } },
            { category: { name: "asc" } },
            { sort: "asc" },
            ...newest,
          ];
  }
}

/** One page of visible products ordered by effective price, same filters as the route. */
async function pageByPrice(args: {
  dir: "asc" | "desc";
  ids?: string[];
  q?: string;
  category?: string;
  section?: string;
  take: number;
  skip: number;
}) {
  const conds: Prisma.Sql[] = [Prisma.sql`p."visible" = true`];
  if (args.ids?.length) conds.push(Prisma.sql`p."id" IN (${Prisma.join(args.ids)})`);
  if (args.q) conds.push(Prisma.sql`p."name" ILIKE ${"%" + args.q.replace(/[\\%_]/g, "\\$&") + "%"}`);
  if (args.category) conds.push(Prisma.sql`c."name" = ${args.category}`);
  if (args.section) conds.push(Prisma.sql`s."name" = ${args.section}`);
  const dir = args.dir === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`;

  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT p."id"
    FROM "Product" p
    JOIN "Category" c ON c."id" = p."categoryId"
    JOIN "Section"  s ON s."id" = c."sectionId"
    WHERE ${Prisma.join(conds, " AND ")}
    ORDER BY CASE WHEN p."salePrice" > 0 THEN p."salePrice" ELSE p."price" END ${dir},
             p."createdAt" DESC, p."id" ASC
    LIMIT ${args.take} OFFSET ${args.skip}`;

  const order = rows.map((r) => r.id);
  if (order.length === 0) return [];
  const found = await prisma.product.findMany({
    where: { id: { in: order } },
    include: productInclude,
  });
  const byId = new Map(found.map((p) => [p.id, p]));
  return order.flatMap((id) => byId.get(id) ?? []);
}

/** Storefront catalog — only `visible` products, public fields only. */
export const publicProducts = new Elysia({ name: "routes/public/products", detail: { tags: ["Storefront"] } })
  .get(
    "/api/products",
    async ({ query, set }) => {
      const q = query.q?.trim();
      // Empty segments dropped so a trailing comma doesn't become an id that
      // matches nothing and silently shrinks the result.
      const ids = query.ids?.split(",").map((id) => id.trim()).filter(Boolean);
      const where = {
        visible: true,
        ...(ids?.length ? { id: { in: ids } } : {}),
        ...(q ? { name: { contains: q, mode: "insensitive" as const } } : {}),
        ...(query.category || query.section
          ? {
              category: {
                ...(query.category ? { name: query.category } : {}),
                ...(query.section ? { section: { name: query.section } } : {}),
              },
            }
          : {}),
      };

      /*
       * Newest first, and paged.
       *
       * This used to sort `createdAt: "asc"` under a flat 500-row cap, which is
       * the worst possible pairing: the cap dropped whatever sorted last, and
       * that was the newest stock. A shop with 4,499 visible products served
       * the oldest 500 and made the other 3,999 unreachable — they answered on
       * a direct URL but appeared in no listing and no search. Sorting
       * newest-first means the page the customer lands on is the stock we most
       * want to sell, and `offset` reaches the rest.
       */
      /*
       * An explicit id list sizes its own page. The caller named the rows it
       * wants, so defaulting to a screenful would answer a 60-id request with
       * 48 rows and no indication that the rest were dropped — the same silent
       * truncation the page default was introduced to fix at the other end.
       * LIST_CAP still bounds it.
       */
      const take = Math.min(query.limit ?? (ids?.length || DEFAULT_PAGE_SIZE), LIST_CAP);

      const sort: ProductSort = query.sort ?? "recommended";
      const skip = query.offset ?? 0;

      /*
       * Price sorts order by what the customer pays — `salePrice` when a sale
       * is set, else `price` (salePrice 0 = no sale; see salePriceFrom). That
       * is an expression Prisma's orderBy cannot express, so those two sorts
       * pick the page's ids in SQL and load the rows through Prisma as usual.
       * Every other sort is a plain orderBy.
       */
      const products =
        sort === "priceLow" || sort === "priceHigh"
          ? await pageByPrice({
              dir: sort === "priceLow" ? "asc" : "desc",
              ids,
              q,
              category: query.category,
              section: query.section,
              take,
              skip,
            })
          : await prisma.product.findMany({
              where,
              take,
              skip,
              orderBy: orderFor(sort, !!query.category),
              include: productInclude,
            });
      const total = await prisma.product.count({ where });

      /*
       * The total rides in a header rather than wrapping the body in
       * `{items,total}`: the response stays a plain array, so every existing
       * caller (cart, account, sitemap, the admin bridge) keeps working
       * unchanged and only the shop has to learn about paging.
       */
      set.headers["x-total-count"] = String(total);
      return products.map(toPublicProduct);
    },
    { query: productsQueryDto },
  )

  /*
   * The storefront's sector → category tree, with how many visible products
   * sit under each category.
   *
   * The shop used to derive its category list from whatever products were on
   * the current page. After paging (48 per page) that meant a category whose
   * products were all on page 2+ never appeared in the filter at all. This is
   * the full list, independent of paging; filtering itself goes through
   * GET /api/products?section=&category=.
   *
   * Categories with no visible product are dropped (a chip that leads to
   * "0 products" is a dead end), and so are sections left empty by that.
   * `q` scopes the counts to a search, so the numbers match the grid.
   */
  .get(
    "/api/sections",
    async ({ query }) => {
      const q = query.q?.trim();
      const productWhere = {
        visible: true,
        ...(q ? { name: { contains: q, mode: "insensitive" as const } } : {}),
      };
      const sections = await prisma.section.findMany({
        orderBy: [{ sort: "asc" }, { name: "asc" }],
        include: {
          categories: {
            orderBy: [{ sort: "asc" }, { name: "asc" }],
            include: { _count: { select: { products: { where: productWhere } } } },
          },
        },
      });
      return sections
        .map((s) => ({
          id: s.id,
          name: s.name,
          categories: s.categories
            .map((c) => ({
              id: c.id,
              name: c.name,
              svgLogo: c.svgLogo,
              count: c._count.products,
            }))
            .filter((c) => c.count > 0),
        }))
        .filter((s) => s.categories.length > 0);
    },
    { query: t.Object({ q: t.Optional(t.String({ maxLength: 120 })) }) },
  )

  .get("/api/products/:slug", async ({ params }) => {
    const product = await prisma.product.findUnique({
      where: { slug: params.slug },
      include: productInclude,
    });
    if (!product || !product.visible) throw notFound("Product");
    return toPublicProduct(product);
  });
