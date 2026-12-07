/**
 * Contract suite of GET /user-contact-links (the link / unlink history of staff User <-> Contact, read from AuditLog).
 * The SAME tests against MemoryApiStore and the SQL store. Expected values come from the rules and from the seed below, not from what the code returns:
 * - order of checks: session (401) -> portal user (404) -> role (403 ROLE_REQUIRED, details.role ADMIN) -> range (403 FORBIDDEN) -> input (400 VALIDATION_FAILED);
 * - only AuditLog rows with action user.contact.link / user.contact.unlink AND targetType 'User' AND customerId null are history;
 * - an item shows ids and names only: never a Contact's e-mail, phone or Slack id;
 * - order: at desc, then id desc; paging by an opaque cursor without gaps or repeats.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthContext } from '../../src/index.js';
import { USERS, body } from '../helpers.js';
import { at } from '../../../core/test/world.js';
import { lworld, ROOT, OP, OP2 } from './userContactLinkContract.js';
import type { CWorld, MakeApiFixture } from './apiContract.js';

const stf = (userId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'VIEWER', customerIds: '*' | string[] = '*'): AuthContext => ({ userId, name, kind: 'INTERNAL', customerIds, role });
const VIEWER = stf('usr_viewer', 'Viewer', 'VIEWER');
const NARROW = stf('usr_narrow', 'Narrow Admin', 'ADMIN', ['cus_hanbit']);
const PATH = '/user-contact-links';

/** (action, user.id, before?.id ?? null, after?.id ?? null, actor.kind, actor.id) */
export type Tuple = [string, string, string | null, string | null, string, string | null];
interface Seeded { tuple: Tuple; at: Date }
const key = (t: Tuple): string => JSON.stringify(t);
const tupleOf = (i: any): Tuple => [i.action, i.user.id, i.before?.id ?? null, i.after?.id ?? null, i.actor.kind, i.actor.id];

const SAME_AT = at(60);

/** Writes the history and returns what it must show (computed here from the operations, never read back from the API). */
async function seedHistory(w: CWorld): Promise<Seeded[]> {
  const out: Seeded[] = [];
  const patch = async (when: Date, who: AuthContext, userId: string, contactId: string | null, tuple: Tuple): Promise<void> => {
    w.sim.now = when;
    const r = await w.call(who, 'PATCH', `/users/${userId}`, { body: { contactId } });
    expect([userId, contactId, r.status]).toEqual([userId, contactId, 200]);
    out.push({ tuple, at: when });
  };
  await patch(at(10), ROOT, 'usr_op', 'ct_free', ['LINK', 'usr_op', null, 'ct_free', 'USER', 'usr_root']);
  await patch(at(20), ROOT, 'usr_op', 'ct_free2', ['LINK', 'usr_op', 'ct_free', 'ct_free2', 'USER', 'usr_root']);
  await patch(at(30), ROOT, 'usr_linked', null, ['UNLINK', 'usr_linked', 'ct_a', null, 'USER', 'usr_root']);
  await patch(at(40), USERS.minjae, 'usr_op2', 'ct_b', ['LINK', 'usr_op2', null, 'ct_b', 'USER', 'usr_minjae']);
  const rec = async (when: Date, row: { customerId?: string | null; actorType: 'USER' | 'SYSTEM'; actorId: string | null; action: string; targetType: string; targetId: string; before: unknown; after: unknown }, tuple?: Tuple): Promise<void> => {
    await w.fx.repo.recordAudit({ at: when, customerId: null, ...row });
    if (tuple) out.push({ tuple, at: when });
  };
  const c = (before: string | null, after: string | null) => ({ before: { contactId: before }, after: { contactId: after } });
  // a SYSTEM actor
  await rec(at(50), { actorType: 'SYSTEM', actorId: null, action: 'user.contact.unlink', targetType: 'User', targetId: 'usr_op2', ...c('ct_b', null) }, ['UNLINK', 'usr_op2', 'ct_b', null, 'SYSTEM', null]);
  // three rows at the very same instant
  await rec(SAME_AT, { actorType: 'USER', actorId: 'usr_minjae', action: 'user.contact.unlink', targetType: 'User', targetId: 'usr_haeun', ...c('ct_haeun', null) }, ['UNLINK', 'usr_haeun', 'ct_haeun', null, 'USER', 'usr_minjae']);
  await rec(SAME_AT, { actorType: 'USER', actorId: 'usr_minjae', action: 'user.contact.link', targetType: 'User', targetId: 'usr_root', ...c(null, 'ct_resp') }, ['LINK', 'usr_root', null, 'ct_resp', 'USER', 'usr_minjae']);
  await rec(SAME_AT, { actorType: 'USER', actorId: 'usr_minjae', action: 'user.contact.link', targetType: 'User', targetId: 'usr_minjae', ...c('ct_minjae', 'ct_free') }, ['LINK', 'usr_minjae', 'ct_minjae', 'ct_free', 'USER', 'usr_minjae']);
  // distractors, the newest rows of all (they would be on the first page if they leaked)
  await rec(at(70), { actorType: 'USER', actorId: 'usr_root', action: 'user.update', targetType: 'User', targetId: 'usr_narrow', ...c(null, 'ct_b') }); // (a)
  await rec(at(71), { customerId: 'cus_mirae', actorType: 'USER', actorId: 'usr_root', action: 'user.contact.link', targetType: 'User', targetId: 'usr_viewer', ...c(null, 'ct_b') }); // (b)
  await rec(at(72), { actorType: 'USER', actorId: 'usr_root', action: 'user.contact.link', targetType: 'Contact', targetId: 'ct_off', ...c(null, 'ct_b') }); // (c)
  return out;
}
const DISTRACTED_USERS = ['usr_narrow', 'usr_viewer', 'ct_off'];

