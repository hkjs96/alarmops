-- Least-privilege login roles for the two AWS services (D-15, API-CONTRACT B10). Guide: docs/SETUP-PROD-DB.md
--
--   alarmops_engine  the alarm engine Lambda (services/alarm-engine, psycopg, secret EngineDbSecret)
--   alarmops_ingest  the ingest Lambdas webhook / eventbridge / consumer (services/ingest -> packages/store-sql
--                    SqlIngestStore, secret IngestDbSecret)
--   alarmops_monitor the D-44 watcher and the D-46 10:00 digest Lambda (D-56 12/3 addendum, secret MonitorDbSecret)
--
-- Run as the TABLE OWNER (Supabase: `postgres`), AFTER `prisma migrate deploy`, in the Supabase SQL Editor or with psql.
-- Safe to run again: it resets all three roles' table privileges and grants them anew. Run it again after any migration that
-- adds a table or column one of these services uses. db/scripts/test-roles.mjs pins the exact table- and column-level
-- privileges below (a change here without the same change there fails CI). It does NOT read the service code: it runs
-- copies of its statements, so a service that starts using a new table or column is only caught when someone updates
-- those copies. Review changes to pg_repository.py / ingestRepo.ts against this file.
--
-- NO PASSWORD IS IN THIS FILE. The roles are created with LOGIN but without a password, so nobody can log in as them
-- until a person sets one (docs/SETUP-PROD-DB.md, step 3):  ALTER ROLE alarmops_engine PASSWORD '<generated>';
--
-- RLS (D-40): every table has RLS on, no policies, not FORCEd. Only the owner bypasses that. A login role that is not the
-- owner would read 0 rows and fail every write, grants or not. These roles carry BYPASSRLS so that their GRANTs (below)
-- are the one and only limit. This adds no policy, so D-40 and db/scripts/check-rls.mjs stay true as written. BYPASSRLS
-- does NOT widen anything: it skips row filters, not table privileges. A table not granted below is still "permission
-- denied". The alternative (a policy per table and role, `USING (true)`) would filter nothing, add ~30 policies that
-- check-rls.mjs forbids, and need a new decision. If the host refuses `BYPASSRLS` in CREATE ROLE, stop and ask
-- (docs/SETUP-PROD-DB.md, "막혔을 때").
--
-- No sequence is granted: neither service writes a table with a SERIAL column (Incident, IncidentEvent, NotificationJob,
-- NotificationLog, IdempotencyKey are console / tick tables). No function, no schema CREATE, no DELETE except where listed.

-- ---------------------------------------------------------------------------------------------------------- roles
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['alarmops_engine', 'alarmops_ingest', 'alarmops_monitor'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I LOGIN', r);
    END IF;
    -- The attributes are stated every time, so a role that was changed by hand is put back.
    -- SUPERUSER / REPLICATION are not named: on Supabase the owner (`postgres`) is not a superuser, and naming either
    -- attribute in ALTER ROLE, even NOSUPERUSER, is refused (42501). CREATE ROLE leaves both off; the check below stops
    -- the script if either is on.
    EXECUTE format('ALTER ROLE %I LOGIN NOCREATEDB NOCREATEROLE BYPASSRLS NOINHERIT CONNECTION LIMIT 20', r);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r AND (rolsuper OR rolreplication)) THEN
      RAISE EXCEPTION 'role % has SUPERUSER or REPLICATION; remove it as a superuser, then run this file again', r;
    END IF;
    -- Reset: nothing carried over from an earlier version of this file.
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
    EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
    EXECUTE format('REVOKE ALL ON SCHEMA public FROM %I', r);
    EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', r);
    -- A bound for a statement that hangs; the drivers set their own, shorter limits per transaction.
    EXECUTE format('ALTER ROLE %I SET statement_timeout = ''30s''', r);
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------------- alarmops_engine (B10, section 7)
-- Source: services/alarm-engine/src/alarm_engine/pg_repository.py (every statement of it is exercised by the CI test).
-- Reads the whole row (`SELECT *`) of the tables below. Writes only what the contract says it writes.
GRANT SELECT ON "Customer", "CloudAccount", "Resource", "ManagedAlarm", "ThresholdDefault", "ThresholdChange",
                "AlarmSyncRun", "RemediationPolicy", "RemediationRequest", "CustomerOffboarding" TO alarmops_engine;
