/**
 * #39 follow-up (migration 0011):
 * - CHECK NotificationChannel_msp_enabled_verified_chk: an MSP row (customerId NULL) can be enabled only with verifiedAt; customer rows are free;
 * - the tick's MSP destination is the enabled MSP NotificationChannel rows ONLY: MspOrg.defaultSlackChannelId is never a destination.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MemoryTickStore, type NotificationJob } from '@alarmops/core';
import { SqlTickStore } from '../src/index.js';
import { openTestDb, type TestDb } from './db.js';
import { sqlFixture } from './sqlFixture.js';

let db: TestDb;
beforeAll(async () => { db = await openTestDb(); }, 120_000);
afterAll(async () => { await db?.close(); });

beforeEach(async () => {
  const s = new MemoryTickStore();
  s.customers.set('cus_a', { id: 'cus_a', name: 'A', slug: 'a' });
  await sqlFixture(db, s);
  await db.client.query(`UPDATE "MspOrg" SET "defaultSlackChannelId" = 'C0MSPORGVAL'`); // MspOrg.defaultSlackChannelId is set
  await db.client.query(`INSERT INTO "Incident"("id", "axis", "customerId", "title", "severity", "triggeredAt") VALUES ('inc_a', 'ax_a', 'cus_a', 't', 'SEV_1', now())`);
});

const slackId = (id: string) => `C0${id.toUpperCase()}`.padEnd(11, '0');
const insert = (id: string, customerId: string | null, enabled: boolean, verified: boolean) => db.client.query(
  `INSERT INTO "NotificationChannel"("id", "customerId", "scopeType", "scopeId", "kind", "slackChannelId", "enabled", "verifiedAt")
   VALUES ($1, $2, $3::"ScopeType", $4, 'SLACK_BOT', $5, $6, ${verified ? 'now()' : 'NULL'})`,
  [id, customerId, customerId ? 'CUSTOMER' : null, customerId, slackId(id), enabled]);
const job = (customerId: string | null, targetRef = 'x'): NotificationJob => ({ customerId, incidentId: 'inc_a', targetRef, channel: 'SLACK_BOT' } as unknown as NotificationJob);
const dest = (j: NotificationJob) => new SqlTickStore(db.client).slackDestinations(j);

describe('CHECK NotificationChannel_msp_enabled_verified_chk', () => {
  it('refuses an enabled, unverified MSP row (insert and update)', async () => {
    await expect(insert('m1', null, true, false)).rejects.toThrow(/NotificationChannel_msp_enabled_verified_chk/);
    await insert('m2', null, false, false);
    await expect(db.client.query(`UPDATE "NotificationChannel" SET "enabled" = true WHERE "id" = 'm2'`)).rejects.toThrow(/NotificationChannel_msp_enabled_verified_chk/);
  });
  it('allows a verified enabled MSP row, a disabled unverified one, and unverified enabled customer rows', async () => {
    await insert('m3', null, true, true);
    await insert('m4', null, false, false);
    await insert('c1', 'cus_a', true, false);
    const rows = await db.client.query(`SELECT "id" FROM "NotificationChannel" ORDER BY "id"`);
    expect(rows.map((r) => r.id)).toEqual(['c1', 'm3', 'm4']);
  });
});

describe('tick MSP destination has no MspOrg fallback', () => {
  it('no MSP rows at all: no destination, although MspOrg.defaultSlackChannelId is set', async () => {
    expect(await dest(job(null, 'msp-default'))).toEqual({ channels: [], owner: 'MSP' });
    expect(await dest(job('cus_a'))).toEqual({ channels: [], owner: 'MSP' });
  });
  it('a verified, enabled MSP row is the destination (MspOrg is not added)', async () => {
    await insert('m3', null, true, true);
    expect(await dest(job(null, 'msp-default'))).toEqual({ channels: [slackId('m3')], owner: 'MSP' });
  });
});
