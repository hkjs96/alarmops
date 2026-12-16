/**
 * Contract suite of the INTERNAL-contact and contact-reveals range for staff with `customerIds: '*'` narrowed by `subScopes` (#363).
 * The SAME tests against MemoryApiStore and the SQL store. Expected values come from API-CONTRACT:
 *  - 직원(INTERNAL) 연락처 (B-1): only an all-range ADMIN creates / edits / deletes / verifies one; a narrowed staff member reads (masked)
 *    only the staff who are a Responder of their customers, and every write is the one 404 (the range is inside the store query).
 *  - GET /contact-reveals and customer contacts: the same rule as incidents/resources (scopeSql, nodeVisible/inScope): a customer without a subScopes
 *    entry is seen whole, one with entries only inside them (user decision 12/16, was "only the customers named in subScopes").
 * "Narrowed" is the definition at API-CONTRACT 539 (#361): `customerIds !== '*'` OR any `subScopes` entry.
 * The control group is a '*' ADMIN without subScopes, unchanged.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthContext } from '../../src/index.js';
import { USERS, body } from '../helpers.js';
import { cworld, NARROW_SUBS, type CWorld, type MakeApiFixture } from './apiContract.js';

const star = (sub: { projectId?: string; serviceId?: string }, role: AuthContext['role'] = 'ADMIN'): AuthContext =>
  ({ userId: 'usr_starnarrow', name: 'Star Narrow', kind: 'INTERNAL', customerIds: '*', role, subScopes: [{ customerId: 'cus_mirae', ...sub }] });
const SUBS: Array<{ projectId?: string; serviceId?: string }> = [...NARROW_SUBS, {}]; // {} = a whole-customer entry: still narrowed
const ROOT: AuthContext = { userId: 'usr_root', name: 'Root Admin', kind: 'INTERNAL', customerIds: '*', role: 'ADMIN' };

export function narrowedContactsContract(make: MakeApiFixture): void {
  let w: CWorld;
  const sent: string[] = [];
  const sender = { send: async (m: { to: string }) => { sent.push(m.to); } }; // verify-bulk needs a sender and a secret before it looks at an id
  const open = async (): Promise<CWorld> => (w = await cworld(make, (s) => {
    s.users.get('usr_minjae')!.role = 'ADMIN';
  }, { verification: sender, verificationSecret: 's'.repeat(40) }));
  afterEach(async () => { await w?.fx.close(); });

  const writes = (who: AuthContext): Array<[string, () => Promise<{ status: number; body: any }>]> => {
    const c = (m: 'POST' | 'PATCH' | 'DELETE', p: string, b?: unknown) => async () => { const r = await w.call(who, m, p, { body: b }); return { status: r.status, body: r.body as any }; };
    return [
      ['POST /contacts INTERNAL', c('POST', '/contacts', { kind: 'INTERNAL', name: 'Evil Staff', email: 'evil@msp.example' })],
      ['PATCH /contacts/{staff}', c('PATCH', '/contacts/ct_haeun', { name: 'Hacked' })],
      ['DELETE /contacts/{staff}', c('DELETE', '/contacts/ct_haeun')],
      ['POST /contacts/{staff}/verify manual', c('POST', '/contacts/ct_haeun/verify', { channel: 'EMAIL', method: 'manual' })],
      ['POST /contacts/verify-bulk by id', c('POST', '/contacts/verify-bulk', { contactIds: ['ct_haeun'] })],
    ];
  };
  const state = async (): Promise<string> => JSON.stringify([
    (await w.fx.audits()).length,
    body(await w.call(ROOT, 'GET', '/contacts', { query: { limit: '200' } })),
  ]);

  describe("INTERNAL contacts: customerIds '*' narrowed by subScopes", () => {
    for (const sub of SUBS) {
      it(`ADMIN narrowed to ${JSON.stringify(sub)}: every write on a staff contact is the one 404 and nothing is written`, async () => {
        await open();
        const before = await state();
        for (const [name, run] of writes(star(sub))) {
          const r = await run();
          expect([name, r.status]).toEqual([name, 404]);
        }
        expect(await state()).toBe(before);
        expect(sent).toEqual([]);
      });
    }

    it('control: a "*" ADMIN without subScopes (also with empty subScopes) still creates, edits and marks a staff contact verified', async () => {
      for (const who of [ROOT, { ...ROOT, subScopes: [] } as AuthContext]) {
        await open();
        const made = await w.call(who, 'POST', '/contacts', { body: { kind: 'INTERNAL', name: 'New Staff', email: 'new.staff@msp.example' } });
        expect(made.status).toBe(201);
        const id = body(made).id as string;
        expect((await w.call(who, 'PATCH', `/contacts/${id}`, { body: { name: 'Renamed Staff' } })).status).toBe(200);
        expect((await w.call(who, 'POST', `/contacts/${id}/verify`, { body: { channel: 'EMAIL', method: 'manual' } })).status).toBe(200);
        expect((await w.call(who, 'DELETE', `/contacts/${id}`)).status).toBe(200);
        await w.fx.close();
      }
    });

    it("whole-customer entry only ([{cus_mirae}]): Mirae whole and every other customer whole are readable and writable for customer contacts; staff writes stay 404 (#363, user decision 12/16)", async () => {
      await open();
      const who = star({});
      const list = body(await w.call(who, 'GET', '/contacts', { query: { limit: '200' } })).items as Array<{ id: string; kind: string }>;
      const ids = list.map((c) => c.id);
      expect(ids).toContain('ct_haeun'); // a Responder of Mirae
      expect(ids).toContain('ct_minjae'); // a Responder of Hanbit: Hanbit is a customer the scope sees whole
      expect(ids).toContain('ct_yuna'); // Mirae customer person
      expect(ids).toContain('ct_dohyun'); // Hanbit customer person
      expect((await w.call(who, 'POST', '/contacts', { body: { kind: 'CUSTOMER', customerId: 'cus_mirae', name: 'Mirae Newcomer', email: 'new@mirae.example' } })).status).toBe(201);
      expect((await w.call(who, 'POST', '/contacts', { body: { kind: 'CUSTOMER', customerId: 'cus_hanbit', name: 'Hanbit Newcomer', email: 'new@hanbit.example' } })).status).toBe(201);
      expect((await w.call(who, 'POST', '/contacts', { body: { kind: 'INTERNAL', name: 'Evil Staff', email: 'evil@msp.example' } })).status).toBe(404);
    });

    for (const sub of NARROW_SUBS) {
      it(`narrowed inside Mirae (${JSON.stringify(sub)}): another customer (Hanbit) is listed and writable; Mirae is not whole so its customer contacts are the not-whole rule; staff writes stay 404`, async () => {
        await open();
        const who = star(sub);
        const list = body(await w.call(who, 'GET', '/contacts', { query: { limit: '200' } })).items as Array<{ id: string; kind: string }>;
        const ids = list.map((c) => c.id);
        expect(ids).toContain('ct_dohyun'); // Hanbit CUSTOMER person: shown (was hidden when the range was "customers named in subScopes")
        expect(ids).not.toContain('ct_yuna'); // Mirae is not whole: same as a customer-list staff narrowed inside it
        expect((await w.call(who, 'POST', '/contacts', { body: { kind: 'CUSTOMER', customerId: 'cus_hanbit', name: 'Hanbit Newcomer', email: 'new@hanbit.example' } })).status).toBe(201);
        expect((await w.call(who, 'POST', '/contacts', { body: { kind: 'CUSTOMER', customerId: 'cus_mirae', name: 'Mirae Newcomer', email: 'new@mirae.example' } })).status).toBe(404);
        expect((await w.call(who, 'POST', '/contacts', { body: { kind: 'INTERNAL', name: 'Evil Staff', email: 'evil@msp.example' } })).status).toBe(404);
        expect((await w.call(who, 'PATCH', '/contacts/ct_dohyun', { body: { name: 'Dohyun Renamed' } })).status).toBe(200);
        expect((await w.call(who, 'PATCH', '/contacts/ct_yuna', { body: { name: 'Hacked' } })).status).toBe(404);
      });
    }
  });
}
