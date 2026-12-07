/**
 * Contract suite of "create a staff Contact from a login" (POST /users/{id}/staff-contact, hkjs96/alarmops#281).
 * The SAME tests against MemoryApiStore and the SQL store. Expected values come from the rules in API-CONTRACT, not from what the code returns:
 * - all-customer ADMIN only; nobody creates their own (403); a portal user is 400; DISABLED / already linked / same staff e-mail are 409 with no data of the other row;
 * - name and e-mail come from the User row only; the e-mail is verified (via sso) only for an ACTIVE User with a Google account;
 * - one audit row `user.contact.create_link`, no e-mail / name / Slack id in it; it shows in GET /user-contact-links.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Contact } from '@alarmops/core';
import type { MemoryApiStore, AuthContext } from '../../src/index.js';
import { USERS, body } from '../helpers.js';
import { cworld, type CWorld, type MakeApiFixture } from './apiContract.js';

const stf = (userId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'VIEWER', customerIds: '*' | string[] = '*'): AuthContext => ({ userId, name, kind: 'INTERNAL', customerIds, role });
export const SROOT = stf('usr_root', 'Root Admin', 'ADMIN');
const OTHER_ADMIN = stf('usr_admin2', 'Second Admin', 'ADMIN');
const OP = stf('usr_op', 'Oscar Operator', 'OPERATOR');
const VIEWER = stf('usr_viewer', 'Viewer', 'VIEWER');
const NARROW = stf('usr_narrow', 'Narrow Admin', 'ADMIN', ['cus_hanbit']);

/** The seeded users. `gina` is the happy path: ACTIVE with a Google account. */
export const SU = {
  gina: { id: 'usr_gina', name: 'Gina Google', email: 'gina.g@msp.example' },
  nogoogle: { id: 'usr_nog', name: 'Noah NoGoogle', email: 'noah@msp.example' },
  pending: { id: 'usr_pend', name: 'Pia Pending', email: 'pia@msp.example' },
  disabled: { id: 'usr_dis', name: 'Dan Disabled', email: 'dan@msp.example' },
  dup: { id: 'usr_dup', name: 'Dora Dup', email: 'dora@msp.example' },
  both: { id: 'usr_both', name: 'Bo Both', email: 'bo@msp.example' },
  linked: { id: 'usr_linked', name: 'Lena Linked', email: 'lena@msp.example' },
  slacky: { id: 'usr_slacky', name: 'Sam Slacky', email: 'sam@msp.example' },
} as const;
export const HOLDER_SLACK = 'U0HOLDER1';

const icontact = (id: string, name: string, extra: Partial<Contact> = {}): Contact => ({ id, name, kind: 'INTERNAL', customerId: null, active: true, email: `${id}@elsewhere.example`, phone: null, slackUserId: null, ...extra });

export async function sworld(make: MakeApiFixture): Promise<CWorld> {
  return cworld(make, (s: MemoryApiStore) => {
    const user = (id: string, name: string, email: string, role: 'ADMIN' | 'OPERATOR' | 'VIEWER', extra: { status?: 'ACTIVE' | 'PENDING' | 'DISABLED'; googleSub?: string | null; contactId?: string | null; customerId?: string | null } = {}) =>
      s.users.set(id, { id, name, email, role, contactId: extra.contactId ?? null, customerId: extra.customerId ?? null, status: extra.status ?? 'ACTIVE', googleSub: extra.googleSub ?? null });
    user('usr_root', 'Root Admin', 'root@msp.example', 'ADMIN', { googleSub: 'g-root' });
    user('usr_admin2', 'Second Admin', 'admin2@msp.example', 'ADMIN', { googleSub: 'g-admin2' });
    user('usr_op', 'Oscar Operator', 'oscar@msp.example', 'OPERATOR');
    user('usr_viewer', 'Viewer', 'viewer@msp.example', 'VIEWER');
    user('usr_narrow', 'Narrow Admin', 'narrow@msp.example', 'ADMIN');
    user(SU.gina.id, SU.gina.name, SU.gina.email, 'OPERATOR', { googleSub: 'g-gina' });
    user(SU.nogoogle.id, SU.nogoogle.name, SU.nogoogle.email, 'OPERATOR');
    user(SU.pending.id, SU.pending.name, SU.pending.email, 'OPERATOR', { status: 'PENDING', googleSub: 'g-pend' });
    user(SU.disabled.id, SU.disabled.name, SU.disabled.email, 'OPERATOR', { status: 'DISABLED', googleSub: 'g-dis' });
    user(SU.dup.id, SU.dup.name, SU.dup.email, 'OPERATOR', { googleSub: 'g-dup' });
    user(SU.both.id, SU.both.name, SU.both.email, 'OPERATOR', { googleSub: 'g-both' });
    user(SU.linked.id, SU.linked.name, SU.linked.email, 'OPERATOR', { googleSub: 'g-linked', contactId: 'ct_lena_off' });
    user(SU.slacky.id, SU.slacky.name, SU.slacky.email, 'OPERATOR', { googleSub: 'g-slacky' });
    // an INTERNAL staff Contact with the same e-mail as `dup`, written in other letters; an inactive one counts too
    s.contacts.set('ct_dora_old', icontact('ct_dora_old', 'Dora Old Record', { email: 'Dora@MSP.example', active: false }));
    // a CUSTOMER Contact with the same address as `both`: not a staff member, does not block
    s.contacts.set('ct_bo_cust', { id: 'ct_bo_cust', kind: 'CUSTOMER', customerId: 'cus_mirae', name: 'Bo At Mirae', active: true, email: 'bo@msp.example', phone: null, slackUserId: null });
    // linked to a Contact that is switched off: still "already linked"
    s.contacts.set('ct_lena_off', icontact('ct_lena_off', 'Lena Old Contact', { active: false }));
    s.contacts.set('ct_holder', icontact('ct_holder', 'Hugo Holder', { slackUserId: HOLDER_SLACK }));
  });
}

