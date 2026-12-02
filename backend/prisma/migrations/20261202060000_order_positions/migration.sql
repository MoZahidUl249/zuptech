-- Product positions become "set or not": NULL = not placed (shown last).
-- 0 meant the same thing before, so it is converted, not kept: a 0 would
-- sort BEFORE #1 under ASC NULLS LAST.
ALTER TABLE "Product" ALTER COLUMN "sort" DROP NOT NULL;
ALTER TABLE "Product" ALTER COLUMN "sort" DROP DEFAULT;
UPDATE "Product" SET "sort" = NULL WHERE "sort" = 0;

-- Separate position for the "All products" view. Nullable, no default:
-- metadata-only, no table rewrite.
ALTER TABLE "Product" ADD COLUMN "allSort" INTEGER;
CREATE INDEX "Product_allSort_idx" ON "Product"("allSort");
