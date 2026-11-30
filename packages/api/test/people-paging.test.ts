/**
 * GET /contacts?kind=INTERNAL paging (API-CONTRACT 8.4 #62: default limit 50, max 200, name-ordered opaque cursor) and the order of checks:
 * who may ask (403 ROLE_REQUIRED, portal without grant 403 PORTAL_GRANT_REQUIRED) comes before the input is looked at (400 VALIDATION_FAILED).
 */
import { describe, expect, it } from 'vitest';
import { body, USERS, world, type World } from './helpers.js';

const STAFF = 230; // more than one page of 200, all active

/** a world (the helper's own store) with STAFF extra active MSP staff */
async function bigWorld(): Promise<World> {
  const w = await world();
  for (let i = 0; i < STAFF; i++) {
    const id = `ct_bulk${String(i).padStart(3, '0')}`;
    w.store.contacts.set(id, { id, kind: 'INTERNAL', customerId: null, name: `Bulk ${String(i).padStart(3, '0')}`, active: true, phone: `+8210555${String(1000 + i)}`, phoneVerifiedAt: new Date('2026-10-01T00:00:00Z') });
  }
  return w;
}
const get = (w: World, auth: Parameters<World['call']>[0], query: Record<string, string | undefined>) => w.call(auth, 'GET', '/contacts', { query });
const wanted = (w: World) => [...w.store.contacts.values()].filter((c) => c.kind === 'INTERNAL' && c.active).length;

describe('GET /contacts?kind=INTERNAL paging', () => {
  it('without limit: 50 people and a cursor; following it gives the rest; the last page has null; no duplicates or gaps', async () => {
    const w = await bigWorld();
    const total = wanted(w);
    expect(total).toBeGreaterThan(100);
    const first = await get(w, USERS.minjae, { kind: 'INTERNAL' });
    expect(first.status).toBe(200);
    expect(body(first).items).toHaveLength(50);
    expect(body(first).nextCursor).not.toBeNull();
    const ids: string[] = body(first).items.map((c: { id: string }) => c.id);
    let cursor: string | null = body(first).nextCursor;
    let pages = 1;
    while (cursor !== null) {
      const r = await get(w, USERS.minjae, { kind: 'INTERNAL', cursor });
      expect(r.status).toBe(200);
      ids.push(...body(r).items.map((c: { id: string }) => c.id));
      cursor = body(r).nextCursor;
      expect(++pages).toBeLessThan(20);
    }
    expect(pages).toBe(Math.ceil(total / 50));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(total);
    expect(new Set(ids)).toEqual(new Set([...w.store.contacts.values()].filter((c) => c.kind === 'INTERNAL' && c.active).map((c) => c.id)));
  });

  it('limit 500 is cut to 200', async () => {
    const w = await bigWorld();
    const r = await get(w, USERS.minjae, { kind: 'INTERNAL', limit: '500' });
    expect(r.status).toBe(200);
    expect(body(r).items).toHaveLength(200);
  });

  it.each([['limit', { limit: '0' }], ['limit', { limit: 'x' }], ['cursor', { cursor: '!!not-a-cursor' }]] as const)('a bad %s is 400 VALIDATION_FAILED', async (field, extra) => {
    const w = await bigWorld();
    const r = await get(w, USERS.minjae, { kind: 'INTERNAL', ...extra });
    expect(r.status).toBe(400);
    expect(body(r).error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(body(r).error.details ?? {})).toContain(field);
  });
});

describe('who may ask comes before the input check', () => {
  it.each([['haeun', USERS.haeun], ['viewer', USERS.viewer]] as const)('%s: 403 ROLE_REQUIRED, also with a bad cursor or limit', async (_n, auth) => {
    const w = await bigWorld();
    for (const query of [{ kind: 'INTERNAL' }, { kind: 'INTERNAL', cursor: '!!bad' }, { kind: 'INTERNAL', limit: '0' }]) {
      const r = await get(w, auth, query);
      expect([r.status, body(r).error.code], JSON.stringify(query)).toEqual([403, 'ROLE_REQUIRED']);
    }
  });

  it('a portal user without a grant: 403 PORTAL_GRANT_REQUIRED, also with a bad cursor (a list GET takes no id, so no 404)', async () => {
    const w = await bigWorld();
    for (const query of [{ kind: 'INTERNAL' }, { kind: 'INTERNAL', cursor: '!!bad' }]) {
      const r = await get(w, USERS.yuna, query);
      expect([r.status, body(r).error.code], JSON.stringify(query)).toEqual([403, 'PORTAL_GRANT_REQUIRED']);
    }
  });

  it('a portal user with the contacts grant: never sees INTERNAL contacts (0 items)', async () => {
    const w = await bigWorld();
    (w.store as unknown as { portalGrantsOf: Map<string, string[]> }).portalGrantsOf.set('cus_mirae', ['contacts']);
    const r = await get(w, USERS.yuna, { kind: 'INTERNAL' });
    expect(r.status).toBe(200);
    expect(body(r).items).toHaveLength(0);
  });
});
