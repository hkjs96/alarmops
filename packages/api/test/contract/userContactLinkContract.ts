/**
 * Contract suite of "link a staff User to a Contact" (PATCH /users/{id} { contactId }, contactId / contactName on /users, /me follows the link).
 * The SAME tests against MemoryApiStore and the SQL store. Expected values come from the rules, not from what the code returns:
 * - only an ADMIN with the all-customer range links; nobody links or unlinks their own User (the link is a permission input: Responder);
 * - the Contact must be an active INTERNAL one with no User yet; every "cannot use this Contact" case answers alike (no probing);
 * - one audit row per change, `user.contact.link` / `user.contact.unlink`, before/after hold the contactId only.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Contact } from '@alarmops/core';
import type { MemoryApiStore, AuthContext } from '../../src/index.js';
import { USERS, body } from '../helpers.js';
import { cworld, type CWorld, type MakeApiFixture } from './apiContract.js';

const stf = (userId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'VIEWER', customerIds: '*' | string[] = '*'): AuthContext => ({ userId, name, kind: 'INTERNAL', customerIds, role });
export const ROOT = stf('usr_root', 'Root Admin', 'ADMIN'); // ADMIN, all customers, no Contact, Responder nowhere
export const MINJAE = USERS.minjae; // ADMIN, all customers, linked to ct_minjae
export const OP = stf('usr_op', 'Oscar Operator', 'OPERATOR'); // staff, no Contact
export const OP2 = stf('usr_op2', 'Olivia Operator', 'OPERATOR'); // staff, no Contact
const VIEWER = stf('usr_viewer', 'Viewer', 'VIEWER');
const NARROW = stf('usr_narrow', 'Narrow Admin', 'ADMIN', ['cus_hanbit']);
const LINKED = stf('usr_linked', 'Lena Linked', 'OPERATOR'); // linked to ct_a

const contact = (id: string, name: string, extra: Partial<Contact> = {}): Contact => ({
  id, name, kind: 'INTERNAL', customerId: null, active: true, email: `${id}@example.test`, phone: '+821000000099', slackUserId: `U_${id}`,
  emailVerifiedAt: new Date('2026-10-01T00:00:00Z'), phoneVerifiedAt: new Date('2026-10-01T00:00:00Z'), slackVerifiedAt: new Date('2026-10-01T00:00:00Z'), ...extra,
});

/** The cworld plus: unlinked staff, free INTERNAL contacts (ct_free, ct_free2, ct_resp = Responder of Mirae, ct_a, ct_b), an inactive one (ct_off). */
export async function lworld(make: MakeApiFixture): Promise<CWorld> {
  return cworld(make, (s: MemoryApiStore) => {
    const user = (id: string, name: string, contactId: string | null, role: 'ADMIN' | 'OPERATOR' | 'VIEWER', customerId: string | null = null) =>
      s.users.set(id, { id, name, contactId, email: `${id}@example.test`, role, customerId });
    user('usr_root', 'Root Admin', null, 'ADMIN');
    user('usr_minjae', 'Minjae Lee', 'ct_minjae', 'ADMIN');
    user('usr_haeun', 'Haeun Kim', 'ct_haeun', 'OPERATOR');
    user('usr_viewer', 'Viewer', null, 'VIEWER');
    user('usr_op', 'Oscar Operator', null, 'OPERATOR');
    user('usr_op2', 'Olivia Operator', null, 'OPERATOR');
    user('usr_narrow', 'Narrow Admin', null, 'ADMIN');
    user('usr_linked', 'Lena Linked', 'ct_a', 'OPERATOR');
    user('usr_yuna', 'Yuna Seo', 'ct_yuna', 'VIEWER', 'cus_mirae');
    user('usr_dohyun', 'Dohyun Han', 'ct_dohyun', 'VIEWER', 'cus_hanbit');
    for (const c of [contact('ct_free', 'Freya Free'), contact('ct_free2', 'Frida Free'), contact('ct_resp', 'Rhea Responder'), contact('ct_a', 'Alma A'), contact('ct_b', 'Bram B'),
      contact('ct_off', 'Olga Off', { active: false })]) s.contacts.set(c.id, c);
    s.responders.push({ customerId: 'cus_mirae', contactId: 'ct_resp', role: 'PAGEABLE' });
  });
}

