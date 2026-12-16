/**
 * R-6 on the customer-level routes of call order and Responders (#357): staff narrowed to one project or service of the
 * SAME customer get the one 404 of an unknown customer (bytes), nothing is written, and the whole-customer controls still
 * work. The SAME tests run against MemoryApiStore and the SQL store.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { USERS, body, wire } from '../helpers.js';
import { cworld, NARROW_ROLES, NARROW_SUBS, narrowedStaff, WIDE_STAFF, type CWorld, type MakeApiFixture } from './apiContract.js';
import type { AuthContext } from '../../src/index.js';

type Call = { label: string; method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; tail: string; body?: unknown; ifMatch?: boolean };
const CUS = 'cus_mirae';

export function scopedR6Contract(make: MakeApiFixture): void {
  let w: CWorld;
  const open = async (): Promise<CWorld> => { await w?.fx.close(); return (w = await cworld(make)); };
  afterEach(async () => { await w?.fx.close(); });
  const admin = USERS.minjae;
  const path = (cid: string, c: Call) => `/customers/${cid}${c.tail}`;
  const headers = (c: Call, versions: { paging: number; responders: number }): Record<string, string> => (c.ifMatch ? { 'if-match': String(c.tail.startsWith('/paging') ? versions.paging : versions.responders) } : {});
  const versions = async () => ({
    paging: body(await w.call(admin, 'GET', `/customers/${CUS}/paging`)).version as number,
    responders: body(await w.call(admin, 'GET', `/customers/${CUS}/responders`)).version as number,
  });

  const READS: Call[] = [
    { label: 'GET paging', method: 'GET', tail: '/paging' },
    { label: 'GET paging-health', method: 'GET', tail: '/paging-health' },
    { label: 'GET responders', method: 'GET', tail: '/responders' },
  ];
  const WRITES: Call[] = [
    { label: 'PUT paging', method: 'PUT', tail: '/paging', body: { style: 'ALL_AT_ONCE', plan: 'URGENT' }, ifMatch: true },
    { label: 'POST responders', method: 'POST', tail: '/responders', body: { contactId: 'ct_minjae' }, ifMatch: true },
    { label: 'PATCH responders', method: 'PATCH', tail: '/responders/ct_yuna', body: { role: 'NOTIFY_ONLY' }, ifMatch: true },
    { label: 'DELETE responders', method: 'DELETE', tail: '/responders/ct_seojun', ifMatch: true },
  ];

  /** Everything a leak could change: incidents/jobs/audit count, commands, and the customer-level reads. */
  const state = async () => JSON.stringify([
    await w.snapshot(), w.commands.sent,
    wire(await w.call(admin, 'GET', `/customers/${CUS}/paging`, { requestId: 'r' })),
    wire(await w.call(admin, 'GET', `/customers/${CUS}/paging-health`, { requestId: 'r' })),
    wire(await w.call(admin, 'GET', `/customers/${CUS}/responders`, { requestId: 'r' })),
    wire(await w.call(admin, 'GET', `/customers/${CUS}`, { requestId: 'r' })),
  ]);

  describe('call order and Responders: staff narrowed inside the same customer (R-6)', () => {
    it('paging, paging-health and Responders (GET/PUT/POST/PATCH/DELETE) are the unknown-customer 404 (bytes) for every narrow scope and role, and write nothing', async () => {
      await open();
      const v = await versions();
      const before = await state();
      for (const sub of NARROW_SUBS) {
        for (const role of NARROW_ROLES) {
          const who = narrowedStaff(sub, role);
          for (const c of [...READS, ...WRITES]) {
            const label = `${JSON.stringify(sub)} ${role} ${c.label}`;
            const r = await w.call(who, c.method, path(CUS, c), { body: c.body, headers: headers(c, v), requestId: 'req_same' });
            const miss = await w.call(who, c.method, path('cus_nope', c), { body: c.body, headers: headers(c, v), requestId: 'req_same' });
            expect([label, r.status]).toEqual([label, 404]);
            expect(wire(r), label).toBe(wire(miss));
          }
        }
      }
      expect(await state()).toBe(before);
    });

    it('control: whole-customer staff (and one narrow entry plus a whole-customer entry) succeed on the same requests with the same bodies; two narrow entries are 404', async () => {
      const { wide, mixed, twoNarrow } = WIDE_STAFF;
      for (const [who, want] of [[wide, 'ok'], [mixed, 'ok'], [twoNarrow, 404]] as const) {
        await open();
        const v = await versions();
        for (const c of READS) {
          const r = await w.call(who, c.method, path(CUS, c));
          expect([who.userId, c.label, r.status]).toEqual([who.userId, c.label, want === 'ok' ? 200 : 404]);
        }
        for (const c of WRITES) {
          const r = await w.call(who, c.method, path(CUS, c), { body: c.body, headers: headers(c, v) });
          expect([who.userId, c.label, r.status]).toEqual([who.userId, c.label, want === 'ok' ? (c.method === 'POST' ? 201 : 200) : 404]);
          if (want === 'ok') Object.assign(v, await versions());
        }
      }
    });

    it('the narrowed staff still see the customer in /scope-tree (only the customer-level routes hide)', async () => {
      await open();
      for (const sub of NARROW_SUBS) {
        const who = narrowedStaff(sub, 'ADMIN');
        const tree = body(await w.call(who, 'GET', '/scope-tree')).customers as any[];
        expect(tree.map((c) => c.id), JSON.stringify(sub)).toEqual([CUS]);
      }
    });
  });

  describe('responder template routes: staff narrowed inside the same customer (R-6, D-33)', () => {
    // API-CONTRACT "Responder 템플릿": staff whose customer range is narrow get 403 FORBIDDEN (it reaches every customer);
    // portal users 404. The check runs before the customer is looked up, so an unknown id gives the same 403.
    it('PUT and preview: 403 FORBIDDEN, the same bytes for an unknown customer, nothing written; the all-customer ADMIN control works', async () => {
      await open();
      const made = await w.call(admin, 'POST', '/responder-templates', { body: { name: 'Infra core', members: ['ct_haeun'] } });
      expect(made.status).toBe(201);
      const tid = body(made).id as string;
      const prev = (who: AuthContext, cid: string) => w.call(who, 'POST', `/customers/${cid}/responders/template/preview`, { body: { templateId: tid }, requestId: 'req_same' });
      const put = (who: AuthContext, cid: string, hash: string) => w.call(who, 'PUT', `/customers/${cid}/responders/template`, { body: { templateId: tid, previewHash: hash }, headers: { 'if-match': '0' }, requestId: 'req_same' });
      const before = await state();
      for (const sub of NARROW_SUBS) {
        for (const role of NARROW_ROLES) {
          const who = narrowedStaff(sub, role);
          const label = `${JSON.stringify(sub)} ${role}`;
          for (const [name, run] of [['preview', (cid: string) => prev(who, cid)], ['PUT', (cid: string) => put(who, cid, 'a'.repeat(64))]] as const) {
            const r = await run(CUS);
            expect([label, name, r.status]).toEqual([label, name, 403]);
            expect(body(r).error.code).toBe('FORBIDDEN');
            expect(wire(r), `${label} ${name}`).toBe(wire(await run('cus_nope')));
          }
        }
      }
      for (const who of [WIDE_STAFF.wide, WIDE_STAFF.mixed, WIDE_STAFF.twoNarrow]) expect([who.userId, (await prev(who, CUS)).status]).toEqual([who.userId, 403]);
      expect(await state()).toBe(before);
      expect(await w.fx.repo.respondersState(CUS)).toMatchObject({ version: 0 });
      const p = await prev(admin, CUS);
      expect(p.status).toBe(200);
      expect((await put(admin, CUS, body(p).previewHash)).status).toBe(200);
    });
  });

  describe('customers: GET /customers/{id} and the list for staff narrowed inside the same customer (R-6)', () => {
    it('GET /customers/{id} is the unknown-id 404 (bytes); GET /customers does not list the customer for them (200, not 404); controls list it', async () => {
      await open();
      const before = await state();
      for (const sub of NARROW_SUBS) {
        for (const role of NARROW_ROLES) {
          const who = narrowedStaff(sub, role);
          const label = `${JSON.stringify(sub)} ${role}`;
          const r = await w.call(who, 'GET', `/customers/${CUS}`, { requestId: 'req_same' });
          expect([label, r.status]).toEqual([label, 404]);
          expect(wire(r), label).toBe(wire(await w.call(who, 'GET', '/customers/cus_nope', { requestId: 'req_same' })));
          const list = await w.call(who, 'GET', '/customers');
          expect([label, list.status]).toEqual([label, 200]);
          expect(body(list).items, label).toEqual([]);
        }
      }
      expect(await state()).toBe(before);
      const { wide, mixed, twoNarrow } = WIDE_STAFF;
      for (const [who, listed] of [[wide, true], [mixed, true], [twoNarrow, false]] as const) {
        expect([who.userId, (await w.call(who, 'GET', `/customers/${CUS}`)).status]).toEqual([who.userId, listed ? 200 : 404]);
        expect([who.userId, (body(await w.call(who, 'GET', '/customers')).items as any[]).map((c) => c.id)]).toEqual([who.userId, listed ? [CUS] : []]);
      }
    });
  });
}
