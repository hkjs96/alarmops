/**
 * #39: the tick's MSP default Slack destination and the API's MSP channel row are ONE source (API-CONTRACT "구현 메모 #39 MSP 공용 채널").
 * - the MSP destination is the enabled NotificationChannel rows (customerId NULL, SLACK_BOT) only; MspOrg.defaultSlackChannelId is NOT a fallback
 *   (removed before the pilot; no rows or only disabled rows = no MSP destination);
 * - customer rows are never an MSP destination, and an MSP write never touches them.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MemoryTickStore, type NotificationJob } from '@alarmops/core';
import { createApi, type AuthContext } from '@alarmops/api';
import { SqlApiStore, SqlTickStore } from '../src/index.js';
import { openTestDb, type TestDb } from './db.js';
import { sqlFixture } from './sqlFixture.js';

let db: TestDb;
beforeAll(async () => { db = await openTestDb(); }, 120_000);
afterAll(async () => { await db?.close(); });

const ROOT: AuthContext = { userId: 'usr_root', name: 'Root', kind: 'INTERNAL', customerIds: '*', role: 'ADMIN' };

beforeEach(async () => {
  const s = new MemoryTickStore();
  s.customers.set('cus_a', { id: 'cus_a', name: 'A', slug: 'a' });
  s.customers.set('cus_b', { id: 'cus_b', name: 'B', slug: 'b' });
  s.slackChannels.set('customer:cus_a', ['C0CUSTOMERA']);
  await sqlFixture(db, s);
  await db.client.query(`UPDATE "MspOrg" SET "defaultSlackChannelId" = 'C0FALLBACK1'`); // set, and never used
  await db.client.query(`INSERT INTO "Incident"("id", "axis", "customerId", "title", "severity", "triggeredAt") VALUES ('inc_a', 'ax_a', 'cus_a', 't', 'SEV_1', now()), ('inc_b', 'ax_b', 'cus_b', 't', 'SEV_1', now())`);
});

const job = (customerId: string | null, incidentId: string, targetRef = 'x'): NotificationJob => ({ customerId, incidentId, targetRef, channel: 'SLACK_BOT' } as unknown as NotificationJob);
const mspRow = (id: string, channel: string, enabled = true, kind = 'SLACK_BOT') =>
  db.client.query(`INSERT INTO "NotificationChannel"("id", "customerId", "scopeType", "scopeId", "kind", "slackChannelId", "enabled", "verifiedAt") VALUES ($1, NULL, NULL, NULL, $2::"ChannelKind", $3, $4, now())`, [id, kind, channel, enabled]);
const dest = (j: NotificationJob) => new SqlTickStore(db.client).slackDestinations(j);

describe('tick MSP destination source', () => {
  it('no MSP row: no destination, the MspOrg value is NOT used', async () => {
    expect(await dest(job(null, 'inc_a', 'msp-default'))).toEqual({ channels: [], owner: 'MSP' });
    expect(await dest(job('cus_b', 'inc_b'))).toEqual({ channels: [], owner: 'MSP' });
  });

  it('an enabled MSP row wins over MspOrg, for msp-default jobs and for customers without their own channel', async () => {
    await mspRow('nc_msp1', 'C0MSPROW001');
    expect(await dest(job(null, 'inc_a', 'msp-default'))).toEqual({ channels: ['C0MSPROW001'], owner: 'MSP' });
    expect(await dest(job('cus_b', 'inc_b'))).toEqual({ channels: ['C0MSPROW001'], owner: 'MSP' });
  });

  it('several enabled MSP rows are all destinations (id order); disabled rows and non-bot kinds are not', async () => {
    await mspRow('nc_msp2', 'C0MSPROW002');
    await mspRow('nc_msp1', 'C0MSPROW001');
    await mspRow('nc_msp3', 'C0MSPOFF003', false);
    expect(await dest(job(null, 'inc_a', 'msp-default'))).toEqual({ channels: ['C0MSPROW001', 'C0MSPROW002'], owner: 'MSP' });
  });

  it('only disabled MSP rows: no destination and NO fallback (the operator turned it off)', async () => {
    await mspRow('nc_msp1', 'C0MSPROW001', false);
    expect(await dest(job(null, 'inc_a', 'msp-default'))).toEqual({ channels: [], owner: 'MSP' });
  });

  it('MSP rows of kind SLACK_WEBHOOK or EMAIL are ignored (only SLACK_BOT is a destination): no destination, no fallback', async () => {
    await mspRow('nc_w', 'C0WEBHOOK01', true, 'SLACK_WEBHOOK');
    await mspRow('nc_e', 'C0EMAILROW1', true, 'EMAIL');
    expect(await dest(job(null, 'inc_a', 'msp-default'))).toEqual({ channels: [], owner: 'MSP' });
    await mspRow('nc_b', 'C0BOTROW001');
    expect(await dest(job(null, 'inc_a', 'msp-default'))).toEqual({ channels: ['C0BOTROW001'], owner: 'MSP' });
  });

  it('a customer with its own channel keeps it; a customer row is never an MSP destination', async () => {
    await mspRow('nc_msp1', 'C0MSPROW001');
    expect(await dest(job('cus_a', 'inc_a'))).toEqual({ channels: ['C0CUSTOMERA'], owner: 'CUSTOMER' });
    // msp-default for a job of cus_a still reads the MSP row, not cus_a's channel
    expect(await dest(job('cus_a', 'inc_a', 'msp-default'))).toEqual({ channels: ['C0MSPROW001'], owner: 'MSP' });
  });
});

describe('API MSP writes leave customer rows alone (SQL)', () => {
  it('create, disable, change and test of the MSP row do not change any customer row; the tick then reads the new row', async () => {
    const customerRows = async () => (await db.client.query(`SELECT * FROM "NotificationChannel" WHERE "customerId" IS NOT NULL ORDER BY "id"`));
    const before = JSON.stringify(await customerRows());
    expect(before).toContain('C0CUSTOMERA');
    const sent: string[] = [];
    const api = createApi({ repo: new SqlApiStore(db.client), slackSender: { send: async (m) => { sent.push(m.to); return { ok: true, providerMessageId: '1.1' }; } } });
    const call = (method: 'POST' | 'PATCH' | 'GET', path: string, body?: unknown) => api.handle({ method, path, auth: ROOT, body, requestId: 'r' });
    await db.client.query(`INSERT INTO "User"("id", "email", "name", "status", "customerId", "role", "updatedAt") VALUES ('usr_root', 'root@example.test', 'Root', 'ACTIVE', NULL, 'ADMIN', now())`);
    const created = await call('POST', '/notification-channels', { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: 'C0MSPROW001' });
    expect(created.status).toBe(201);
    const id = (created.body as any).id as string;
    expect((await call('POST', `/notification-channels/${id}/test`)).status).toBe(200);
    expect(sent).toEqual(['C0MSPROW001']);
    // created disabled: a row exists, so no MspOrg fallback and no destination until it is enabled after the test
    expect(await dest(job(null, 'inc_a', 'msp-default'))).toEqual({ channels: [], owner: 'MSP' });
    expect((await call('PATCH', `/notification-channels/${id}`, { enabled: true })).status).toBe(200);
    expect(await dest(job(null, 'inc_a', 'msp-default'))).toEqual({ channels: ['C0MSPROW001'], owner: 'MSP' });
    expect((await call('PATCH', `/notification-channels/${id}`, { slackChannelId: 'C0MSPROW009' })).status).toBe(200); // disables and unverifies
    expect(await dest(job(null, 'inc_a', 'msp-default'))).toEqual({ channels: [], owner: 'MSP' });
    expect((await call('PATCH', `/notification-channels/${id}`, { enabled: true })).status).toBe(409);
    expect(JSON.stringify(await customerRows())).toBe(before);
    // the MSP row has no customer and no scope (CHECK NotificationChannel_scope_chk)
    const [row] = await db.client.query(`SELECT "customerId", "scopeType", "scopeId", "kind" FROM "NotificationChannel" WHERE "id" = $1`, [id]);
    expect(row).toMatchObject({ customerId: null, scopeType: null, scopeId: null, kind: 'SLACK_BOT' });
  });
});
