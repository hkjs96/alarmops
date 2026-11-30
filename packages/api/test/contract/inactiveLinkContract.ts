/**
 * Contract suite "an inactive linked Contact carries no rights" (User -> Contact link, Responder standing).
 * The SAME tests against MemoryApiStore and the SQL store. Expected values come from the rules, not from what the code returns:
 * - a staff User whose linked Contact is inactive has NO contact for permission purposes: /me contactId null, not a Responder anywhere,
 *   "mine" views and assignee=me are empty, reveal falls back to the non-Responder standing (OPERATOR 403 NOT_A_RESPONDER, ADMIN EMERGENCY with a reason),
 *   and a shift-handover request is refused to somebody who is no party (403 NOT_PARTY) before the body is read;
 * - the link itself (Contact.userId / User.contactId, GET /users, audit rows) is not touched by deactivating or reactivating the Contact;
 * - the session of a portal user does not depend on its Contact being active (sub-scopes stay); the fail-closed customer check stays;
 * - everyone with an active Contact (or none) is unchanged.
 * Every request below gets a fresh `auth` built from sessionPrincipal (what the console adapter does on every request).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { authFromPrincipal, type AuthContext, type MemoryApiStore } from '../../src/index.js';
import { body } from '../helpers.js';
import { cworld, type CWorld, type MakeApiFixture } from './apiContract.js';
import { ADMIN, type RWorld } from './rotationsContract.js';
import { JUNHO, OPER, coverBody, oworld } from './overridesContract.js';

const ROOT: AuthContext = { userId: 'usr_root', name: 'Root Admin', kind: 'INTERNAL', customerIds: '*', role: 'ADMIN' }; // all customers, no Contact

/** The cworld plus the users of the contract (staff linked to ct_haeun / ct_minjae, a root ADMIN without Contact, two portal users) and a project scope for Yuna. */
function iworld(make: MakeApiFixture): Promise<CWorld> {
  return cworld(make, (s: MemoryApiStore) => {
    const user = (id: string, name: string, contactId: string | null, role: 'ADMIN' | 'OPERATOR' | 'VIEWER', customerId: string | null = null) =>
      s.users.set(id, { id, name, contactId, email: `${id}@example.test`, role, customerId });
    user('usr_root', 'Root Admin', null, 'ADMIN');
    user('usr_minjae', 'Minjae Lee', 'ct_minjae', 'ADMIN');
    user('usr_haeun', 'Haeun Kim', 'ct_haeun', 'OPERATOR');
    user('usr_yuna', 'Yuna Seo', 'ct_yuna', 'VIEWER', 'cus_mirae');
    // a portal user whose CUSTOMER Contact belongs to another customer than the User does (fail-closed case)
    s.contacts.set('ct_mm', { ...s.contacts.get('ct_yuna')!, id: 'ct_mm', name: 'Mismatch Person', email: 'mm@example.test', phone: '+821000000077', slackUserId: 'U_mm', customerId: 'cus_mirae' } as never);
    user('usr_mm', 'Mismatch Person', 'ct_mm', 'VIEWER', 'cus_hanbit');
    s.contactScopes.push({ contactId: 'ct_yuna', customerId: 'cus_mirae', scopeType: 'PROJECT', scopeId: 'prj_data', role: 'PORTAL_USER' });
  });
}

