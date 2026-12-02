-- Product.sort: admin-set position inside its category.
-- Additive and safe on a live table: a NOT NULL column with a constant
-- default is a metadata-only change in Postgres 11+ (no table rewrite), and
-- every existing row reads 0 ("never placed"), which keeps today's
-- newest-first order until an admin reorders a category.
ALTER TABLE "Product" ADD COLUMN "sort" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "Product_categoryId_sort_idx" ON "Product"("categoryId", "sort");
