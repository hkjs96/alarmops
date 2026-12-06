/**
 * #39 PR D on Postgres: the SentMessageLookup of the Slack and SES adapters (idempotency without a provider key) and the
 * adapter's `retryAfterSec` in the job's retry time. Tenant rule: a null customerId means `customerId IS NULL`, never "no filter".
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RELEASE_HOLD_MAX_SEC } from '@alarmops/core';
import { SLACK_CHANNEL_KINDS, SqlApiStore, SqlEmailSentLookup, SqlSlackSentLookup, SqlTickStore, withClock } from '../src/index.js';
import { openTestDb, type TestDb } from './db.js';

let db: TestDb;
beforeAll(async () => { db = await openTestDb(); }, 120_000);
afterAll(async () => { await db?.close(); });
const q = (t: string, p?: unknown[]) => db.client.query(t, p);
const NOW = new Date('2027-01-10T00:00:00Z');
const PAYLOAD = '{"severity":"SEV_1","title":"t","text":"t","stepLabel":"s"}';

beforeEach(async () => {
  await db.reset();
  for (const c of ['cus_a', 'cus_b']) await q(`INSERT INTO "Customer"("id", "name", "slug", "updatedAt") VALUES ($1, $1, replace($1, '_', '-'), now())`, [c]);
  for (const [id, c] of [['inc_a', 'cus_a'], ['inc_a2', 'cus_a'], ['inc_b', 'cus_b'], ['inc_msp', null]] as const) {
    await q(`INSERT INTO "Incident"("id", "axis", "customerId", "title", "severity", "triggeredAt") VALUES ($1, $1, $2, 't', 'SEV_1', now())`, [id, c]);
  }
});

describe('Slack lookup on SlackMessage', () => {
  const lookup = () => new SqlSlackSentLookup(db.client);

  it('recordSent then findByKey returns the ts; the key is unique and the first record wins', async () => {
    const l = lookup();
    expect(await l.findByKey('k1', 'cus_a')).toBeNull();
    await l.recordSent('k1', 'C1', '1700000000.000100', { incidentId: 'inc_a', customerId: 'cus_a' });
    expect(await l.findByKey('k1', 'cus_a')).toBe('1700000000.000100');
    await l.recordSent('k1', 'C1', '1700000000.000999', { incidentId: 'inc_a', customerId: 'cus_a' }); // a second record of the same key: no error, no second row
    expect(await l.findByKey('k1', 'cus_a')).toBe('1700000000.000100');
    expect(await q(`SELECT "channelId", "ts", "threadTs", "kind"::text AS "kind", "customerId" FROM "SlackMessage"`)).toEqual([{ channelId: 'C1', ts: '1700000000.000100', threadTs: null, kind: 'INCIDENT', customerId: 'cus_a' }]);
  });

  it('tenant condition on every read: another customer, and "no customer", never see the key', async () => {
    const l = lookup();
    await l.recordSent('k_a', 'C1', '1.1', { incidentId: 'inc_a', customerId: 'cus_a' });
    await l.recordSent('k_msp', 'C9', '9.9', { incidentId: 'inc_msp', customerId: null });
    expect(await l.findByKey('k_a', 'cus_b')).toBeNull();
    expect(await l.findByKey('k_a', null)).toBeNull(); // null is `IS NULL`, not "any customer"
    expect(await l.findByKey('k_msp', 'cus_a')).toBeNull();
    expect(await l.findByKey('k_msp', null)).toBe('9.9');
  });

  it('refuses a record whose incident belongs to another customer (nothing is written)', async () => {
    const l = lookup();
    await expect(l.recordSent('k_x', 'C1', '2.2', { incidentId: 'inc_b', customerId: 'cus_a' })).rejects.toThrow();
    await expect(l.recordSent('k_y', 'C1', '3.3', { incidentId: 'inc_a', customerId: null })).rejects.toThrow();
    expect((await q(`SELECT count(*)::int AS n FROM "SlackMessage"`))[0]!.n).toBe(0);
  });

  it('thread parent = the first message of the incident in that channel, by this tenant only', async () => {
    const l = lookup();
    expect(await l.findThreadTs!('inc_a', 'C1', 'cus_a')).toBeNull();
    await l.recordSent('k1', 'C1', '10.1', { incidentId: 'inc_a', customerId: 'cus_a' });
    await q(`UPDATE "SlackMessage" SET "createdAt" = now() - interval '1 hour' WHERE "idempotencyKey" = 'k1'`);
    await l.recordSent('k2', 'C1', '10.2', { incidentId: 'inc_a', customerId: 'cus_a', threadTs: '10.1' });
    await l.recordSent('k3', 'C2', '20.1', { incidentId: 'inc_a', customerId: 'cus_a' }); // another channel: its own thread
    expect(await l.findThreadTs!('inc_a', 'C1', 'cus_a')).toBe('10.1');
    expect(await l.findThreadTs!('inc_a', 'C2', 'cus_a')).toBe('20.1');
    expect(await l.findThreadTs!('inc_a2', 'C1', 'cus_a')).toBeNull();
    expect(await l.findThreadTs!('inc_a', 'C1', 'cus_b')).toBeNull();
    expect(await l.findThreadTs!('inc_a', 'C1', null)).toBeNull();
    expect((await q(`SELECT "threadTs" FROM "SlackMessage" WHERE "idempotencyKey" = 'k2'`))[0]!.threadTs).toBe('10.1');
  });

  it('two runners recording the same key at once: one row, no error', async () => {
    const l = lookup();
    const r = await Promise.allSettled([1, 2, 3].map((i) => l.recordSent('kk', 'C1', `5.${i}`, { incidentId: 'inc_a', customerId: 'cus_a' })));
    expect(r.every((x) => x.status === 'fulfilled')).toBe(true);
    expect((await q(`SELECT count(*)::int AS n FROM "SlackMessage"`))[0]!.n).toBe(1);
  });
});

describe('SES lookup on NotificationJob.providerMessageId', () => {
  const lookup = () => new SqlEmailSentLookup(db.client);
  const job = (id: string, customerId: string | null, incidentId: string) => q(
    `INSERT INTO "NotificationJob"("id", "idempotencyKey", "customerId", "incidentId", "purpose", "channel", "targetRef", "status", "attempts", "claimSeq", "nextAttemptAt", "dueAt", "payload")
     VALUES ($1, 'key_' || $1, $2, $3, 'INITIAL', 'EMAIL', 'ct_x', 'SENDING', 1, 1, now(), now(), $4::jsonb)`, [id, customerId, incidentId, PAYLOAD]);

  it('recordSent writes the MessageId on the job before the result is written; findByKey reads it back', async () => {
    await job('j1', 'cus_a', 'inc_a');
    const l = lookup();
    expect(await l.findByKey('key_j1', 'cus_a')).toBeNull();
    await l.recordSent('key_j1', 'EMAIL', 'ses-msg-1', { incidentId: 'inc_a', customerId: 'cus_a' });
    expect(await l.findByKey('key_j1', 'cus_a')).toBe('ses-msg-1');
    await l.recordSent('key_j1', 'EMAIL', 'ses-msg-2', { incidentId: 'inc_a', customerId: 'cus_a' }); // the first id stays
    expect(await l.findByKey('key_j1', 'cus_a')).toBe('ses-msg-1');
  });

  it('tenant condition: another customer and a null customer neither read nor write the job', async () => {
    await job('j1', 'cus_a', 'inc_a');
    await job('j2', null, 'inc_msp');
    const l = lookup();
    await l.recordSent('key_j1', 'EMAIL', 'evil', { incidentId: 'inc_a', customerId: 'cus_b' });
    await l.recordSent('key_j1', 'EMAIL', 'evil', { incidentId: 'inc_a', customerId: null });
    expect((await q(`SELECT "providerMessageId" FROM "NotificationJob" WHERE "id" = 'j1'`))[0]!.providerMessageId).toBeNull();
    await l.recordSent('key_j2', 'EMAIL', 'msp-1', { incidentId: 'inc_msp', customerId: null });
    expect(await l.findByKey('key_j2', null)).toBe('msp-1');
    expect(await l.findByKey('key_j2', 'cus_a')).toBeNull();
    expect(await l.findByKey('key_j1', null)).toBeNull();
  });

  it('recordSent needs the job\'s own incident: another incident with the same key and customer writes nothing', async () => {
    await job('j1', 'cus_a', 'inc_a');
    const l = lookup();
    await l.recordSent('key_j1', 'EMAIL', 'wrong-incident', { incidentId: 'inc_a2', customerId: 'cus_a' });
    expect((await q(`SELECT "providerMessageId" FROM "NotificationJob" WHERE "id" = 'j1'`))[0]!.providerMessageId).toBeNull();
    expect(await l.findByKey('key_j1', 'cus_a')).toBeNull();
    await l.recordSent('key_j1', 'EMAIL', 'right', { incidentId: 'inc_a', customerId: 'cus_a' });
    expect(await l.findByKey('key_j1', 'cus_a')).toBe('right');
  });

  it('a key with no job (monitor / digest sends) records nothing and does not throw', async () => {
    const l = lookup();
    await expect(l.recordSent('monitor:x', 'EMAIL', 'm1', { incidentId: '', customerId: null })).resolves.toBeUndefined();
    expect(await l.findByKey('monitor:x', null)).toBeNull();
  });

  it('the job result still completes with the same id (COALESCE) after the lookup wrote it', async () => {
    await job('j1', 'cus_a', 'inc_a');
    await lookup().recordSent('key_j1', 'EMAIL', 'ses-msg-1', { incidentId: 'inc_a', customerId: 'cus_a' });
    const store = new SqlTickStore(withClock(db.client, () => NOW));
    expect(await store.completeJob('j1', 1, { status: 'SENT', providerMessageId: 'ses-msg-1' })).toBe(true);
    expect((await q(`SELECT "status"::text AS "status", "providerMessageId" FROM "NotificationJob" WHERE "id" = 'j1'`))[0]).toEqual({ status: 'SENT', providerMessageId: 'ses-msg-1' });
  });
});

describe('SLACK_WEBHOOK is retired (D-66): legacy rows are dormant, never claimed', () => {
  it('a legacy SLACK_WEBHOOK job is not claimed by any lane; a SLACK_BOT job beside it is', async () => {
    for (const [id, ch] of [['j_old', 'SLACK_WEBHOOK'], ['j_new', 'SLACK_BOT']] as const) {
      await q(
        `INSERT INTO "NotificationJob"("id", "idempotencyKey", "customerId", "incidentId", "purpose", "channel", "targetRef", "nextAttemptAt", "dueAt", "payload")
         VALUES ($1, 'key_' || $1, 'cus_a', 'inc_a', 'INITIAL', $2::"NotificationChannelType", 'C1', now() - interval '1 minute', now() - interval '1 minute', $3::jsonb)`, [id, ch, PAYLOAD]);
    }
    const claimed = await new SqlTickStore(db.client).claimDueJobs(10, { kinds: ['SLACK'] });
    expect(claimed.map((j) => j.id)).toEqual(['j_new']);
  });

  it('SLACK_CHANNEL_KINDS does not list it', () => {
    expect([...SLACK_CHANNEL_KINDS]).toEqual(['SLACK_BOT']);
  });

  const channel = (id: string, kind: string, slackChannelId: string) => q(
    `INSERT INTO "NotificationChannel"("id", "customerId", "scopeType", "scopeId", "kind", "slackChannelId", "verifiedAt", "enabled")
     VALUES ($1, 'cus_a', 'CUSTOMER', 'cus_a', $2::"ChannelKind", $3, now(), true)`, [id, kind, slackChannelId]);
  const slackJob = { id: 'j', customerId: 'cus_a', incidentId: 'inc_a', targetRef: 'x', channel: 'SLACK_BOT' } as never;

  it('slackDestinations ignores a SLACK_WEBHOOK NotificationChannel row (no destination: the MspOrg value is not a fallback)', async () => {
    await q(`INSERT INTO "MspOrg"("id", "name", "updatedAt", "defaultSlackChannelId") VALUES ('msp', 'MSP', now(), 'CMSP') ON CONFLICT ("id") DO UPDATE SET "defaultSlackChannelId" = 'CMSP'`);
    await channel('nc_old', 'SLACK_WEBHOOK', 'CWEBHOOK');
    expect(await new SqlTickStore(db.client).slackDestinations(slackJob)).toEqual({ channels: [], owner: 'MSP' });
    await channel('nc_new', 'SLACK_BOT', 'CBOT');
    expect(await new SqlTickStore(db.client).slackDestinations(slackJob)).toEqual({ channels: ['CBOT'], owner: 'CUSTOMER' });
  });

  it('slackChannelVerified ignores a verified, enabled SLACK_WEBHOOK row', async () => {
    const api = new SqlApiStore(db.client);
    await channel('nc_old', 'SLACK_WEBHOOK', 'CWEBHOOK');
    expect(await api.slackChannelVerified('cus_a')).toBe(false);
    await channel('nc_new', 'SLACK_BOT', 'CBOT');
    expect(await api.slackChannelVerified('cus_a')).toBe(true);
  });
});

describe('retryAfterSec of a failed send (the adapter\'s Retry-After) in the job retry time', () => {
  const store = () => new SqlTickStore(withClock(db.client, () => NOW));
  const sending = (id: string, nextSec: number) => q(
    `INSERT INTO "NotificationJob"("id", "idempotencyKey", "customerId", "incidentId", "purpose", "channel", "targetRef", "status", "attempts", "claimSeq", "nextAttemptAt", "dueAt", "payload")
     VALUES ($1, 'key_' || $1, 'cus_a', 'inc_a', 'INITIAL', 'SLACK_BOT', 'C1', 'SENDING', 1, 1, $2::timestamptz, $2::timestamptz, $3::jsonb)`, [id, new Date(NOW.getTime() + nextSec * 1000).toISOString(), PAYLOAD]);
  const dueSec = async (id: string) => {
    const [r] = await q(`SELECT "status"::text AS "status", extract(epoch from "nextAttemptAt" - $2::timestamptz)::int AS "next", extract(epoch from "dueAt" - $2::timestamptz)::int AS "due" FROM "NotificationJob" WHERE "id" = $1`, [id, NOW.toISOString()]);
    return r!;
  };

  it('a longer Retry-After than the table pushes the next try out; a shorter one never pulls it in', async () => {
    await sending('j_long', 30);
    await sending('j_short', 30);
    expect(await store().completeJob('j_long', 1, { status: 'QUEUED', error: 'slack rate limited', errorCode: 'RATE_LIMITED', retryAfterSec: 120 })).toBe(true);
    expect(await store().completeJob('j_short', 1, { status: 'QUEUED', error: 'slack rate limited', errorCode: 'RATE_LIMITED', retryAfterSec: 5 })).toBe(true);
    expect(await dueSec('j_long')).toEqual({ status: 'QUEUED', next: 120, due: 120 });
    expect(await dueSec('j_short')).toEqual({ status: 'QUEUED', next: 30, due: 30 });
  });

  it('the store caps it at its own now + RELEASE_HOLD_MAX_SEC (the adapter is not trusted with the clock either)', async () => {
    await sending('j_huge', 30);
    await store().completeJob('j_huge', 1, { status: 'QUEUED', error: 'x', errorCode: 'RATE_LIMITED', retryAfterSec: 86_400 });
    expect(await dueSec('j_huge')).toEqual({ status: 'QUEUED', next: RELEASE_HOLD_MAX_SEC, due: RELEASE_HOLD_MAX_SEC });
  });

  it('a bad number from the adapter (NaN, Infinity, negative, a fraction, a huge float) is clamped in JS before it is bound', async () => {
    for (const [id, v] of [['j_nan', Number.NaN], ['j_inf', Number.POSITIVE_INFINITY], ['j_neg', -50], ['j_frac', 120.9], ['j_big', 1e15], ['j_max', Number.MAX_VALUE]] as const) await sending(id, 30);
    const done = async (id: string, v: number) => store().completeJob(id, 1, { status: 'QUEUED', error: 'x', errorCode: 'RATE_LIMITED', retryAfterSec: v });
    expect(await done('j_nan', Number.NaN)).toBe(true);
    expect(await done('j_inf', Number.POSITIVE_INFINITY)).toBe(true);
    expect(await done('j_neg', -50)).toBe(true);
    expect(await done('j_frac', 120.9)).toBe(true);
    expect(await done('j_big', 1e15)).toBe(true);
    expect(await done('j_max', Number.MAX_VALUE)).toBe(true);
    expect(await dueSec('j_nan')).toEqual({ status: 'QUEUED', next: 30, due: 30 });
    expect(await dueSec('j_inf')).toEqual({ status: 'QUEUED', next: 30, due: 30 });
    expect(await dueSec('j_neg')).toEqual({ status: 'QUEUED', next: 30, due: 30 });
    expect(await dueSec('j_frac')).toEqual({ status: 'QUEUED', next: 120, due: 120 });
    expect(await dueSec('j_big')).toEqual({ status: 'QUEUED', next: RELEASE_HOLD_MAX_SEC, due: RELEASE_HOLD_MAX_SEC });
    expect(await dueSec('j_max')).toEqual({ status: 'QUEUED', next: RELEASE_HOLD_MAX_SEC, due: RELEASE_HOLD_MAX_SEC });
  });

  it('without retryAfterSec, or on a lost claim, nothing moves', async () => {
    await sending('j_plain', 30);
    await sending('j_lost', 30);
    await store().completeJob('j_plain', 1, { status: 'QUEUED', error: 'x', errorCode: 'PROVIDER_ERROR' });
    expect(await store().completeJob('j_lost', 99, { status: 'QUEUED', error: 'x', errorCode: 'RATE_LIMITED', retryAfterSec: 300 })).toBe(false);
    expect(await dueSec('j_plain')).toEqual({ status: 'QUEUED', next: 30, due: 30 });
    expect(await dueSec('j_lost')).toEqual({ status: 'SENDING', next: 30, due: 30 });
  });
});