export function inactiveLinkContract(make: MakeApiFixture): void {
  let w: CWorld;
  let rw: RWorld | undefined;
  const open = async (): Promise<CWorld> => (w = await iworld(make));
  afterEach(async () => { await w?.fx.close(); await rw?.fx.close(); rw = undefined; });

  /** A fresh auth from the session lookup, as on every console request. */
  const as = async (userId: string): Promise<AuthContext> => {
    const p = await w.fx.repo.sessionPrincipal(userId);
    expect(p, `session of ${userId}`).not.toBeNull();
    return authFromPrincipal(p!);
  };
  const callAs = async (userId: string, method: 'GET' | 'POST' | 'PATCH', path: string, opts: { query?: Record<string, string>; body?: unknown } = {}) => w.call(await as(userId), method, path, opts);
  const setActive = async (contactId: string, active: boolean): Promise<void> => {
    const r = await w.call(ROOT, 'PATCH', `/contacts/${contactId}`, { body: { active } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const me = async (userId: string) => body(await callAs(userId, 'GET', '/me')).contactId;
  const reveal = (userId: string, contactId: string, b: Record<string, unknown> = { channel: 'PHONE' }) => callAs(userId, 'POST', `/contacts/${contactId}/reveal`, { body: b });
  const revealCounts = async () => ({
    log: (await w.fx.revealRows!()).length,
    audit: (await w.fx.audits()).filter((a) => a.action === 'contact.reveal').length,
  });
  const linkAuditCount = async () => (await w.fx.audits()).filter((a) => a.action === 'user.contact.unlink' || a.action === 'user.contact.link').length;
  const miraeNode = async (userId: string) => (body(await callAs(userId, 'GET', '/scope-tree')).customers as any[]).find((c) => c.id === 'cus_mirae');
  const mineIncidentCustomers = async (userId: string): Promise<string[]> => (body(await callAs(userId, 'GET', '/incidents', { query: { mine: '1' } })).items as any[]).map((i) => i.org.customer?.id);
  const assigneeMe = async (userId: string): Promise<string[]> => (body(await callAs(userId, 'GET', '/incidents', { query: { assignee: 'me' } })).items as any[]).map((i) => i.id);
  const code = (r: { body?: any }) => r.body?.error?.code as string | undefined;

  describe('the linked Contact is switched off (Haeun, OPERATOR, Responder of Mirae through ct_haeun)', () => {
    it('contactIdForUser and GET /me: ct_haeun before, null after', async () => {
      await open();
      expect(await w.fx.repo.contactIdForUser('usr_haeun')).toBe('ct_haeun');
      expect(await me('usr_haeun')).toBe('ct_haeun');
      expect((await w.fx.repo.sessionPrincipal('usr_haeun'))?.contactId).toBe('ct_haeun');
      await setActive('ct_haeun', false);
      expect(await w.fx.repo.contactIdForUser('usr_haeun')).toBeNull();
      expect(await me('usr_haeun')).toBeNull();
      expect((await w.fx.repo.sessionPrincipal('usr_haeun'))?.contactId).toBeNull();
    });

    it('responderCustomerIds: cus_mirae before, gone after', async () => {
      await open();
      expect(await w.fx.repo.responderCustomerIds('usr_haeun')).toContain('cus_mirae');
      await setActive('ct_haeun', false);
      expect(await w.fx.repo.responderCustomerIds('usr_haeun')).not.toContain('cus_mirae');
    });

    it('reveal of a customer contact: 200 NORMAL before; after 403 NOT_A_RESPONDER and no ContactRevealLog / contact.reveal audit row', async () => {
      await open();
      const ok = await reveal('usr_haeun', 'ct_seojun');
      expect([ok.status, body(ok).mode]).toEqual([200, 'NORMAL']);
      await setActive('ct_haeun', false);
      const n = await revealCounts();
      const r = await reveal('usr_haeun', 'ct_seojun');
      expect([r.status, code(r)]).toEqual([403, 'NOT_A_RESPONDER']);
      expect(await revealCounts()).toEqual(n);
    });

    it('an ADMIN Responder of Hanbit (Minjae): NORMAL without reason before; Contact off: 422 EMERGENCY_REASON_REQUIRED (nothing logged), 200 EMERGENCY with a reason, back to NORMAL when switched on again', async () => {
      await open();
      const first = await reveal('usr_minjae', 'ct_dohyun');
      expect([first.status, body(first).mode]).toEqual([200, 'NORMAL']);
      await setActive('ct_minjae', false);
      const n = await revealCounts();
      const noReason = await reveal('usr_minjae', 'ct_dohyun');
      expect([noReason.status, code(noReason)]).toEqual([422, 'EMERGENCY_REASON_REQUIRED']);
      expect(await revealCounts()).toEqual(n);
      const withReason = await reveal('usr_minjae', 'ct_dohyun', { channel: 'PHONE', reason: 'SEV-1 and nobody answers' });
      expect([withReason.status, body(withReason).mode]).toEqual([200, 'EMERGENCY']);
      await setActive('ct_minjae', true);
      const back = await reveal('usr_minjae', 'ct_dohyun');
      expect([back.status, body(back).mode]).toEqual([200, 'NORMAL']);
    });

    it('GET /scope-tree: the cus_mirae node stays but mine is false (true before)', async () => {
      await open();
      expect((await miraeNode('usr_haeun')).mine).toBe(true);
      await setActive('ct_haeun', false);
      const node = await miraeNode('usr_haeun');
      expect(node).toBeDefined();
      expect(node.mine).toBe(false);
    });

    it('GET /incidents?mine=1: a cus_mirae item before, none after', async () => {
      await open();
      expect(await mineIncidentCustomers('usr_haeun')).toContain('cus_mirae');
      await setActive('ct_haeun', false);
      expect(await mineIncidentCustomers('usr_haeun')).not.toContain('cus_mirae');
    });

    it('GET /customers/cus_mirae/responders: canReveal of every entry is the Responder value before (true) and the non-Responder OPERATOR value after (false)', async () => {
      await open();
      const flags = async () => {
        const b = body(await callAs('usr_haeun', 'GET', '/customers/cus_mirae/responders'));
        expect(b.people.length).toBeGreaterThan(0);
        expect(b.staff.length).toBeGreaterThan(0);
        return { people: b.people.map((p: any) => [p.canReveal, p.revealRequiresReason]), staff: b.staff.map((p: any) => [p.canReveal, p.revealRequiresReason]) };
      };
      const before = await flags();
      for (const f of [...before.people, ...before.staff]) expect(f).toEqual([true, false]);
      await setActive('ct_haeun', false);
      const after = await flags();
      for (const f of [...after.people, ...after.staff]) expect(f).toEqual([false, false]);
    });

    it('GET /incidents?assignee=me: the Mirae incident (assigned to ct_haeun) before, empty after, back when switched on again', async () => {
      await open();
      expect(await assigneeMe('usr_haeun')).toEqual([w.ids.mirae]);
      await setActive('ct_haeun', false);
      expect(await assigneeMe('usr_haeun')).toEqual([]);
      await setActive('ct_haeun', true);
      expect(await assigneeMe('usr_haeun')).toEqual([w.ids.mirae]);
    });

    it('switching on again: with a fresh auth on the next request all five values are the ones from before', async () => {
      await open();
      const five = async () => {
        const r = await reveal('usr_haeun', 'ct_seojun');
        return {
          me: await me('usr_haeun'),
          responder: (await w.fx.repo.responderCustomerIds('usr_haeun')).includes('cus_mirae'),
          mine: (await miraeNode('usr_haeun')).mine,
          reveal: [r.status, r.status === 200 ? body(r).mode : code(r)],
          assignee: await assigneeMe('usr_haeun'),
        };
      };
      const expected = { me: 'ct_haeun', responder: true, mine: true, reveal: [200, 'NORMAL'], assignee: [w.ids.mirae] };
      expect(await five()).toEqual(expected);
      await setActive('ct_haeun', false);
      expect(await five()).toEqual({ me: null, responder: false, mine: false, reveal: [403, 'NOT_A_RESPONDER'], assignee: [] });
      await setActive('ct_haeun', true);
      expect(await five()).toEqual(expected);
    });

    it('the link is not touched: Contact.userId / User.contactId, GET /users contactId and contactName stay, no user.contact.link / unlink audit row', async () => {
      await open();
      const users = async () => (body(await w.call(ROOT, 'GET', '/users')).items as any[]).find((u) => u.id === 'usr_haeun');
      const n = await linkAuditCount();
      expect(n).toBe(0);
      for (const active of [false, true]) {
        await setActive('ct_haeun', active);
        expect(await w.fx.contactUserId!('ct_haeun')).toBe('usr_haeun');
        const u = await users();
        expect([u.contactId, u.contactName]).toEqual(['ct_haeun', 'Haeun Kim']);
        expect(await linkAuditCount()).toBe(0);
      }
    });
  });

  describe('portal users', () => {
    it('isolation: Yuna\'s Contact off: sessionPrincipal subScopes unchanged and not empty; scope-tree shows only that project; no Mirae incident outside it', async () => {
      await open();
      const p0 = await w.fx.repo.sessionPrincipal('usr_yuna');
      expect(p0).not.toBeNull();
      expect(p0!.subScopes.length).toBeGreaterThan(0);
      await setActive('ct_yuna', false);
      const p1 = await w.fx.repo.sessionPrincipal('usr_yuna');
      expect(p1).not.toBeNull();
      expect(p1!.subScopes).toEqual(p0!.subScopes);
      const auth = authFromPrincipal(p1!);
      const tree = body(await w.call(auth, 'GET', '/scope-tree')).customers as any[];
      expect(tree.map((c) => c.id)).toEqual(['cus_mirae']);
      expect(tree[0].projects).toHaveLength(1);
      expect(JSON.stringify(tree[0].projects)).toContain('data-platform');
      expect(JSON.stringify(tree[0].projects)).not.toContain('payments-api');
      const items = body(await w.call(auth, 'GET', '/incidents')).items as any[];
      expect(items.map((i) => i.id)).not.toContain(w.ids.mirae);
      expect(items).toEqual([]);
    });

    it('fail closed stays on the linked Contact: a CUSTOMER Contact of another customer than User.customerId means no session, active or not', async () => {
      await open();
      expect(await w.fx.repo.sessionPrincipal('usr_mm')).toBeNull();
      await setActive('ct_mm', false);
      expect(await w.fx.repo.sessionPrincipal('usr_mm')).toBeNull();
    });
  });

  describe('everybody else is as before', () => {
    it('with ct_haeun off: Minjae (active Contact) and Root (no Contact) keep /me, responderCustomerIds, reveal and assignee=me', async () => {
      await open();
      await setActive('ct_haeun', false);
      expect(await me('usr_minjae')).toBe('ct_minjae');
      expect(await w.fx.repo.responderCustomerIds('usr_minjae')).toEqual(['cus_hanbit']);
      const ok = await reveal('usr_minjae', 'ct_dohyun');
      expect([ok.status, body(ok).mode]).toEqual([200, 'NORMAL']);
      expect(await assigneeMe('usr_minjae')).toEqual([w.ids.hanbit]); // the Hanbit incident is assigned to ct_minjae

      expect(await me('usr_root')).toBeNull();
      expect(await w.fx.repo.responderCustomerIds('usr_root')).toEqual([]);
      const noReason = await reveal('usr_root', 'ct_yuna');
      expect([noReason.status, code(noReason)]).toEqual([422, 'EMERGENCY_REASON_REQUIRED']);
      const emergency = await reveal('usr_root', 'ct_yuna', { channel: 'PHONE', reason: 'SEV-1 and nobody answers' });
      expect([emergency.status, body(emergency).mode]).toEqual([200, 'EMERGENCY']);
      expect(await assigneeMe('usr_root')).toEqual([]); // no linked Contact: nothing matches, in memory and in SQL (sentinel without NUL)
    });
  });

  describe('shift handover (Junho, OPERATOR, linked to ct_junho)', () => {
    const rotOpen = async (): Promise<RWorld> => (rw = await oworld(make));
    const deactivateJunho = async (): Promise<void> => {
      const r = await rw!.call(ADMIN, 'PATCH', '/contacts/ct_junho', { body: { active: false } });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    };
    const accept = (auth: AuthContext, id: string) => rw!.call(auth, 'POST', `/rotations/rot_abc/overrides/${id}/accept`, {});
    const rows = async () => (await rw!.fx.overrideRows!()).map((r) => [r.id, r.status]);

    it('Junho with an inactive Contact is no party: POST is 403 NOT_PARTY before the body is looked at (valid body and broken body alike); no row', async () => {
      await rotOpen();
      await deactivateJunho();
      const before = JSON.stringify([await rw!.fx.rotationCounts!(), await rows()]);
      for (const b of [coverBody({ toContactId: 'ct_minjae' }), {}, 'not an object']) {
        const r = await rw!.call(JUNHO, 'POST', '/rotations/rot_abc/overrides', { body: b });
        expect([r.status, body(r).error.code]).toEqual([403, 'NOT_PARTY']);
      }
      expect(JSON.stringify([await rw!.fx.rotationCounts!(), await rows()])).toBe(before);
    });

    it('accept of a request that was made to him: Junho gets 403 NOT_PARTY, ADMIN gets 400 VALIDATION_FAILED on toContactId; the row stays PENDING, no override.accept audit', async () => {
      await rotOpen();
      const made = await rw!.call(OPER, 'POST', '/rotations/rot_abc/overrides', { body: coverBody() });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const id = body(made).id as string;
      await deactivateJunho();
      const j = await accept(JUNHO, id);
      expect([j.status, body(j).error.code]).toEqual([403, 'NOT_PARTY']);
      const a = await accept(ADMIN, id);
      expect([a.status, body(a).error.code]).toEqual([400, 'VALIDATION_FAILED']);
      expect((body(a).error.details.fields as Array<{ field: string }>).map((f) => f.field)).toContain('toContactId');
      expect((await rw!.fx.overrideRows!()).find((r) => r.id === id)!.status).toBe('PENDING');
      expect((await rw!.fx.audits()).filter((x) => x.action === 'override.accept')).toHaveLength(0);
    });
  });
}
