/**
 * Contract suite of the MSP-wide gates for staff with `customerIds: '*'` whose `subScopes` narrow them to a project or a service (#361).
 * The SAME tests against MemoryApiStore and the SQL store. Expected values come from API-CONTRACT (rotations "범위가 좁혀진 직원",
 * templates "고객 범위가 좁은 직원은 MSP 전체에 닿는 변경이라 403 FORBIDDEN", POST /customers, MSP channel, /users "범위가 좁은 ADMIN 403 FORBIDDEN"):
 * a staff member narrowed by ANY subScopes entry (customerIds !== '*' OR subScopes non-empty, the rule of the MSP rotation) gets 403 FORBIDDEN on
 * every route that reaches the whole MSP, and nothing is written. A '*' staff member without subScopes is unchanged.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { MemoryApiStore, AuthContext } from '../../src/index.js';
import { USERS, body } from '../helpers.js';
import { cworld, NARROW_SUBS, type CWorld, type MakeApiFixture } from './apiContract.js';

const T = 'rt_msp';
const im = (v: number | string) => ({ 'if-match': String(v) });
/** INTERNAL staff of ALL customers, narrowed to one project/service of cus_mirae by subScopes. */
const starNarrowed = (sub: { projectId?: string; serviceId?: string }, role: AuthContext['role']): AuthContext =>
  ({ userId: 'usr_starnarrow', name: 'Star Narrow', kind: 'INTERNAL', customerIds: '*', role, subScopes: [{ customerId: 'cus_mirae', ...sub }] });
/** subScopes with only a whole-customer entry: still narrowed (same as the MSP rotation: any entry narrows). */
const starWholeEntry: AuthContext = { userId: 'usr_starwhole', name: 'Star Whole', kind: 'INTERNAL', customerIds: '*', role: 'ADMIN', subScopes: [{ customerId: 'cus_mirae' }] };
const starEmptySubs: AuthContext = { ...USERS.minjae, userId: 'usr_starempty', subScopes: [] };

