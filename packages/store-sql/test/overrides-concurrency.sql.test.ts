/**
 * Cover and swap requests under concurrency (the evidence is the test:sql job against a real Postgres; on PGlite the two calls run one
 * after the other and must still end in one of the allowed results).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../../api/src/index.js';
import { ADMIN, TUE12, kst } from '../../api/test/contract/rotationsContract.js';
import { JUNHO, OPER, coverBody, oworld } from '../../api/test/contract/overridesContract.js';
import { body } from '../../api/test/helpers.js';
import { openTestDb, type TestDb } from './db.js';
import { sqlFixture } from './sqlFixture.js';

let db: TestDb;
beforeAll(async () => { db = await openTestDb(); }, 120_000);
afterAll(async () => { await db?.close(); });
const make: Parameters<typeof oworld>[0] = (seed) => sqlFixture(db, seed);
const im = (v: number) => ({ 'if-match': String(v) });

describe('two receivers accept overlapping requests at the same time', () => {
  it('exactly one is 200 and the other 409 OVERRIDE_OVERLAP; one ACCEPTED row is left for the range', async () => {
    for (let i = 0; i < 5; i++) {
      const w = await oworld(make);
      try {
        const p1 = body(await w.call(OPER, 'POST', '/rotations/rot_abc/overrides', { body: coverBody({ toContactId: 'ct_junho' }) }));
        const p2 = body(await w.call(OPER, 'POST', '/rotations/rot_abc/overrides', { body: coverBody({ toContactId: 'ct_minjae' }) }));
        const other = createApi({ repo: w.fx.secondRunner(), now: () => w.now });
        const [a, b] = await Promise.all([
          w.call(JUNHO, 'POST', `/rotations/rot_abc/overrides/${p1.id}/accept`, {}),
          other.handle({ method: 'POST', path: `/rotations/rot_abc/overrides/${p2.id}/accept`, auth: ADMIN, requestId: `req_c_${i}` }),
        ]);
        expect([a.status, b.status].sort(), JSON.stringify([a.body, b.body])).toEqual([200, 409]);
        const loser = a.status === 409 ? a : b;
        expect(body(loser).error.code).toBe('OVERRIDE_OVERLAP');
        expect((await w.fx.overrideRows!()).filter((r) => r.status === 'ACCEPTED')).toHaveLength(1);
      } finally { await w.fx.close(); }
    }
  }, 120_000);
});

describe('a request for a shift against the PATCH that changes who holds that shift', () => {
  it('every run ends as (create 201 + PATCH 409 PREVIEW_STALE) or (PATCH 200 + create 403 NOT_PARTY); never (200, 201) or a 5xx', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const w = await oworld(make);
      try {
        expect(w.now.getTime()).toBe(TUE12.getTime());
        const members = ['ct_haeun', 'ct_minjae', 'ct_junho']; // new timetable: Wed A, Thu C (was A), Fri B
        const p = await w.call(ADMIN, 'POST', '/rotations/rot_abc/preview', { body: { members } });
        expect(p.status).toBe(200);
        const c0 = await w.fx.rotationCounts!();
        const reqs0 = (await w.fx.audits()).filter((a) => a.action === 'override.request').length;
        const other = createApi({ repo: w.fx.secondRunner(), now: () => w.now });
        const [create, patch] = await Promise.all([
          w.call(OPER, 'POST', '/rotations/rot_abc/overrides', { body: coverBody({ toContactId: 'ct_junho' }) }),
          other.handle({ method: 'PATCH', path: '/rotations/rot_abc', auth: ADMIN, body: { members, previewHash: body(p).previewHash }, headers: im(0), requestId: `req_p_${i}` }),
        ]);
        const c1 = await w.fx.rotationCounts!();
        const reqs1 = (await w.fx.audits()).filter((a) => a.action === 'override.request').length;
        const result = [create.status, patch.status].join('/');
        if (create.status === 201) {
          expect([create.status, patch.status, body(patch).error.code], result).toEqual([201, 409, 'PREVIEW_STALE']);
          expect((await w.fx.rotationRow!('rot_abc'))!.version).toBe(0);
          const rot = (body(await w.call(ADMIN, 'GET', '/rotations')) as Array<{ id: string; members: Array<{ contactId: string }> }>).find((r) => r.id === 'rot_abc')!;
          expect(rot.members.map((m) => m.contactId)).toEqual(['ct_haeun', 'ct_junho', 'ct_minjae']);
          expect(c1.Override).toBe(c0.Override + 1);
          expect((await w.fx.overrideRows!()).filter((r) => r.status === 'PENDING')).toHaveLength(1);
          seen.add('create-first');
        } else {
          expect([create.status, body(create).error.code, patch.status], result).toEqual([403, 'NOT_PARTY', 200]);
          expect([c1.Override, reqs1]).toEqual([c0.Override, reqs0]);
          const rows = body(await w.call(ADMIN, 'GET', '/rotations/rot_abc/shifts', { query: { from: kst('2026-11-12T09:00').toISOString(), to: kst('2026-11-13T09:00').toISOString() } })).rows;
          expect(rows[0].contactId).toBe('ct_minjae');
          seen.add('patch-first');
        }
      } finally { await w.fx.close(); }
    }
    expect(seen.size).toBeGreaterThan(0);
  }, 180_000);
});
