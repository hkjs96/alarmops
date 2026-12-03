-- #39: state for the D-44 watcher and the D-46 10:00 digest (DATA-MODEL §6, §7). Only additions plus two relaxed NOT NULLs.
--
--   MonitorAlertState  one row per watched name (heartbeat names, `holiday-data`). Global: no customerId.
--   DigestDelivery     one row per (KST business day, kind, target); the INSERT ... ON CONFLICT DO NOTHING claim is the
--                      at-most-once guard (a failed send keeps its row). Global: no customerId.
--   SlackMessage.idempotencyKey   NULL on existing rows; unique, so the adapter can find "already sent" by key.
--   NotificationChannel.scopeType / scopeId   nullable, only for the MSP-wide channel (customerId IS NULL, the D-46 digest
--                      channel). CHECK below keeps "no customer <=> no scope"; existing rows all have a customer and a scope.

-- CreateEnum
CREATE TYPE "MonitorState" AS ENUM ('OK', 'PROBLEM');

-- CreateEnum
CREATE TYPE "DigestKind" AS ENUM ('SLACK', 'EMAIL');

-- CreateEnum
CREATE TYPE "DigestStatus" AS ENUM ('CLAIMED', 'SENT', 'FAILED');

-- AlterTable
ALTER TABLE "NotificationChannel" ALTER COLUMN "scopeType" DROP NOT NULL,
ALTER COLUMN "scopeId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "SlackMessage" ADD COLUMN     "idempotencyKey" TEXT;

-- CreateTable
CREATE TABLE "MonitorAlertState" (
    "name" TEXT NOT NULL,
    "state" "MonitorState" NOT NULL,
    "openedAt" TIMESTAMPTZ(3),
    "lastSentAt" TIMESTAMPTZ(3),

    CONSTRAINT "MonitorAlertState_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "DigestDelivery" (
    "businessDay" DATE NOT NULL,
    "kind" "DigestKind" NOT NULL,
    "targetId" TEXT NOT NULL,
    "slackTs" TEXT,
    "providerMessageId" TEXT,
    "sentAt" TIMESTAMPTZ(3),
    "status" "DigestStatus" NOT NULL,

    CONSTRAINT "DigestDelivery_pkey" PRIMARY KEY ("businessDay","kind","targetId")
);

-- CreateIndex
CREATE UNIQUE INDEX "SlackMessage_idempotencyKey_key" ON "SlackMessage"("idempotencyKey");

-- Hand-written constraints (Prisma cannot express them).
-- A channel row either belongs to a customer scope (all three set) or is the MSP-wide channel (none set).
ALTER TABLE "NotificationChannel" ADD CONSTRAINT "NotificationChannel_scope_chk" CHECK (
  ("customerId" IS NULL AND "scopeType" IS NULL AND "scopeId" IS NULL)
  OR ("customerId" IS NOT NULL AND "scopeType" IS NOT NULL AND "scopeId" IS NOT NULL));
-- UQ(scopeType, scopeId, kind, slackChannelId) never fires when scopeType is NULL: one MSP-wide row per Slack channel instead.
CREATE UNIQUE INDEX "NotificationChannel_msp_channel_key" ON "NotificationChannel"("kind", "slackChannelId") WHERE "customerId" IS NULL;

-- D-40: ROW LEVEL SECURITY on the new tables, no policies, not FORCEd (the owner bypasses it).
ALTER TABLE "MonitorAlertState" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DigestDelivery" ENABLE ROW LEVEL SECURITY;
