-- #39 follow-up: an MSP-wide channel row (customerId NULL) can be ENABLED only when it has been verified (verifiedAt set).
-- The API already refuses PATCH enabled:true without verifiedAt (409 NOT_VERIFIED); this makes the database refuse it too.
--
-- Existing rows that would violate the new CHECK are made safe first, in this same migration (one implicit transaction):
-- an MSP row that is enabled but never verified is switched OFF (enabled = false). Nothing is deleted and verifiedAt is not
-- invented; the operator tests the channel in the console and turns it on again. Customer rows are not touched.
UPDATE "NotificationChannel" SET "enabled" = false WHERE "customerId" IS NULL AND "enabled" AND "verifiedAt" IS NULL;

ALTER TABLE "NotificationChannel" ADD CONSTRAINT "NotificationChannel_msp_enabled_verified_chk"
  CHECK ("customerId" IS NOT NULL OR NOT "enabled" OR "verifiedAt" IS NOT NULL);