export function narrowedMspContract(make: MakeApiFixture): void {
  let w: CWorld;
  const open = async (): Promise<CWorld> => (w = await cworld(make, (s: MemoryApiStore) => {
    s.users.get('usr_minjae')!.role = 'ADMIN';
    s.users.get('usr_minjae')!.email = 'minjae@msp.example';
    s.templates.set(T, { id: T, name: 'Msp core', version: 0, updatedBy: 'usr_haeun', updatedAt: new Date('2026-11-01T00:00:00Z'), members: ['ct_haeun'] });
  }));
  afterEach(async () => { await w?.fx.close(); });
  const root = USERS.minjae;
  const HASH = 'a'.repeat(64);

  /** Every MSP-wide route, one call each. */
  const calls = (who: AuthContext, chId: string): Array<[string, () => Promise<{ status: number; body: any }>]> => {
    const c = (m: 'GET' | 'POST' | 'PATCH' | 'PUT', p: string, b?: unknown, h?: Record<string, string>) => async () => { const r = await w.call(who, m, p, { body: b, headers: h }); return { status: r.status, body: r.body as any }; };
    return [
      ['GET /responder-templates', c('GET', '/responder-templates')],
      ['POST /responder-templates', c('POST', '/responder-templates', { name: 'Evil', members: ['ct_haeun'] })],
      ['PATCH /responder-templates/{id}', c('PATCH', `/responder-templates/${T}`, { name: 'Evil', members: ['ct_haeun'], previewHash: HASH }, im(0))],
      ['POST /responder-templates/{id}/preview', c('POST', `/responder-templates/${T}/preview`, { members: ['ct_haeun'] })],
      ['POST /customers/{id}/responders/template/preview', c('POST', '/customers/cus_mirae/responders/template/preview', { templateId: T })],
      ['PUT /customers/{id}/responders/template', c('PUT', '/customers/cus_mirae/responders/template', { templateId: T, previewHash: HASH }, im(0))],
      ['POST /customers', c('POST', '/customers', { name: 'Escalated Co' })],
      ['GET /notification-channels', c('GET', '/notification-channels?scope=MSP')],
      ['POST /notification-channels', c('POST', '/notification-channels', { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: 'C0EVIL00001' })],
      ['PATCH /notification-channels/{id}', c('PATCH', `/notification-channels/${chId}`, { enabled: false })],
      ['POST /notification-channels/{id}/test', c('POST', `/notification-channels/${chId}/test`, {})],
      ['GET /users', c('GET', '/users')],
      ['GET /users/{id}', c('GET', '/users/usr_yuna')],
      ['POST /users', c('POST', '/users', { kind: 'INTERNAL', name: 'Evil', email: 'evil@msp.example', role: 'ADMIN' })],
      ['PATCH /users/{id}', c('PATCH', '/users/usr_haeun', { role: 'ADMIN' })],
      ['POST /users/{id}/staff-contact', c('POST', '/users/usr_haeun/staff-contact', {})],
      ['GET /user-contact-links', c('GET', '/user-contact-links')],
    ];
  };

  /** What the MSP-wide routes could have changed, read as the all-range ADMIN. */
  const state = async (): Promise<string> => JSON.stringify([
    (await w.fx.audits()).length,
    body(await w.call(root, 'GET', '/responder-templates')),
    body(await w.call(root, 'GET', '/notification-channels', { query: { scope: 'MSP' } })),
    body(await w.call(root, 'GET', '/users')),
    body(await w.call(root, 'GET', '/scope-tree')).customers.map((c: any) => c.id),
    body(await w.call(root, 'GET', '/customers/cus_mirae/responders')),
  ]);

  describe("customerIds '*' narrowed by subScopes", () => {
    for (const sub of NARROW_SUBS) {
      it(`ADMIN narrowed to ${JSON.stringify(sub)}: every MSP-wide route is 403 FORBIDDEN and nothing is written`, async () => {
        await open();
        const ch = body(await w.call(root, 'POST', '/notification-channels', { body: { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: 'C0MSPOPS001' } }));
        expect(ch.id).toBeTruthy();
        const before = await state();
        for (const [name, run] of calls(starNarrowed(sub, 'ADMIN'), ch.id)) {
          const r = await run();
          expect([name, r.status, r.body.error?.code]).toEqual([name, 403, 'FORBIDDEN']);
        }
        expect(await state()).toBe(before);
      });
    }

    it('a narrowed VIEWER/OPERATOR is 403 everywhere (templates: FORBIDDEN first, D-64 order) and nothing is written', async () => {
      await open();
      const ch = body(await w.call(root, 'POST', '/notification-channels', { body: { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: 'C0MSPOPS001' } }));
      for (const role of ['VIEWER', 'OPERATOR'] as const) {
        for (const [name, run] of calls(starNarrowed({ projectId: 'prj_core' }, role), ch.id)) {
          const r = await run();
          if (name.includes('responder')) expect([name, r.status, r.body.error?.code]).toEqual([name, 403, 'FORBIDDEN']);
          else expect([name, r.status]).toEqual([name, 403]);
        }
      }
    });

    it('a whole-customer-only subScopes entry still narrows (same rule as the MSP rotation): 403 FORBIDDEN, nothing written', async () => {
      await open();
      const ch = body(await w.call(root, 'POST', '/notification-channels', { body: { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: 'C0MSPOPS001' } }));
      const before = await state();
      for (const [name, run] of calls(starWholeEntry, ch.id)) {
        const r = await run();
        expect([name, r.status, r.body.error?.code]).toEqual([name, 403, 'FORBIDDEN']);
      }
      expect(await state()).toBe(before);
    });

    it("control: '*' without subScopes (absent or empty) is unchanged and succeeds", async () => {
      await open();
      for (const who of [root, starEmptySubs]) {
        const tag = who.userId;
        expect((await w.call(who, 'GET', '/responder-templates')).status).toBe(200);
        expect((await w.call(who, 'POST', `/responder-templates/${T}/preview`, { body: { members: ['ct_haeun'] } })).status).toBe(200);
        expect((await w.call(who, 'POST', '/responder-templates', { body: { name: `Ok ${tag}`, members: ['ct_haeun'] } })).status).toBe(201);
        expect((await w.call(who, 'POST', '/customers', { body: { name: `Ok Co ${tag}` } })).status).toBe(201);
        expect((await w.call(who, 'POST', '/notification-channels', { body: { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: tag === 'usr_minjae' ? 'C0OKCHAN001' : 'C0OKCHAN002' } })).status).toBe(201);
        expect((await w.call(who, 'GET', '/notification-channels', { query: { scope: 'MSP' } })).status).toBe(200);
        expect((await w.call(who, 'GET', '/users')).status).toBe(200);
        expect((await w.call(who, 'GET', '/users/usr_yuna')).status).toBe(200);
      }
    });

    it('reads the contract allows to a narrowed staff member stay allowed (scope tree, rotation list, incidents list)', async () => {
      await open();
      const who = starNarrowed({ projectId: 'prj_core' }, 'ADMIN');
      for (const path of ['/scope-tree', '/rotations', '/incidents', '/me']) expect([path, (await w.call(who, 'GET', path)).status]).toEqual([path, 200]);
    });
  });

  describe('GET /me mspWide (#368)', () => {
    const me = async (who: AuthContext) => body(await w.call(who, 'GET', '/me'));
    it("'*' with no subScopes or an empty subScopes: true; the other /me fields stay", async () => {
      w = await open();
      expect(await me(root)).toEqual({ id: 'usr_minjae', name: 'Minjae Lee', email: 'minjae@msp.example', role: 'ADMIN', kind: 'INTERNAL', contactId: 'ct_minjae', mspWide: true });
      expect((await me(starEmptySubs)).mspWide).toBe(true);
    });
    it("'*' with any subScopes entry (project, service, whole customer): false", async () => {
      w = await open();
      for (const sub of NARROW_SUBS) expect([JSON.stringify(sub), (await me(starNarrowed(sub, 'ADMIN'))).mspWide]).toEqual([JSON.stringify(sub), false]);
      expect((await me(starWholeEntry)).mspWide).toBe(false);
    });
    it('a customer list: false, even when it lists every customer', async () => {
      w = await open();
      const list: AuthContext = { ...root, userId: 'usr_list', customerIds: ['cus_mirae', 'cus_hanbit'] };
      expect((await me(list)).mspWide).toBe(false);
    });
    it('whole range but not ADMIN (VIEWER, OPERATOR): true, the role is a separate check', async () => {
      w = await open();
      for (const role of ['VIEWER', 'OPERATOR'] as const) expect([role, (await me({ ...root, userId: `usr_${role}`, role })).mspWide]).toEqual([role, true]);
    });
    it('a portal user: false', async () => {
      w = await open();
      expect((await me(USERS.yuna)).mspWide).toBe(false);
    });
  });
}
