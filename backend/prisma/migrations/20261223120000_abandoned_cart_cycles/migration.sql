BEGIN;

ALTER TABLE "Customer"
    ADD COLUMN "cartActivityAt" TIMESTAMP(3),
    ADD COLUMN "cartCycleId" TEXT;

-- Initialize existing carts using their actual last recorded activity.
-- Older carts may be immediately eligible once the operator enables the job.
UPDATE "Customer" AS c
SET "cartActivityAt" = activity."lastUpdatedAt",
    "cartCycleId" = 'migration:' || c."id"
FROM (
    SELECT "customerId", MAX("updatedAt") AS "lastUpdatedAt"
    FROM "CartItem"
    GROUP BY "customerId"
) AS activity
WHERE c."id" = activity."customerId";

CREATE INDEX "Customer_status_cartActivityAt_idx"
    ON "Customer"("status", "cartActivityAt");

-- Retain all previous wishlist-based reminder history without blocking real carts.
ALTER TABLE "CartAbandonedNotification"
    ADD COLUMN "cartCycleId" TEXT NOT NULL DEFAULT 'legacy',
    ADD COLUMN "claimToken" TEXT,
    ADD COLUMN "claimedAt" TIMESTAMP(3),
    ADD COLUMN "providerMessageId" TEXT;

ALTER TABLE "CartAbandonedNotification"
    ALTER COLUMN "cartCycleId" DROP DEFAULT;

DROP INDEX "CartAbandonedNotification_customerId_type_key";
CREATE UNIQUE INDEX "CartAbandonedNotification_customerId_cartCycleId_type_key"
    ON "CartAbandonedNotification"("customerId", "cartCycleId", "type");

COMMIT;
