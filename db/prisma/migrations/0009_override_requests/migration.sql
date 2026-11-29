-- Cover and swap requests (D-28 shift handover, D-41 roles; overrides API). Only additions: code that does not know the new columns keeps working.
--
-- Override.fromContactId: who gives the shift up (the holder when the request was made). NULL on rows written before this migration.
--   ON DELETE CASCADE like contactId (the retention purge needs no change); the API refuses to delete a contact that is named here (IN_USE).
-- Override.expiresAt: a PENDING request counts as EXPIRED from this time on. EXPIRED is computed, never stored (no enum change). NULL = old row, never expires.
-- Override.pairId: the second row of a SWAP points at the main row. CASCADE: deleting the main row deletes its pair. At most one pair per main row (unique).
-- Override.respondedBy: User id of who accepted or declined (no foreign key, like createdBy).

-- AlterTable
ALTER TABLE "Override" ADD COLUMN "fromContactId" TEXT,
ADD COLUMN "expiresAt" TIMESTAMPTZ(3),
ADD COLUMN "pairId" TEXT,
ADD COLUMN "respondedBy" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Override_pairId_key" ON "Override"("pairId");

-- CreateIndex
CREATE INDEX "Override_fromContactId_idx" ON "Override"("fromContactId");

-- AddForeignKey
ALTER TABLE "Override" ADD CONSTRAINT "Override_fromContactId_fkey" FOREIGN KEY ("fromContactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Override" ADD CONSTRAINT "Override_pairId_fkey" FOREIGN KEY ("pairId") REFERENCES "Override"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written constraints (Prisma cannot express them). The table holds no rows that could break them (dev DB: none, seed: none).
ALTER TABLE "Override" ADD CONSTRAINT "Override_range_chk" CHECK ("startAt" < "endAt");
ALTER TABLE "Override" ADD CONSTRAINT "Override_pair_chk" CHECK ("pairId" IS NULL OR "pairId" <> "id");