const patch = (w: CWorld, who: AuthContext, id: string, b: unknown) => w.call(who, 'PATCH', `/users/${id}`, { body: b });
const getUser = async (w: CWorld, id: string) => body(await w.call(ROOT, 'GET', `/users/${id}`));
const linkAudits = async (w: CWorld) => (await w.fx.audits()).filter((a) => a.action === 'user.contact.link' || a.action === 'user.contact.unlink');
const owner = (w: CWorld, contactId: string) => w.fx.contactUserId!(contactId);
const fields = (r: { body?: any }) => (r.body.error.details.fields as Array<{ field: string }>).map((f) => f.field);
const sameError = (r: { status: number; body?: any }) => ({ status: r.status, error: { ...r.body.error, requestId: '' } });

export function userContactLinkContract(make: MakeApiFixture): void {
  let w: CWorld;
  const open = async (): Promise<CWorld> => (w = await lworld(make));
  afterEach(async () => { await w?.fx.close(); });

  describe('link and read back', () => {
    it('an all-customer ADMIN links an unlinked staff User to a free active INTERNAL Contact: 200, and the answer and a later GET carry its id and name', async () => {
      await open();
      const r = await patch(w, ROOT, 'usr_op', { contactId: 'ct_free' });
      expect(r.status).toBe(200);
      expect(body(r)).toMatchObject({ id: 'usr_op', contactId: 'ct_free', contactName: 'Freya Free' });
      expect(await getUser(w, 'usr_op')).toMatchObject({ contactId: 'ct_free', contactName: 'Freya Free' });
      expect(await owner(w, 'ct_free')).toBe('usr_op');
    });

    it('GET /users: contactId and contactName are on every item; staff without a link and portal users have null for both', async () => {
      await open();
      await patch(w, ROOT, 'usr_op', { contactId: 'ct_free' });
      const items = body(await w.call(ROOT, 'GET', '/users')).items as any[];
      expect(items.length).toBeGreaterThanOrEqual(8);
      for (const it of items) { expect(it).toHaveProperty('contactId'); expect(it).toHaveProperty('contactName'); }
      const by = (id: string) => items.find((i) => i.id === id);
      expect([by('usr_op').contactId, by('usr_op').contactName]).toEqual(['ct_free', 'Freya Free']);
      expect([by('usr_minjae').contactId, by('usr_minjae').contactName]).toEqual(['ct_minjae', 'Minjae Lee']);
      for (const id of ['usr_op2', 'usr_viewer', 'usr_root', 'usr_yuna', 'usr_dohyun']) expect([id, by(id).contactId, by(id).contactName]).toEqual([id, null, null]);
    });

    it('/me follows the link on the very next request of the same session, and goes back to null after the unlink', async () => {
      await open();
      expect(body(await w.call(OP, 'GET', '/me')).contactId).toBeNull();
      expect((await patch(w, ROOT, 'usr_op', { contactId: 'ct_free' })).status).toBe(200);
      expect(body(await w.call(OP, 'GET', '/me')).contactId).toBe('ct_free'); // same `OP` session object, no new sign-in
      expect((await patch(w, ROOT, 'usr_op', { contactId: null })).status).toBe(200);
      expect(body(await w.call(OP, 'GET', '/me')).contactId).toBeNull();
      expect(await owner(w, 'ct_free')).toBeNull();
    });

    it('moving from Contact A to B: 200, A is free, B belongs to the User, one audit row user.contact.link {contactId:A} -> {contactId:B}', async () => {
      await open();
      const n = (await w.fx.audits()).length;
      const r = await patch(w, ROOT, 'usr_linked', { contactId: 'ct_b' });
      expect(r.status).toBe(200);
      expect(body(r)).toMatchObject({ contactId: 'ct_b', contactName: 'Bram B' });
      expect(await owner(w, 'ct_a')).toBeNull();
      expect(await owner(w, 'ct_b')).toBe('usr_linked');
      expect((await w.fx.audits()).length).toBe(n + 1);
      const rows = await linkAudits(w);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ action: 'user.contact.link', targetType: 'User', targetId: 'usr_linked', actorId: 'usr_root', before: { contactId: 'ct_a' }, after: { contactId: 'ct_b' } });
    });

    it('unlinking (contactId null): one audit row user.contact.unlink {contactId:A} -> {contactId:null}; before/after hold nothing but contactId (no e-mail, name, phone)', async () => {
      await open();
      const n = (await w.fx.audits()).length;
      const r = await patch(w, ROOT, 'usr_linked', { contactId: null });
      expect(r.status).toBe(200);
      expect(body(r)).toMatchObject({ contactId: null, contactName: null });
      expect(await owner(w, 'ct_a')).toBeNull();
      const rows = await linkAudits(w);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ action: 'user.contact.unlink', targetId: 'usr_linked', before: { contactId: 'ct_a' }, after: { contactId: null } });
      expect((await w.fx.audits()).length).toBe(n + 1);
      await patch(w, ROOT, 'usr_op', { contactId: 'ct_free' });
      for (const a of await linkAudits(w)) {
        expect(Object.keys(a.before as object)).toEqual(['contactId']);
        expect(Object.keys(a.after as object)).toEqual(['contactId']);
        const dump = JSON.stringify([a.before, a.after]);
        for (const leak of ['@example.test', 'Alma', 'Freya', '+8210', 'U_ct_']) expect(dump).not.toContain(leak);
      }
    });

    it('the same contactId again, or null on a User without a link: 200, nothing written (updatedAt, audit rows)', async () => {
      await open();
      const n = (await w.fx.audits()).length;
      const stampLinked = await w.fx.linkStamp!('usr_linked');
      const stampOp = await w.fx.linkStamp!('usr_op');
      const before = await getUser(w, 'usr_linked');
      const same = await patch(w, ROOT, 'usr_linked', { contactId: 'ct_a' });
      expect(same.status).toBe(200);
      expect(body(same)).toEqual(before);
      const none = await patch(w, ROOT, 'usr_op', { contactId: null });
      expect(none.status).toBe(200);
      expect(body(none)).toMatchObject({ contactId: null, contactName: null });
      expect((await w.fx.audits()).length).toBe(n);
      expect(await w.fx.linkStamp!('usr_linked')).toBe(stampLinked);
      expect(await w.fx.linkStamp!('usr_op')).toBe(stampOp);
    });
  });

  describe('who may', () => {
    it('nobody links their own User: an ADMIN sending their own id with a Responder Contact gets 403 FORBIDDEN; nothing is written; they stay an emergency revealer', async () => {
      await open();
      const n = (await w.fx.audits()).length;
      const r = await patch(w, ROOT, 'usr_root', { contactId: 'ct_resp' });
      expect([r.status, body(r).error.code]).toEqual([403, 'FORBIDDEN']);
      expect(await owner(w, 'ct_resp')).toBeNull();
      expect(await linkAudits(w)).toHaveLength(0);
      expect((await w.fx.audits()).length).toBe(n);
      const noReason = await w.call(ROOT, 'POST', '/contacts/ct_yuna/reveal', { body: { channel: 'PHONE' } });
      expect([noReason.status, body(noReason).error.code]).toEqual([422, 'EMERGENCY_REASON_REQUIRED']);
      const withReason = await w.call(ROOT, 'POST', '/contacts/ct_yuna/reveal', { body: { channel: 'PHONE', reason: 'SEV-1 and nobody answers' } });
      expect(withReason.status).toBe(200);
      expect(body(withReason).mode).toBe('EMERGENCY');
    });

    it('nobody unlinks their own User either: 403 FORBIDDEN and the link stays', async () => {
      await open();
      const r = await patch(w, MINJAE, 'usr_minjae', { contactId: null });
      expect([r.status, body(r).error.code]).toEqual([403, 'FORBIDDEN']);
      expect(await owner(w, 'ct_minjae')).toBe('usr_minjae');
      expect(await getUser(w, 'usr_minjae')).toMatchObject({ contactId: 'ct_minjae' });
      expect(await linkAudits(w)).toHaveLength(0);
    });

    it('OPERATOR and VIEWER staff: 403; an ADMIN with a customer range: 403 FORBIDDEN; a portal user: 404; the Contact is never taken', async () => {
      await open();
      for (const who of [OP2, VIEWER]) expect([who.userId, (await patch(w, who, 'usr_op', { contactId: 'ct_free' })).status]).toEqual([who.userId, 403]);
      const narrow = await patch(w, NARROW, 'usr_op', { contactId: 'ct_free' });
      expect([narrow.status, body(narrow).error.code]).toEqual([403, 'FORBIDDEN']);
      const portal = await patch(w, USERS.yuna, 'usr_op', { contactId: 'ct_free' });
      expect(portal.status).toBe(404);
      expect(await owner(w, 'ct_free')).toBeNull();
      expect(await linkAudits(w)).toHaveLength(0);
    });

    it('an unknown User id: 404', async () => {
      await open();
      expect((await patch(w, ROOT, 'usr_nope', { contactId: 'ct_free' })).status).toBe(404);
    });
  });

  describe('what may be linked', () => {
    it('a portal user (kind CUSTOMER) as the target: 400 VALIDATION_FAILED on contactId', async () => {
      await open();
      const r = await patch(w, ROOT, 'usr_yuna', { contactId: 'ct_free' });
      expect([r.status, body(r).error.code, fields(r)]).toEqual([400, 'VALIDATION_FAILED', ['contactId']]);
      expect(await owner(w, 'ct_free')).toBeNull();
    });

    it('an unknown Contact, a CUSTOMER Contact and an inactive INTERNAL Contact all answer the same 400 VALIDATION_FAILED on contactId (same message)', async () => {
      await open();
      const answers = [];
      for (const id of ['ct_nope', 'ct_seojun', 'ct_off']) {
        const r = await patch(w, ROOT, 'usr_op', { contactId: id });
        expect([id, r.status, body(r).error.code, fields(r)]).toEqual([id, 400, 'VALIDATION_FAILED', ['contactId']]);
        answers.push(sameError(r));
      }
      expect(answers[1]).toEqual(answers[0]);
      expect(answers[2]).toEqual(answers[0]);
      expect(await getUser(w, 'usr_op')).toMatchObject({ contactId: null });
    });

    it('a Contact that already belongs to another User: 409 ALREADY_EXISTS, the answer names nobody, the old link stays', async () => {
      await open();
      const r = await patch(w, ROOT, 'usr_op', { contactId: 'ct_haeun' });
      expect([r.status, body(r).error.code]).toEqual([409, 'ALREADY_EXISTS']);
      const text = JSON.stringify(r.body);
      for (const leak of ['usr_haeun', 'Haeun']) expect(text).not.toContain(leak);
      expect(await owner(w, 'ct_haeun')).toBe('usr_haeun');
      expect(await getUser(w, 'usr_op')).toMatchObject({ contactId: null });
      expect(await linkAudits(w)).toHaveLength(0);
    });

    it('contactId together with role or status: 400 VALIDATION_FAILED on contactId, nothing changes', async () => {
      await open();
      const n = (await w.fx.audits()).length;
      for (const extra of [{ role: 'VIEWER' }, { status: 'DISABLED' }, { role: 'OPERATOR', status: 'ACTIVE' }]) {
        const r = await patch(w, ROOT, 'usr_op', { contactId: 'ct_free', ...extra });
        expect([r.status, body(r).error.code, fields(r)]).toEqual([400, 'VALIDATION_FAILED', ['contactId']]);
      }
      expect(await owner(w, 'ct_free')).toBeNull();
      expect(await getUser(w, 'usr_op')).toMatchObject({ role: 'OPERATOR', status: 'ACTIVE', contactId: null });
      expect((await w.fx.audits()).length).toBe(n);
    });
  });

  describe('the link is a permission input', () => {
    it('an OPERATOR who gets a Responder Contact reveals a customer contact as NORMAL; after the unlink: 403 NOT_A_RESPONDER again', async () => {
      await open();
      const reveal = () => w.call(OP, 'POST', '/contacts/ct_yuna/reveal', { body: { channel: 'PHONE' } });
      const first = await reveal();
      expect([first.status, body(first).error.code]).toEqual([403, 'NOT_A_RESPONDER']);
      expect((await patch(w, ROOT, 'usr_op', { contactId: 'ct_resp' })).status).toBe(200);
      const linked = await reveal();
      expect(linked.status).toBe(200);
      expect(body(linked).mode).toBe('NORMAL');
      expect((await patch(w, ROOT, 'usr_op', { contactId: null })).status).toBe(200);
      const after = await reveal();
      expect([after.status, body(after).error.code]).toEqual([403, 'NOT_A_RESPONDER']);
    });
  });
}