const staffContact = (w: CWorld, who: AuthContext | null, userId: string, b?: unknown, headers?: Record<string, string>) =>
  w.call(who, 'POST', `/users/${userId}/staff-contact`, { body: b, headers });
const err = (r: { body?: any }) => (r.body as any).error;
const fields = (r: { body?: any }) => (err(r).details.fields as Array<{ field: string }>).map((f) => f.field);
const created = async (w: CWorld) => (await w.fx.audits()).filter((a) => a.action === 'user.contact.create_link');
const staffList = async (w: CWorld) => (body(await w.call(SROOT, 'GET', '/contacts', { query: { kind: 'INTERNAL', limit: '200' } })).items as any[]);
const sameError = (r: { status: number; body?: any }) => ({ status: r.status, error: { ...err(r), requestId: '' } });

export function staffContactContract(make: MakeApiFixture): void {
  describe('POST /users/{id}/staff-contact (#281)', () => {
    let w: CWorld;
    const open = async (): Promise<CWorld> => (w = await sworld(make));
    afterEach(async () => { await w?.fx.close(); });
    const get = async (id: string) => body(await w.call(SROOT, 'GET', `/users/${id}`));

    describe('who may', () => {
      it('only an ADMIN with all customers: 201; VIEWER and OPERATOR 403; a narrower ADMIN 403 FORBIDDEN; a portal session 404; no session 401', async () => {
        await open();
        const before = (await staffList(w)).length;
        for (const who of [VIEWER, OP]) { const r = await staffContact(w, who, SU.gina.id, {}); expect([r.status, err(r).code]).toEqual([403, 'ROLE_REQUIRED']); }
        const n = await staffContact(w, NARROW, SU.gina.id, {});
        expect([n.status, err(n).code]).toEqual([403, 'FORBIDDEN']);
        expect((await staffContact(w, USERS.yuna, SU.gina.id, {})).status).toBe(404);
        expect((await staffContact(w, null, SU.gina.id, {})).status).toBe(401);
        expect(await created(w)).toHaveLength(0);
        expect((await staffList(w)).length).toBe(before);
        expect((await staffContact(w, SROOT, SU.gina.id, {})).status).toBe(201);
      });

      it('a caller who may not learns nothing about the target: an unknown id is the same refusal as a known one', async () => {
        await open();
        const a = await staffContact(w, OP, SU.gina.id, {});
        const b = await staffContact(w, OP, 'usr_nobody', {});
        expect(sameError(a)).toEqual(sameError(b));
      });
    });

    describe('the happy path', () => {
      it('201 { contactId, emailVerified:true } for an ACTIVE login with a Google account; the User now shows the Contact; the e-mail is verified via sso', async () => {
        await open();
        const r = await staffContact(w, SROOT, SU.gina.id, {});
        expect(r.status).toBe(201);
        const b = body(r);
        expect(Object.keys(b).sort()).toEqual(['contactId', 'emailVerified']);
        expect(b.emailVerified).toBe(true);
        expect(await get(SU.gina.id)).toMatchObject({ contactId: b.contactId, contactName: 'Gina Google' });
        const c = (await staffList(w)).find((x) => x.id === b.contactId);
        expect(c).toMatchObject({ kind: 'INTERNAL', name: 'Gina Google', active: true, hasSlack: false });
        expect(c.channels.EMAIL).toMatchObject({ status: 'VERIFIED', via: 'sso' });
        expect(c.channels.SLACK.status).toBe('NOT_SET');
        // the response and the Contact carry the User's data only: the e-mail is masked in every read
        expect(JSON.stringify(c)).not.toContain('gina.g@msp.example');
      });

      it('/me of the new Contact owner follows on the next request', async () => {
        await open();
        const r = await staffContact(w, SROOT, SU.gina.id, {});
        const gina = stf(SU.gina.id, 'Gina Google', 'OPERATOR');
        expect(body(await w.call(gina, 'GET', '/me')).contactId).toBe(body(r).contactId);
      });

      it('the body may be missing or {}', async () => {
        await open();
        expect((await staffContact(w, SROOT, SU.gina.id, undefined)).status).toBe(201);
        expect((await staffContact(w, SROOT, SU.nogoogle.id, {})).status).toBe(201);
      });

      it('a Slack id is stored but never verified; with a Google account the e-mail stays verified', async () => {
        await open();
        const r = await staffContact(w, SROOT, SU.slacky.id, { slackUserId: 'U01ABCDEF' });
        expect(r.status).toBe(201);
        const c = (await staffList(w)).find((x) => x.id === body(r).contactId);
        expect(c.hasSlack).toBe(true);
        expect(c.channels.SLACK.status).toBe('UNVERIFIED');
        expect(c.channels.EMAIL.status).toBe('VERIFIED');
      });

      it('a PENDING login (even with a Google account), a login without Google, and one after clearGoogleSub are created UNVERIFIED', async () => {
        await open();
        for (const u of [SU.pending, SU.nogoogle]) {
          const r = await staffContact(w, SROOT, u.id, {});
          expect([u.id, r.status, body(r).emailVerified]).toEqual([u.id, 201, false]);
          const c = (await staffList(w)).find((x) => x.id === body(r).contactId);
          expect([u.id, c.channels.EMAIL.status, c.channels.EMAIL.via ?? null]).toEqual([u.id, 'UNVERIFIED', null]);
        }
        // gina is Google-bound; after the reset she is not
        expect((await w.call(SROOT, 'PATCH', `/users/${SU.gina.id}`, { body: { clearGoogleSub: true } })).status).toBe(200);
        const r = await staffContact(w, SROOT, SU.gina.id, {});
        expect([r.status, body(r).emailVerified]).toEqual([201, false]);
        const c = (await staffList(w)).find((x) => x.id === body(r).contactId);
        expect(c.channels.EMAIL.status).toBe('UNVERIFIED');
      });
    });

    describe('checks and their order', () => {
      it('unknown User 404, before the body is looked at', async () => {
        await open();
        expect((await staffContact(w, SROOT, 'usr_nobody', { name: 'x' })).status).toBe(404);
      });

      it('body: any other key (name, email, phone, contactId, customerId) is 400 VALIDATION_FAILED naming the key; slackUserId must look like a Slack id; nothing is written', async () => {
        await open();
        for (const k of ['name', 'email', 'phone', 'contactId', 'customerId', 'kind', 'userId']) {
          const r = await staffContact(w, SROOT, SU.gina.id, { [k]: 'x' });
          expect([k, r.status, err(r).code, fields(r)]).toEqual([k, 400, 'VALIDATION_FAILED', [k]]);
        }
        for (const bad of ['not a slack id', 'u01abcdef', 'U1', 'U'.repeat(30), 42, true, {}]) {
          const r = await staffContact(w, SROOT, SU.gina.id, { slackUserId: bad });
          expect([String(bad), r.status, fields(r)]).toEqual([String(bad), 400, ['slackUserId']]);
        }
        expect((await staffContact(w, SROOT, SU.gina.id, [])).status).toBe(400);
        expect((await staffContact(w, SROOT, SU.gina.id, 'x')).status).toBe(400);
        expect(await created(w)).toHaveLength(0);
        expect((await get(SU.gina.id)).contactId).toBeNull();
      });

      it('a body error comes before the portal / self / state checks', async () => {
        await open();
        expect((await staffContact(w, SROOT, 'usr_yuna', { name: 'x' })).status).toBe(400);
        expect(fields(await staffContact(w, SROOT, 'usr_yuna', { name: 'x' }))).toEqual(['name']);
        expect(fields(await staffContact(w, SROOT, 'usr_root', { name: 'x' }))).toEqual(['name']);
        expect(fields(await staffContact(w, SROOT, SU.disabled.id, { name: 'x' }))).toEqual(['name']);
      });

      it('a portal user (kind CUSTOMER) is 400 field contactId, nothing written (also with a Slack id)', async () => {
        await open();
        const r = await staffContact(w, SROOT, 'usr_yuna', {});
        expect([r.status, err(r).code, fields(r)]).toEqual([400, 'VALIDATION_FAILED', ['contactId']]);
        expect((await staffContact(w, SROOT, 'usr_dohyun', { slackUserId: 'U01ABCDEF' })).status).toBe(400);
        expect(await created(w)).toHaveLength(0);
      });

      it('creating for yourself is 403 FORBIDDEN, as the self link of PATCH is; nothing is written; another ADMIN can do it', async () => {
        await open();
        const r = await staffContact(w, SROOT, 'usr_root', {});
        expect([r.status, err(r).code]).toEqual([403, 'FORBIDDEN']);
        expect(await created(w)).toHaveLength(0);
        expect((await get('usr_root')).contactId).toBeNull();
        const s = await w.call(SROOT, 'PATCH', '/users/usr_root', { body: { contactId: 'ct_dora_old' } });
        expect(s.status).toBe(403); // the existing rule is unchanged
        expect((await staffContact(w, OTHER_ADMIN, 'usr_root', {})).status).toBe(201);
      });

      it('self is checked before the Slack id: the answer does not depend on other rows', async () => {
        await open();
        expect((await staffContact(w, SROOT, 'usr_root', {})).status).toBe(403);
        expect((await staffContact(w, SROOT, 'usr_root', { slackUserId: HOLDER_SLACK })).status).toBe(403);
      });

      it('a DISABLED User is 409 USER_INACTIVE', async () => {
        await open();
        const r = await staffContact(w, SROOT, SU.disabled.id, {});
        expect([r.status, err(r).code]).toEqual([409, 'USER_INACTIVE']);
        expect(await created(w)).toHaveLength(0);
      });

      it('a User that already has a Contact (active or not) is 409 ALREADY_LINKED, with no id or name of that Contact', async () => {
        await open();
        const r = await staffContact(w, SROOT, SU.linked.id, {});
        expect([r.status, err(r).code]).toEqual([409, 'ALREADY_LINKED']);
        expect(JSON.stringify(r.body)).not.toMatch(/ct_lena_off|Lena Old Contact/);
        const first = await staffContact(w, SROOT, SU.gina.id, {});
        expect(first.status).toBe(201);
        const twice = await staffContact(w, SROOT, SU.gina.id, {});
        expect([twice.status, err(twice).code]).toEqual([409, 'ALREADY_LINKED']);
        expect(JSON.stringify(twice.body)).not.toContain(body(first).contactId);
        expect(await created(w)).toHaveLength(1);
      });

      it('an INTERNAL Contact with the same e-mail (other letters, even inactive) is 409 ALREADY_EXISTS with the fixed text and no id or name', async () => {
        await open();
        const r = await staffContact(w, SROOT, SU.dup.id, {});
        expect([r.status, err(r).code, err(r).message]).toEqual([409, 'ALREADY_EXISTS', 'A staff member with this e-mail already exists. Link that one instead.']);
        expect(JSON.stringify(r.body)).not.toMatch(/ct_dora_old|Dora Old Record/);
        expect(await created(w)).toHaveLength(0);
        expect((await get(SU.dup.id)).contactId).toBeNull();
      });

      it('a CUSTOMER Contact with the same e-mail does not block', async () => {
        await open();
        const r = await staffContact(w, SROOT, SU.both.id, {});
        expect(r.status).toBe(201);
        const c = (await staffList(w)).find((x) => x.id === body(r).contactId);
        expect(c.kind).toBe('INTERNAL');
      });

      it('a Slack id used by another Contact is 409 ALREADY_EXISTS field slackUserId, nothing written (the holder is not named)', async () => {
        await open();
        const r = await staffContact(w, SROOT, SU.slacky.id, { slackUserId: HOLDER_SLACK });
        expect([r.status, err(r).code]).toEqual([409, 'ALREADY_EXISTS']);
        expect(err(r).details.field).toBe('slackUserId');
        expect(JSON.stringify(r.body)).not.toMatch(/ct_holder|Hugo/);
        expect(await created(w)).toHaveLength(0);
        expect((await get(SU.slacky.id)).contactId).toBeNull();
      });
    });

    describe('races and replay', () => {
      it('two requests for one User at once: one 201, one 409 ALREADY_LINKED; one Contact, one audit row', async () => {
        await open();
        const before = (await staffList(w)).length;
        const rs = await Promise.all([staffContact(w, SROOT, SU.gina.id, {}), staffContact(w, OTHER_ADMIN, SU.gina.id, {})]);
        expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
        const loser = rs.find((r) => r.status === 409)!;
        expect(err(loser).code).toBe('ALREADY_LINKED');
        expect((await staffList(w)).length).toBe(before + 1);
        expect(await created(w)).toHaveLength(1);
      });

      it('Idempotency-Key: the same key again replays the first answer; no second Contact, no second audit row', async () => {
        await open();
        const before = (await staffList(w)).length;
        const h = { 'idempotency-key': 'key-staff-1' };
        const a = await staffContact(w, SROOT, SU.gina.id, {}, h);
        const b = await staffContact(w, SROOT, SU.gina.id, {}, h);
        expect([a.status, b.status]).toEqual([201, 201]);
        expect(body(b)).toEqual(body(a));
        expect((await staffList(w)).length).toBe(before + 1);
        expect(await created(w)).toHaveLength(1);
      });

      it('without a key a second call is the real conflict, not a replay', async () => {
        await open();
        expect((await staffContact(w, SROOT, SU.gina.id, {})).status).toBe(201);
        expect((await staffContact(w, SROOT, SU.gina.id, {})).status).toBe(409);
      });
    });

    describe('audit', () => {
      it('one row user.contact.create_link: targetType User, customerId null, before {contactId:null}, after exactly {contactId, emailVerified, emailVerifiedVia, slackProvided}', async () => {
        await open();
        const n = (await w.fx.audits()).length;
        const r = await staffContact(w, SROOT, SU.gina.id, { slackUserId: 'U01ABCDEF' });
        const rows = await created(w);
        expect((await w.fx.audits()).length).toBe(n + 1);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ action: 'user.contact.create_link', targetType: 'User', targetId: SU.gina.id, customerId: null, actorType: 'USER', actorId: 'usr_root', before: { contactId: null }, after: { contactId: body(r).contactId, emailVerified: true, emailVerifiedVia: 'sso', slackProvided: true } });
        expect(Object.keys(rows[0]!.after as object).sort()).toEqual(['contactId', 'emailVerified', 'emailVerifiedVia', 'slackProvided']);
      });

      it('an unverified creation records emailVerified false, emailVerifiedVia null, slackProvided false', async () => {
        await open();
        const r = await staffContact(w, SROOT, SU.nogoogle.id, {});
        expect((await created(w))[0]!.after).toEqual({ contactId: body(r).contactId, emailVerified: false, emailVerifiedVia: null, slackProvided: false });
      });

      it('no e-mail, name or Slack id in the audit row, and a refused request writes none', async () => {
        await open();
        await staffContact(w, SROOT, SU.gina.id, { slackUserId: 'U01ABCDEF' });
        await staffContact(w, SROOT, SU.dup.id, {});
        await staffContact(w, SROOT, SU.disabled.id, {});
        await staffContact(w, SROOT, SU.gina.id, {});
        const rows = await created(w);
        expect(rows).toHaveLength(1);
        const text = JSON.stringify(rows);
        for (const leak of ['gina.g@msp.example', '@msp.example', 'Gina', 'U01ABCDEF']) expect(text).not.toContain(leak);
      });

      it('GET /user-contact-links lists it as LINK with before null and after {id, name}; filters by user work', async () => {
        await open();
        const r = await staffContact(w, SROOT, SU.gina.id, {});
        const list = body(await w.call(SROOT, 'GET', '/user-contact-links', { query: { userId: SU.gina.id } }));
        expect(list.items).toHaveLength(1);
        expect(list.items[0]).toMatchObject({ action: 'LINK', actor: { kind: 'USER', id: 'usr_root' }, user: { id: SU.gina.id }, before: null, after: { id: body(r).contactId, name: 'Gina Google' } });
        const links = body(await w.call(SROOT, 'GET', '/user-contact-links', { query: { action: 'LINK' } }));
        expect(links.items.map((i: any) => i.user.id)).toContain(SU.gina.id);
        expect(JSON.stringify(list)).not.toContain('@msp.example');
      });
    });
  });
}
