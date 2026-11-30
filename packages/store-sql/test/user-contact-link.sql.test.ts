/**
 * Linking a User to a Contact under concurrency (the evidence is the test:sql job against a real Postgres; on PGlite the two calls run one
 * after the other and must still end in one of the allowed results).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../../api/src/index.js';
import { ROOT, lworld } from '../../api/test/contract/userContactLinkContract.js';
import { body } from '../../api/test/helpers.js';
import { openTestDb, type TestDb } from './db.js';
import { sqlFixture } from './sqlFixture.js';

let db: TestDb;
beforeAll(async () => { db = await openTestDb(); }, 120_000);
afterAll(async () => { await db?.close(); });
const make: Parameters<typeof lworld>[0] = (seed) => sqlFixture(db, seed);

describe('two Users link the same Contact at the same time', () => {
  it('exactly one is 200 and the other 409 ALREADY_EXISTS; the Contact belongs to the User that got the 200', async () => {
    for (let i = 0; i < 5; i++) {
      const w = await lworld(make);
      try {
        const other = createApi({ repo: w.fx.secondRunner(), now: () => w.sim.now });
        const [a, b] = await Promise.all([
          w.call(ROOT, 'PATCH', '/users/usr_op', { body: { contactId: 'ct_free' } }),
          other.handle({ method: 'PATCH', path: '/users/usr_op2', auth: ROOT, body: { contactId: 'ct_free' }, requestId: `req_l_${i}` }),
        ]);
        expect([a.status, b.status].sort(), JSON.stringify([a.body, b.body])).toEqual([200, 409]);
        expect(body(a.status === 409 ? a : b).error.code).toBe('ALREADY_EXISTS');
        expect(await w.fx.contactUserId!('ct_free')).toBe(a.status === 200 ? 'usr_op' : 'usr_op2');
      } finally { await w.fx.close(); }
    }
  }, 120_000);
});

describe('one User is linked to two different Contacts at the same time', () => {
  it('both are 200 or one of them fails (never a 5xx); afterwards exactly one Contact has that User', async () => {
    for (let i = 0; i < 5; i++) {
      const w = await lworld(make);
      try {
        const other = createApi({ repo: w.fx.secondRunner(), now: () => w.sim.now });
        const [a, b] = await Promise.all([
          w.call(ROOT, 'PATCH', '/users/usr_op', { body: { contactId: 'ct_free' } }),
          other.handle({ method: 'PATCH', path: '/users/usr_op', auth: ROOT, body: { contactId: 'ct_free2' }, requestId: `req_m_${i}` }),
        ]);
        for (const r of [a, b]) expect(r.status, JSON.stringify(r.body)).toBeLessThan(500);
        expect([a.status, b.status]).toContain(200);
        const owners = [await w.fx.contactUserId!('ct_free'), await w.fx.contactUserId!('ct_free2')].filter((u) => u === 'usr_op');
        expect(owners).toHaveLength(1);
      } finally { await w.fx.close(); }
    }
  }, 120_000);
});