export function userContactLinkListContract(make: MakeApiFixture): void {
  let w: CWorld;
  const open = async (): Promise<CWorld> => (w = await lworld(make));
  afterEach(async () => { await w?.fx.close(); });
  const get = (who: AuthContext | null, query: Record<string, string | undefined> = {}) => w.call(who, 'GET', PATH, { query });
  const fields = (r: { body?: any }) => (r.body.error.details.fields as Array<{ field: string }>).map((f) => f.field);
  /** Every item, following nextCursor to the end. */
  const all = async (query: Record<string, string> = {}, who: AuthContext = ROOT): Promise<any[]> => {
    const items: any[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 100; page++) {
      const r = await get(who, { ...query, ...(cursor ? { cursor } : {}) });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      items.push(...body(r).items);
      cursor = body(r).nextCursor;
      if (cursor === null) return items;
    }
    throw new Error('cursor never ended');
  };

  describe('who may ask, before the input is looked at', () => {
    it('no session: 401', async () => {
      await open();
      expect((await get(null)).status).toBe(401);
      expect((await get(null, { cursor: '!!bad', action: 'X' })).status).toBe(401);
    });

    it('a portal user (kind CUSTOMER): 404 NOT_FOUND, also with a bad cursor and action', async () => {
      await open();
      for (const q of [{}, { cursor: '!!bad', action: 'X' }]) {
        const r = await get(USERS.yuna, q);
        expect([r.status, body(r).error.code], JSON.stringify(q)).toEqual([404, 'NOT_FOUND']);
      }
    });

    it('MSP VIEWER and OPERATOR: 403 ROLE_REQUIRED with details.role ADMIN, also with a bad cursor and from (never 400)', async () => {
      await open();
      for (const who of [VIEWER, OP, OP2, USERS.haeun]) {
        for (const q of [{}, { cursor: '!!bad', from: 'yesterday' }]) {
          const r = await get(who, q);
          expect([who.userId, r.status, body(r).error.code, body(r).error.details.role], JSON.stringify(q)).toEqual([who.userId, 403, 'ROLE_REQUIRED', 'ADMIN']);
        }
      }
    });

    it('an ADMIN narrowed to some customers: 403 FORBIDDEN, also with bad input', async () => {
      await open();
      for (const q of [{}, { cursor: '!!bad', from: 'yesterday', action: 'X', limit: '0' }]) {
        const r = await get(NARROW, q);
        expect([r.status, body(r).error.code], JSON.stringify(q)).toEqual([403, 'FORBIDDEN']);
      }
    });
  });

  describe('input', () => {
    it.each([
      ['action', { action: 'FOO' }], ['action', { action: 'link' }], ['action', { action: 'LINK|UNLINK' }],
      ['from', { from: '2026-11-09' }], ['from', { from: '2026-11-09T03:00:00' }], ['from', { from: '2026-11-09T12:00:00+09:00' }], ['from', { from: 'yesterday' }],
      ['to', { to: '2026-11-09' }], ['to', { to: '2026-11-09T12:00:00+09:00' }], ['to', { to: 'x' }],
      ['cursor', { cursor: '!!not-a-cursor' }],
      ['userId', { userId: 'usr op' }], ['userId', { userId: 'usr/op' }], ['userId', { userId: '<b>' }],
      ['contactId', { contactId: 'ct free' }], ['contactId', { contactId: "ct_'x" }],
      ['actorUserId', { actorUserId: 'usr root' }], ['actorUserId', { actorUserId: '../x' }],
      ['limit', { limit: '0' }], ['limit', { limit: 'x' }], ['limit', { limit: '-1' }], ['limit', { limit: '1.5' }],
    ] as Array<[string, Record<string, string>]>)('an all-customer ADMIN with a bad %s (%j): 400 VALIDATION_FAILED on that field', async (field, q) => {
      await open();
      const r = await get(ROOT, q);
      expect([r.status, body(r).error.code, fields(r)], JSON.stringify(q)).toEqual([400, 'VALIDATION_FAILED', [field]]);
    });
  });

  describe('what is shown', () => {
    it('200 { items, nextCursor }; every item has exactly id, at, action, actor, user, before, after, via; every seeded tuple is in the answer', async () => {
      await open();
      const seeded = await seedHistory(w);
      const first = await get(ROOT);
      expect(first.status).toBe(200);
      expect(Object.keys(body(first)).sort()).toEqual(['items', 'nextCursor']);
      const items = await all();
      for (const i of items) {
        expect(Object.keys(i).sort()).toEqual(['action', 'actor', 'after', 'at', 'before', 'id', 'user', 'via']);
        expect(typeof i.id).toBe('string');
        expect(i.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/);
        expect(['LINK', 'UNLINK']).toContain(i.action);
        expect(Object.keys(i.actor).sort()).toEqual(['id', 'kind', 'name']);
        expect(Object.keys(i.user).sort()).toEqual(['id', 'name']);
        for (const side of [i.before, i.after]) if (side !== null) expect(Object.keys(side).sort()).toEqual(['id', 'name']);
      }
      const got = new Set(items.map((i) => key(tupleOf(i))));
      for (const s of seeded) expect(got.has(key(s.tuple)), key(s.tuple)).toBe(true);
    });

    it('UNLINK: after is null, before is the Contact as it was (ct_a, Alma A); a replacing LINK has before ct_free and after ct_free2; the actor and user carry names', async () => {
      await open();
      await seedHistory(w);
      const items = await all();
      const un = items.find((i) => i.action === 'UNLINK' && i.user.id === 'usr_linked');
      expect(un.after).toBeNull();
      expect(un.before).toEqual({ id: 'ct_a', name: 'Alma A' });
      expect(un.user).toEqual({ id: 'usr_linked', name: 'Lena Linked' });
      expect(un.actor).toEqual({ kind: 'USER', id: 'usr_root', name: 'Root Admin' });
      const rep = items.find((i) => i.action === 'LINK' && i.before?.id === 'ct_free');
      expect(rep.before).toMatchObject({ id: 'ct_free', name: 'Freya Free' });
      expect(rep.after).toMatchObject({ id: 'ct_free2', name: 'Frida Free' });
      const first = items.find((i) => i.action === 'LINK' && i.user.id === 'usr_op' && i.before === null);
      expect(first.after).toMatchObject({ id: 'ct_free', name: 'Freya Free' });
    });

    it('a SYSTEM row (actorType SYSTEM, actorId null) shows actor { kind SYSTEM, id null, name null }', async () => {
      await open();
      await seedHistory(w);
      const sys = (await all()).filter((i) => i.actor.kind === 'SYSTEM');
      expect(sys).toHaveLength(1);
      expect(sys[0].actor).toEqual({ kind: 'SYSTEM', id: null, name: null });
      expect(tupleOf(sys[0])).toEqual(['UNLINK', 'usr_op2', 'ct_b', null, 'SYSTEM', null]);
    });

    it('rows that are not link history are absent: (a) customerId null + User + user.update, (b) user.contact.link of customer cus_mirae, (c) user.contact.link on targetType Contact', async () => {
      await open();
      await seedHistory(w);
      const items = await all();
      const users = items.map((i) => i.user.id);
      for (const d of DISTRACTED_USERS) expect(users, d).not.toContain(d);
      const seen = new Set(items.map((i) => key(tupleOf(i))));
      for (const t of [['LINK', 'usr_narrow', null, 'ct_b', 'USER', 'usr_root'], ['LINK', 'usr_viewer', null, 'ct_b', 'USER', 'usr_root'], ['LINK', 'ct_off', null, 'ct_b', 'USER', 'usr_root']]) expect(seen.has(JSON.stringify(t))).toBe(false);
    });

    it('no Contact e-mail, phone or Slack id, and no emailMasked / phoneMasked key anywhere in the answer', async () => {
      await open();
      await seedHistory(w);
      let text = '';
      let cursor: string | null = null;
      do {
        const r = await get(ROOT, { limit: '3', ...(cursor ? { cursor } : {}) });
        expect(r.status).toBe(200);
        text += JSON.stringify(r.body);
        cursor = body(r).nextCursor;
      } while (cursor !== null);
      expect(text.length).toBeGreaterThan(100);
      expect(text).not.toMatch(/ct_[a-z0-9_]*@example\.test/);
      for (const leak of ['+821000000099', 'U_ct_', 'emailMasked', 'phoneMasked']) expect(text).not.toContain(leak);
    });
  });

  describe('order and paging', () => {
    it('different at: at desc; the same at (three rows put in at one instant): id strictly descending', async () => {
      await open();
      await seedHistory(w);
      const items = await all();
      for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
        const [a, b] = [Date.parse(items[i].at), Date.parse(items[j].at)];
        if (a !== b) expect(a, `${items[i].id} before ${items[j].id}`).toBeGreaterThan(b);
      }
      const same = items.filter((i) => Date.parse(i.at) === SAME_AT.getTime());
      expect(same).toHaveLength(3);
      for (let i = 1; i < same.length; i++) expect(same[i - 1].id > same[i].id, `${same[i - 1].id} > ${same[i].id}`).toBe(true);
    });

    it('limit=2 following nextCursor to the end: pages of at most 2, no repeated id, no seeded tuple missing, the last nextCursor is null', async () => {
      await open();
      const seeded = await seedHistory(w);
      const ids: string[] = [];
      const tuples: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const r = await get(ROOT, { limit: '2', ...(cursor ? { cursor } : {}) });
        expect(r.status).toBe(200);
        expect(body(r).items.length).toBeLessThanOrEqual(2);
        for (const i of body(r).items) { ids.push(i.id); tuples.push(key(tupleOf(i))); }
        cursor = body(r).nextCursor;
        if (pages === 0) expect(cursor).not.toBeNull(); // 8 seeded rows do not fit in one page of 2
        expect(++pages).toBeLessThan(100);
      } while (cursor !== null);
      expect(pages).toBeGreaterThanOrEqual(4);
      expect(new Set(ids).size).toBe(ids.length);
      for (const s of seeded) expect(tuples, key(s.tuple)).toContain(key(s.tuple));
    });
  });

  describe('filters', () => {
    /** Applies one filter to the seed (never to the answer) and compares. */
    const check = async (query: Record<string, string>, want: (s: Seeded) => boolean): Promise<void> => {
      const seeded = await seedHistory(w);
      const expected = new Set(seeded.filter(want).map((s) => key(s.tuple)));
      expect(expected.size).toBeGreaterThan(0);
      const got = (await all(query)).map((i) => key(tupleOf(i)));
      expect(new Set(got).size, `duplicate rows for ${JSON.stringify(query)}`).toBe(got.length);
      // Both directions: nothing unexpected in the answer, and every matching seeded row is in it.
      for (const g of got) expect(expected.has(g), `unexpected ${g} for ${JSON.stringify(query)}`).toBe(true);
      for (const e of expected) expect(got, `missing ${e} for ${JSON.stringify(query)}`).toContain(e);
      for (const s of seeded.filter((x) => !want(x))) expect(got, `${key(s.tuple)} does not match`).not.toContain(key(s.tuple));
    };

    it('action=UNLINK', async () => { await open(); await check({ action: 'UNLINK' }, (s) => s.tuple[0] === 'UNLINK'); });
    it('action=LINK', async () => { await open(); await check({ action: 'LINK' }, (s) => s.tuple[0] === 'LINK'); });
    it('userId=usr_op', async () => { await open(); await check({ userId: 'usr_op' }, (s) => s.tuple[1] === 'usr_op'); });
    it('contactId=ct_free matches the Contact before or after', async () => { await open(); await check({ contactId: 'ct_free' }, (s) => s.tuple[2] === 'ct_free' || s.tuple[3] === 'ct_free'); });
    it('actorUserId=usr_root', async () => { await open(); await check({ actorUserId: 'usr_root' }, (s) => s.tuple[4] === 'USER' && s.tuple[5] === 'usr_root'); });
    it('from and to are inclusive on rows at exactly those instants', async () => {
      await open();
      const lo = at(30); const hi = at(50); // both equal a seeded row's time
      await check({ from: lo.toISOString(), to: hi.toISOString() }, (s) => s.at >= lo && s.at <= hi);
    });
    it('from alone and to alone are inclusive on an exact seeded instant', async () => {
      await open();
      const mid = at(30);
      const seeded = await seedHistory(w);
      expect(seeded.some((s) => s.at.getTime() === mid.getTime())).toBe(true);
      const f = (await all({ from: mid.toISOString() })).map((i) => key(tupleOf(i)));
      for (const s of seeded) expect(f.includes(key(s.tuple)), `from: ${key(s.tuple)}`).toBe(s.at >= mid);
      const t = (await all({ to: mid.toISOString() })).map((i) => key(tupleOf(i)));
      for (const s of seeded) expect(t.includes(key(s.tuple)), `to: ${key(s.tuple)}`).toBe(s.at <= mid);
    });
  });
}
