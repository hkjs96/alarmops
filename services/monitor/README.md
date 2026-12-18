# services/monitor

The D-44 DEGRADED watcher (API-CONTRACT 5.2): one Lambda that an EventBridge rule `rate(1 minute)` calls. It is outside the tick on
purpose: when the tick (or the DB, Vercel, pg_cron) is dead, this is what still tells the MSP staff. The D-46 10:00 digest runs
before the watcher in the same handler (the watcher judges digest-stale after it), with its own try/catch.

| Entry (`dist/watcher/index.mjs`, export `handler`) | Source |
|---|---|
| `watcher` | `src/lambda/watcher.ts` -> `createHandler` (`src/lambda/runtime.ts`) |

## What one run does

1. Reads `TickHeartbeat` (ages computed by the DB `now()`), judges (`src/judge.ts`): notify `DEGRADED`; a job that runs every minute
   (`group`, `reconcile`, `escalation`, `notify`; a missing row counts) with `lastFinishedAt` older than 3 minutes; the last status
   `ERROR` and 3 or more failures in a row (any job incl. `retention`). Also `holiday-data`: the list in `koreanHolidays.ts`
   ends within 30 days.
2. Per name, one state row `MonitorAlertState`, claimed with ONE statement (`src/repo.ts`): OK -> PROBLEM sends at once (repeat 0);
   PROBLEM and `lastSentAt <= now() - 30 min` sends again (repeat n); no problem any more sends the recovery and closes (the claim
   is the close). Overlapping invocations: the loser's statement updates nothing, so nothing is sent twice.
3. Send failure: if every failure proves nothing was delivered (`NOT_CONFIGURED`, `INVALID_DESTINATION`, `PROVIDER_REJECTED`) or there
   is no recipient, the claim is rolled back (`WHERE openedAt = :claimed AND lastSentAt = :claimed`, so a newer decision is never
   overwritten) and the next minute tries again. A timeout or an unclassified failure may have been delivered: the claim stays (no
   duplicate storm). If at least one recipient was reached the claim stays and nothing is thrown. When NOBODY was reached, no
   recipient existed, or a rollback failed, the run still handles every other name and then THROWS `DeliveryFailedError`
   (`no_recipient` | `all_failed` | `rollback_failed`, fixed label) so the Lambda Errors alarm fires instead of staying silent.
4. Recipients (`src/recipients.ts`): MSP staff on call at the DB `now()` (core `onCallAt`, MSP rotations), else every ADMIN.
   INTERNAL contacts with no customer only. Slack DM and e-mail only; SMS and voice never.
5. Messages: open `INITIAL`/SEV_1, repeat `RENOTIFY`/SEV_1, recovery `RESOLVED`/SEV_3 (the Slack adapter threads RENOTIFY and
   RESOLVED); `holiday-data` is SEV_3. Any SMS/voice/other lane target throws before sending.
6. Keys: `monitor:{name}:{openedAt}:{repeat}:{channel}:{targetId}`, recovery `monitor:{name}:{openedAt}:recovered:{channel}:{targetId}`.
7. Bundles (#318): claims won in one run are grouped by kind (open, repeat, recover); each kind is ONE message per recipient. One item keeps the
   single format above. Two or more: title `[AlarmOps] 문제 N건: {first label} 외 N-1` (`계속 N건`, `복구 N건`), first text line `{문제|계속|복구} N건` (the Slack DM carries the text only, no title), then one `- {label}: {reason}` line per item
   (order: tick jobs, holiday-data, digest-stale, then by name), key `monitor:{kind}:{h}:{channel}:{targetId}` (h = first 16 hex of SHA-256 of the sorted
   `name:openedAt:repeat|recovered` list), incidentId `monitor:{kind}`. Severity: recover SEV_3; open/repeat SEV_1 unless every item is `holiday-data`/`digest-stale` (then SEV_3). All messages are built before any send; the claims of a bundle roll back together.

The adapters (`@alarmops/core/senders`) are called directly, no `NotificationJob`. Their `SentMessageLookup` is in memory for one
invocation (`src/lookup.ts`): the DB claim, not the lookup, is what stops a duplicate across invocations.

## Runtime

Environment (template `!Ref` values, not secrets): `DATABASE_URL_SECRET_ARN` (secret `MonitorDbSecret`, user `alarmops_monitor`),
`SLACK_BOT_TOKEN_SECRET_ARN`, `SES_IDENTITY_ARN`, `SES_FROM_ADDRESS`. A missing one throws `NotConfiguredError` before any DB or
provider call (fail closed: the CloudWatch alarm on Lambda errors reports it). Any failed run throws `MonitorFailedError`
carrying only an error label. In Lambda the connection string must carry `sslmode=require|verify-ca|verify-full`. Lambda strips the URL's TLS parameters and verifies the server against the bundled Supabase Root 2021 CA
(`@alarmops/core` `SUPABASE_ROOT_2021_CA`, valid until 2031-04-26; see `docs/security/reviews/lambda-packaging.md`). A dropped
connection logs `monitor.store_dropped` with only `code` (a driver/SQLSTATE code, else `UNKNOWN`).

Optional `SSO_ALLOWED_DOMAINS` (the console's login domains, D-55): digest e-mail copies go only to single plain addresses in these domains; empty = no copies. The central stack passes it from the `SsoAllowedDomains` parameter (GitHub `central` environment secret `SSO_ALLOWED_DOMAINS`, #270, #422). A connection or login failure (also one inside the digest step) closes and drops the cached pool, so a corrected secret is read on the next minute.

Logs are JSON lines with fixed event names, job names, counts and adapter reason codes. No token, address, Slack id, customer
name, provider text or ARN.

## Database access

`src/repo.ts` names only what `db/sql/roles.sql` grants to `alarmops_monitor` (no `Contact.phone`, `*VerifiedVia`, `name`, no
`User.email`, no `CloudAccount`). `test/grants.test.ts` parses both files and fails on any column that is not granted, and
("no excess grant") on any granted column that no statement names.
`npm run test:sql` runs the statements as the real role on a throw-away Postgres.

## Tests

```
npm test -w @alarmops/monitor            # unit + grants + bundle smoke (no database)
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npm run test:sql -w @alarmops/monitor
```

`test:sql` creates its own database on the given localhost server (superuser URL), applies the migrations and `roles.sql`, connects as
`alarmops_monitor`, and drops the database at the end. The CI `db` job runs it (postgres:16 service).

## Build

`npm run build:lambda -w @alarmops/monitor` -> `dist/watcher/index.mjs` (esbuild, node22, `pg-native` not shipped; `dist/` is git-ignored).
