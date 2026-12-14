-- #328 / D-68: state of the central bus allow list per CloudAccount (written only by the alarm engine) and a one-time backfill.
-- Columns are only added (nullable, no default); rolling code back leaves them unused. Allowed = busAllowedAt set and busRemovedAt null.
ALTER TABLE "CloudAccount"
  ADD COLUMN "busAllowedAt" TIMESTAMPTZ(3),
  ADD COLUMN "busRemovedAt" TIMESTAMPTZ(3),
  ADD COLUMN "busLastFailedAt" TIMESTAMPTZ(3),
  ADD COLUMN "busLastCode" VARCHAR(40),
  ADD COLUMN "busFailAuditedAt" TIMESTAMPTZ(3);

-- Backfill (once): the accounts of a customer whose offboarding step ACCOUNTS_DISABLED is already DONE are disabled, so the
-- engine's remove sweep finds them. Other customers are not touched. Not reverted by a rollback (the step is DONE, D-43).
UPDATE "CloudAccount" SET "disabled" = true, "updatedAt" = now()
WHERE "disabled" = false
  AND "customerId" IN (SELECT "customerId" FROM "CustomerOffboarding" WHERE "steps"->'ACCOUNTS_DISABLED'->>'state' = 'DONE');
