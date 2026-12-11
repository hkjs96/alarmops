-- Registers the 1-minute tick job (D-23: pg_cron + pg_net call POST /api/internal/tick, API-CONTRACT section 5).
-- Guide: docs/GO-LIVE.md 3-5. Behaviour test: db/scripts/test-tick-cron.mjs (npm run test:db).
--
-- Run with psql as the user that owns the cron job (Supabase: `postgres`), from the repository folder:
--   psql "<same connection string as docs/SETUP-PROD-DB.md 6-4, without the password, database postgres>" \
--        -v console_host=<project>.vercel.app -f db/sql/tick-cron.sql
-- console_host is the bare host: no https://, no path, no port. Anything else fails before anything changes.
--
-- Safe to run again: the whole file is ONE transaction (any failure rolls back everything, also the extensions), and it
-- leaves exactly one `alarmops-tick` job of the running user. A job of that name owned by ANOTHER user is never touched:
-- the run fails and says who owns it (pg_cron lets only that user or a superuser remove it).
-- The tick secret is NOT in this file. The job command reads it from Supabase Vault (secret name tick_secret) every
-- minute. This file reads only the NAME of the secret (from vault.secrets), to fail early when it is missing (otherwise
-- every tick gives 401). It also checks that the view the job command reads is there and readable, without reading a row.
-- Order of the Vault checks, each with its own message: vault.secrets exists, is readable, has the tick_secret row; then
-- the view exists, is readable.
--
-- Undo (the extensions stay):  select cron.unschedule('alarmops-tick');
--
-- skip_extensions (-v skip_extensions=1) is for the CI test only (the CI Postgres has no pg_cron binary). It skips the
-- two `create extension` statements and nothing else. Only a true value (1, true, on, yes) skips; 0 or no value at all
-- creates the extensions. Do not use it in production.
\set ON_ERROR_STOP on
\if :{?console_host}
\else
  \set console_host ''
\endif

begin;

select set_config('alarmops.console_host', :'console_host', true);

do $check$
declare h text := current_setting('alarmops.console_host', true);
begin
  if h is null or h !~ '^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$' then
    raise exception 'tick-cron: console_host % is not a bare host (e.g. <project>.vercel.app: no https://, no path, no port; pass -v console_host=<host>)',
      quote_literal(coalesce(h, ''));
  end if;
end
$check$;

-- Not defined (the normal run) = create. The nested \if keeps psql from complaining about an undefined variable.
\if :{?skip_extensions}
  \if :skip_extensions
  \else
    create extension if not exists pg_cron;
    create extension if not exists pg_net;
  \endif
\else
  create extension if not exists pg_cron;
  create extension if not exists pg_net;
\endif

do $register$
declare
  h text := current_setting('alarmops.console_host');
  secret_present boolean;
  other_owner text;
  r record;
  n integer;
  body constant text := $body$
  select net.http_post(
    url     := 'https://<console-host>/api/internal/tick',
    headers := jsonb_build_object('content-type', 'application/json',
                 'authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'tick_secret')),
    body    := jsonb_build_object('scheduledAt', to_char(date_trunc('minute', now()) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:00"Z"')),
    timeout_milliseconds := 60000);
$body$;
begin
  -- c. Vault: only the name column is read, never the secret. 1. vault.secrets exists, 2. readable, 3. tick_secret row.
  begin
    execute 'select exists (select 1 from vault.secrets where name = ''tick_secret'')' into secret_present;
  exception
    when undefined_table or invalid_schema_name then
      raise exception 'tick-cron: vault.secrets does not exist. Check that this is the Supabase database of the console (user postgres.<project id>, database postgres) and that Vault is enabled (docs/GO-LIVE.md 3-5).';
    when insufficient_privilege then
      raise exception 'tick-cron: permission denied on vault.secrets. Run this as the Supabase user postgres.<project id> (docs/GO-LIVE.md 3-5).';
  end;
  if not secret_present then
    raise exception 'tick-cron: Vault secret "tick_secret" not found (Supabase Integrations > Vault > Secrets; docs/GO-LIVE.md 3-5 step 2). Without it every tick would answer 401.';
  end if;
  -- 4. the view the job command reads exists, 5. it is readable. No row is returned, no column is named.
  begin
    perform 1 from vault.decrypted_secrets where false;
  exception
    when undefined_table or invalid_schema_name then
      raise exception 'tick-cron: vault.decrypted_secrets does not exist. The job command could not read the tick secret (docs/GO-LIVE.md 3-5).';
    when insufficient_privilege then
      raise exception 'tick-cron: permission denied on vault.decrypted_secrets. The job command could not read the tick secret; run this as the Supabase user postgres.<project id> (docs/GO-LIVE.md 3-5).';
  end;

  -- d. A job of the same name owned by another user: do not touch it.
  select username into other_owner from cron.job where jobname = 'alarmops-tick' and username <> current_user order by jobid limit 1;
  if other_owner is not null then
    raise exception 'tick-cron: alarmops-tick is owned by user %; remove it as that user (select cron.unschedule(''alarmops-tick'')) and run again', other_owner;
  end if;

  -- e. Remove my own copies (by jobid, so duplicates all go).
  for r in select jobid from cron.job where jobname = 'alarmops-tick' and username = current_user order by jobid loop
    perform cron.unschedule(r.jobid);
  end loop;

  -- f. Register. Only <console-host> of the contract text is replaced, by the validated host.
  perform cron.schedule('alarmops-tick', '* * * * *', replace(body, '<console-host>', h));

  -- g. Exactly one of mine.
  select count(*) into n from cron.job where jobname = 'alarmops-tick' and username = current_user;
  if n <> 1 then
    raise exception 'tick-cron: expected exactly one alarmops-tick job of user %, found %', current_user, n;
  end if;
  raise notice 'tick-cron: registered. An alarmops-tick owned by another user is invisible to this script when pg_cron hides it; check Integrations > Cron shows exactly one.';
end
$register$;

-- The command is not printed.
select jobid, jobname, schedule, username from cron.job where jobname = 'alarmops-tick' and username = current_user;

commit;
