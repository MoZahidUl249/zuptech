-- Order.deliveredAt: when the order became Delivered. Reports count revenue
-- on it. Nullable, no default: metadata-only.
ALTER TABLE "Order" ADD COLUMN "deliveredAt" TIMESTAMP(3);
CREATE INDEX "Order_deliveredAt_idx" ON "Order"("deliveredAt");

-- Backfill from the order history: the last "… → Delivered" status event,
-- else the order's last update.
UPDATE "Order" o SET "deliveredAt" = COALESCE(
  (SELECT max(e."at") FROM "OrderEvent" e
    WHERE e."orderId" = o."id" AND e."kind" = 'status' AND e."detail" LIKE '%→ Delivered'),
  o."updatedAt")
WHERE o."status" = 'Delivered';

-- Apply the owner's billing rules (2026-12-02) to existing rows, once.
-- 1. Delivered = paid: a Draft/Issued bill on a delivered order becomes Paid,
--    with both dates (issue date kept when it exists).
UPDATE "Invoice" i SET
  "status" = 'Paid',
  "issuedAt" = COALESCE(i."issuedAt", o."deliveredAt"),
  "paidAt" = COALESCE(i."paidAt", o."deliveredAt")
FROM "Order" o
WHERE o."id" = i."orderId" AND o."status" = 'Delivered' AND i."status" IN ('Draft', 'Issued');

-- 2. A paid bill always has an issue date.
UPDATE "Invoice" SET "issuedAt" = COALESCE("issuedAt", "paidAt", "updatedAt")
WHERE "status" IN ('Issued', 'Paid') AND "issuedAt" IS NULL;

-- 3. Cancelled order: its bill is void, and so is warranty cover
--    (Claimed / Replaced are service history and stay).
UPDATE "Invoice" i SET "status" = 'Void'
FROM "Order" o
WHERE o."id" = i."orderId" AND o."status" = 'Cancelled' AND i."status" <> 'Void';
UPDATE "Warranty" w SET "status" = 'Void'
FROM "Order" o
WHERE o."id" = w."orderId" AND o."status" = 'Cancelled' AND w."status" IN ('Active', 'Expired');

-- 4. Delivered orders with no bill get one, Paid, numbered from the counter.
WITH missing AS (
  SELECT o."id", o."deliveredAt", row_number() OVER (ORDER BY o."number") AS n
  FROM "Order" o
  WHERE o."status" = 'Delivered' AND NOT EXISTS (SELECT 1 FROM "Invoice" i WHERE i."orderId" = o."id")
),
base AS (
  SELECT COALESCE((SELECT "value" FROM "Counter" WHERE "id" = 'invoice'), 1000) AS v
)
INSERT INTO "Invoice" ("id", "number", "orderId", "status", "issuedAt", "paidAt", "notes", "createdAt", "updatedAt")
SELECT 'INV-' || (base.v + missing.n), base.v + missing.n, missing."id", 'Paid',
       missing."deliveredAt", missing."deliveredAt", '', now(), now()
FROM missing, base;
INSERT INTO "Counter" ("id", "value")
SELECT 'invoice', COALESCE(max("number"), 1000) FROM "Invoice"
ON CONFLICT ("id") DO UPDATE SET "value" = GREATEST("Counter"."value", EXCLUDED."value");