-- CloudAccount: role status, last check, first/last event time and the five bus allow-list columns (D-68) only (never
-- roleArn / externalId / disabled / connectionPurgedAt / enabled flags: the console owns those). firstEventAt / lastEventAt:
-- record_account_event (CloudTrail tag events, #154). bus*: record_bus_allowed / record_bus_failed / record_bus_removed.
GRANT UPDATE ("readerStatus", "alarmWriterStatus", "tagWriterStatus", "remediatorStatus", "lastCheckedAt", "updatedAt",
              "firstEventAt", "lastEventAt", "busAllowedAt", "busRemovedAt", "busLastFailedAt", "busLastCode", "busFailAuditedAt")
  ON "CloudAccount" TO alarmops_engine;
-- AuditLog: INSERT of nine columns only (account.bus_allow_* rows, D-68). No SELECT / UPDATE / DELETE, so the engine cannot read
-- or change an existing row and its INSERT must not use RETURNING (that needs SELECT: 42501). The id is made by the engine.
-- `action` is free text: the database cannot limit it.
GRANT INSERT ("id", "at", "customerId", "actorType", "actorId", "action", "targetType", "targetId", "after")
  ON "AuditLog" TO alarmops_engine;
-- Resource and ManagedAlarm: upsert (INSERT ... ON CONFLICT DO UPDATE). ManagedAlarm rows are also removed.
-- Insert is table-wide (a new row is the engine's own). UPDATE is limited to the SET list of the upsert, so id, customerId
-- and cloudAccountId of an existing row cannot be rewritten.
GRANT INSERT ON "Resource", "ManagedAlarm" TO alarmops_engine;
GRANT UPDATE ("resourceArn", "name", "tags", "monitoringTag", "monitoringState", "needsReviewSince", "needsReviewReason",
              "monitoringTagSetBy", "lastSeenAt", "discoveryRunId", "updatedAt") ON "Resource" TO alarmops_engine;
GRANT UPDATE ("alarmName", "alarmArn", "region", "severity", "severityManual", "threshold", "thresholdSource", "consoleThreshold",
              "evalM", "evalN", "evalSource", "comparison", "statistic", "period", "treatMissingData", "driftStatus",
              "driftDetail", "lastSyncedAt", "version") ON "ManagedAlarm" TO alarmops_engine;
GRANT DELETE ON "ManagedAlarm" TO alarmops_engine;
-- ThresholdChange is append-only for everybody: the engine only closes its apply status.
GRANT UPDATE ("applyStatus", "error") ON "ThresholdChange" TO alarmops_engine;
GRANT INSERT ON "AlarmSyncRun" TO alarmops_engine;
GRANT UPDATE ("status", "heartbeatAt", "counts", "error", "finishedAt") ON "AlarmSyncRun" TO alarmops_engine;
-- RemediationRequest: creates NOTIFIED / PENDING_APPROVAL rows, moves EXECUTING -> SUCCEEDED / FAILED.
-- The INSERT is limited to the columns of the engine's INSERT: NOT decidedBy, decidedAt, decisionVia, so a stolen engine
-- credential cannot write an "approved" row. The table's CHECK RemediationRequest_decided_chk (0001_init) rejects status
-- APPROVED / EXECUTING / SUCCEEDED / FAILED while decidedBy / decidedAt are NULL, so those statuses cannot be inserted either.
-- Residual (needs a backend migration, not done here): `status` has to stay insertable and updatable, and the CHECK does not
-- stop an UPDATE of status to APPROVED on a row that a person already decided (for example REJECTED -> APPROVED). A trigger
-- that allows only the engine's transitions (EXECUTING -> SUCCEEDED / FAILED) would close that.
GRANT INSERT ("id", "customerId", "cloudAccountId", "resourceId", "trigger", "action", "status", "requestedAt", "expiresAt")
  ON "RemediationRequest" TO alarmops_engine;
GRANT UPDATE ("status", "result", "version", "executedAt") ON "RemediationRequest" TO alarmops_engine;
-- CustomerOffboarding: the ALARMS_DELETED step (D-43), the step-5 BUS_ALLOWLIST_REMOVED auto DONE (D-68) and completedAt only.
GRANT UPDATE ("steps", "completedAt") ON "CustomerOffboarding" TO alarmops_engine;

-- ---------------------------------------------------------------------------------- alarmops_ingest (SqlIngestStore)
-- Source: packages/store-sql/src/ingestRepo.ts (+ tickRepo.ts loadPolicy / maintenanceWindows / closeGroup).
-- Customer and CloudAccount: only the columns the lookups read (no externalId, no role ARNs).
GRANT SELECT ("id", "status") ON "Customer" TO alarmops_ingest;
GRANT SELECT ("id", "customerId", "awsAccountId") ON "CloudAccount" TO alarmops_ingest;
-- #338: the EventBridge normalizer rejects disabled / purged accounts, so it reads those two flags (no externalId, no writes).
GRANT SELECT ("disabled", "connectionPurgedAt") ON "CloudAccount" TO alarmops_ingest;
-- CloudAccount event times (#154): insertRawEvent stamps firstEventAt/lastEventAt (reads them in SET/WHERE, so SELECT too).
GRANT SELECT ("firstEventAt", "lastEventAt"), UPDATE ("firstEventAt", "lastEventAt") ON "CloudAccount" TO alarmops_ingest;
GRANT SELECT ON "IntegrationSource", "SeverityMapping", "SuppressionPolicy", "MaintenanceWindow" TO alarmops_ingest;
GRANT UPDATE ("lastReceivedAt") ON "IntegrationSource" TO alarmops_ingest;
GRANT INSERT ON "IngestRejection" TO alarmops_ingest;
GRANT SELECT, INSERT ON "OffboardResidual" TO alarmops_ingest;
GRANT UPDATE ("firstAt", "lastAt", "count") ON "OffboardResidual" TO alarmops_ingest;
GRANT SELECT, INSERT ON "RawEvent", "Alert", "AlertGroup" TO alarmops_ingest;
GRANT UPDATE ("decision", "decisionReason", "groupId") ON "RawEvent" TO alarmops_ingest;
GRANT UPDATE ("fingerprintVersion", "sourceId", "awsAccountId", "region", "resourceType", "metricKey", "namespace", "title",
              "status", "severity", "severityRaw", "value", "threshold", "comparison", "lastNotifiedAt", "episodeOpen",
              "episodeStartedAt", "episodeNotified", "recentEpisodes", "quarantinedUntil", "fireCount", "lastEventAt", "version")
  ON "Alert" TO alarmops_ingest;
GRANT UPDATE ("status", "closedAt", "sweptReason", "version", "deliveredAt") ON "AlertGroup" TO alarmops_ingest;

-- -------------------------------------------------------------------------------- alarmops_monitor (D-44, D-46, D-56)
-- The watcher (heartbeat checks, recipients of its alerts) and the 10:00 digest. BYPASSRLS because the digest is computed
-- over all customers; every table and column below is the limit. Column lists, not whole tables, wherever a table holds
-- anything the sender does not need: NOT Contact.phone / *VerifiedVia, NOT User.email / googleSub, NOT incident titles or
-- account ids, NOT CloudAccount, NOT any token hash. Nothing on SlackMessage (it needs an incident; the watcher's and the
-- digest's Slack ts live in DigestDelivery.slackTs). No DELETE anywhere: a failed digest keeps its row (at most once).
-- Column lists everywhere (D-56 보충): only what services/monitor/src/repo.ts reads. services/monitor/test/grants.test.ts fails
-- on a granted column that no statement names ("no excess grant"), and on a statement that names an ungranted one.
GRANT SELECT ("name", "lastStatus", "consecutiveFailures", "lastFinishedAt", "lastStartedAt") ON "TickHeartbeat" TO alarmops_monitor;
-- Destination re-check right before sending (the MSP-wide channel is customerId IS NULL, kind SLACK_BOT). No scope columns,
-- conditions, verifiedAt or webhookSecretRef.
GRANT SELECT ("id", "customerId", "kind", "slackChannelId", "enabled") ON "NotificationChannel" TO alarmops_monitor;
-- Recipients: e-mail, Slack user id, verification, active. No name, phone, verification via/tokens.
GRANT SELECT ("id", "kind", "customerId", "userId", "email", "slackUserId", "emailVerifiedAt", "slackVerifiedAt", "active") ON "Contact" TO alarmops_monitor;
-- "All-customer staff" test (an MSP user always sees every customer: seeAll is not read). No e-mail, no Google sub.
GRANT SELECT ("id", "customerId", "role", "status") ON "User" TO alarmops_monitor;
-- Who is on call (resolveDestination).
GRANT SELECT ("id", "scope", "customerId", "cadence", "anchorAt") ON "Rotation" TO alarmops_monitor;
GRANT SELECT ("rotationId", "contactId", "order") ON "RotationMember" TO alarmops_monitor;
GRANT SELECT ("rotationId", "contactId", "startAt", "endAt") ON "RotationPin" TO alarmops_monitor;
GRANT SELECT ("contactId", "replacementId", "startDate", "endDate", "cancelledAt") ON "Leave" TO alarmops_monitor;
-- Override: only what the on-call resolution needs. NOT reason, createdBy, respondedBy, requestedAt, respondedAt.
GRANT SELECT ("id", "rotationId", "contactId", "startAt", "endAt", "kind", "status", "fromContactId", "expiresAt", "pairId") ON "Override" TO alarmops_monitor;
-- Digest sources (buildDigest, all customers): suspended customers' incidents and terminated customers' residual events.
-- Incident: customer, time and the suspension flag only (counts), never the title, account ids or people.
GRANT SELECT ("id", "name") ON "Customer" TO alarmops_monitor;
GRANT SELECT ("customerId", "triggeredAt", "pagingSuppressed") ON "Incident" TO alarmops_monitor;
-- OffboardResidual: no sourceKey (it names the customer's source), no firstAt / lastNotifiedAt.
GRANT SELECT ("customerId", "lastAt", "count") ON "OffboardResidual" TO alarmops_monitor;
-- CustomerOffboarding: the digest's step 4 overdue section (D-68). Four columns; NOT reason, NOT startedByUserId. `steps` is one jsonb
-- column, so its keys cannot be narrowed by a grant: the SQL takes out ACCOUNTS_DISABLED.state only. NOT CloudAccount.
GRANT SELECT ("customerId", "startedAt", "completedAt", "steps") ON "CustomerOffboarding" TO alarmops_monitor;
-- The two tables it owns. The keys (name; businessDay, kind, targetId) are insert-only.
GRANT SELECT, INSERT ON "MonitorAlertState", "DigestDelivery" TO alarmops_monitor;
GRANT UPDATE ("state", "openedAt", "lastSentAt") ON "MonitorAlertState" TO alarmops_monitor;
GRANT UPDATE ("status", "slackTs", "providerMessageId", "sentAt") ON "DigestDelivery" TO alarmops_monitor;
