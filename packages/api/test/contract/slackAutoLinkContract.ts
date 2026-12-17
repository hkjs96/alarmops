/**
 * Contract suite of the Slack auto-link of a staff Contact (hkjs96/alarmops#332): POST /staff/{id}/slack-lookup and the attempt after
 * POST /users/{id}/staff-contact. The SAME tests run against MemoryApiStore and the SQL store. Expected values come from the rules
 * of the issue, not from what the code returns.
 *
 * Proposed names (the implementation follows these; all of them are injected, nothing here talks to Slack):
 *   ApiDeps.slackLookup          port { lookupByEmail(email), sendDm(slackUserId) }
 *     lookupByEmail -> { ok: true, user: { id, deleted?, is_bot?, is_app_user?, is_restricted?, is_ultra_restricted?, profile? } } | { ok: false, reason }
 *       lookup reasons: users_not_found | missing_scope | timeout | rate_limited | not_configured | slack_error
 *     sendDm        -> { ok: true } | { ok: false, reason }   dm reasons: dm_failed | timeout | rate_limited | not_configured | missing_scope
 *   ApiDeps.staffEmailDomains    string[]  (company domains; empty -> not_configured)
 *   ApiDeps.slackLinkTimeoutMs   number    (the automatic attempt after creating a staff Contact ends within this)
 *   export trySlackAutoLink(deps, contactId): Promise<unknown>   (for the first Google login; never throws)
 * Answer: 200 { result: 'LINKED' | 'NOT_LINKED', reason: string | null }. Audit: contact.slack_linked / contact.slack_link_failed
 * (after: { stage: 'lookup' | 'dm' | 'write', reason }). Contact on success: slackUserId, slackVerifiedAt = now, slackVerifiedVia = 'EMAIL_LOOKUP'.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Contact } from '@alarmops/core';
import type { ApiDeps, AuthContext, MemoryApiStore } from '../../src/index.js';
import { USERS, body } from '../helpers.js';
import { cworld, type CWorld, type MakeApiFixture } from './apiContract.js';
import { SU, sworld } from './staffContactContract.js';

const stf = (userId: string, role: 'ADMIN' | 'OPERATOR' | 'VIEWER', customerIds: '*' | string[] = '*', subScopes?: AuthContext['subScopes']): AuthContext => ({ userId, name: userId, kind: 'INTERNAL', customerIds, role, ...(subScopes ? { subScopes } : {}) });
const ADMIN = stf('usr_root', 'ADMIN');
const OPERATOR = stf('usr_op', 'OPERATOR');
const VIEWER = stf('usr_viewer', 'VIEWER');
const NARROW_IDS = stf('usr_narrow', 'ADMIN', ['cus_hanbit']);
const NARROW_SUB = stf('usr_narrow2', 'ADMIN', '*', [{ customerId: 'cus_mirae', projectId: 'prj_core' }]);

// Built at runtime so no token-shaped literal sits in the repo (secret scanning).
export const BOT_TOKEN = ['xo', 'xb-9999999999-8888888888-', 'QwErTyUiOpAsDfGhJkLzXcVb'].join('');
export const OK_EMAIL = 'ok.person@msp.example';
const SECRET_NAME = 'Secretname Realperson';
const SECRET_PHONE = '+821055550000';
export const SLACK_FOUND = 'U0FOUND01';
export const SLACK_CLOCK0 = new Date('2026-11-10T03:00:00Z');
const VERIFIED_AT = new Date('2026-11-09T00:00:00Z');
export const SLACK_DOMAINS = ['msp.example'];

type Lookup = { ok: true; user: Record<string, unknown> } | { ok: false; reason: string };
type Dm = { ok: true } | { ok: false; reason: string };
const foundUser = (extra: Record<string, unknown> = {}): Lookup => ({ ok: true, user: { id: SLACK_FOUND, deleted: false, is_bot: false, is_app_user: false, is_restricted: false, is_ultra_restricted: false, profile: { email: OK_EMAIL, real_name: SECRET_NAME, phone: SECRET_PHONE }, ...extra } });

/** A scripted Slack. Counts every call; nothing leaves the process. */
export class FakeSlack {
  lookups: string[] = [];
  dms: string[] = [];
  lookupImpl: (email: string) => Promise<Lookup> = async () => foundUser();
  dmImpl: (id: string) => Promise<Dm> = async () => ({ ok: true });
  /** Runs after the DM was accepted and before the Contact is written: the place to make another request win the race. */
  duringDm: () => Promise<void> = async () => undefined;
  get calls(): number { return this.lookups.length + this.dms.length; }
  port = {
    lookupByEmail: async (email: string): Promise<Lookup> => { this.lookups.push(email); return this.lookupImpl(email); },
    sendDm: async (id: string): Promise<Dm> => { this.dms.push(id); const r = await this.dmImpl(id); await this.duringDm(); return r; },
  };
}

const icontact = (id: string, extra: Partial<Contact> = {}): Contact => ({ id, name: `Name ${id}`, kind: 'INTERNAL', customerId: null, active: true, email: OK_EMAIL, phone: null, slackUserId: null, emailVerifiedAt: VERIFIED_AT, ...extra });
export const SLACK_OK_CONTACT = 'ct_sl_ok';
const OK = SLACK_OK_CONTACT;
export function slackSeed(s: MemoryApiStore): void {
  const put = (c: Contact) => s.contacts.set(c.id, c);
  put(icontact(OK));
  put(icontact('ct_sl_holder', { email: 'holder@msp.example', emailVerifiedAt: null }));
  put(icontact('ct_sl_cust', { kind: 'CUSTOMER', customerId: 'cus_mirae' }));
  put(icontact('ct_sl_inactive', { active: false }));
  put(icontact('ct_sl_hasslack', { slackUserId: 'U0EXIST01' }));
  put(icontact('ct_sl_noemail', { email: null }));
  put(icontact('ct_sl_unverified', { emailVerifiedAt: null }));
  put(icontact('ct_sl_future', { emailVerifiedAt: new Date('2026-11-11T03:00:00Z') }));
  put(icontact('ct_sl_outdomain', { email: 'ok.person@other.example' }));
}
const INELIGIBLE = ['ct_sl_cust', 'ct_sl_inactive', 'ct_sl_hasslack', 'ct_sl_noemail', 'ct_sl_unverified', 'ct_sl_future', 'ct_sl_outdomain'];

const LOOKUP_REASONS = ['users_not_found', 'missing_scope', 'timeout', 'rate_limited', 'not_configured', 'slack_error'];
const DM_REASONS = ['dm_failed', 'timeout', 'rate_limited', 'not_configured', 'missing_scope'];
const BAD_FLAGS = ['deleted', 'is_bot', 'is_app_user', 'is_restricted', 'is_ultra_restricted'];

export function slackAutoLinkContract(make: MakeApiFixture): void {
  describe('Slack auto-link (#332)', () => {
    let w: CWorld | undefined;
    let clock = SLACK_CLOCK0;
    let logs: unknown[][] = [];
    afterEach(async () => { await w?.fx.close(); w = undefined; });

    const wire = (slack: FakeSlack | null, o: { domains?: string[]; timeoutMs?: number } = {}): Partial<ApiDeps> => ({
      now: () => clock,
      ...(slack ? { slackLookup: slack.port } : {}),
      staffEmailDomains: o.domains ?? SLACK_DOMAINS,
      ...(o.timeoutMs ? { slackLinkTimeoutMs: o.timeoutMs } : {}),
      log: (...a: unknown[]) => { logs.push(a); },
    } as Partial<ApiDeps>);
    const open = async (slack: FakeSlack | null, o: { domains?: string[]; timeoutMs?: number } = {}): Promise<CWorld> => {
      clock = SLACK_CLOCK0; logs = [];
      w = await cworld(make, slackSeed, wire(slack, o));
      w.fx.setClock(() => clock);
      return w;
    };
    const link = (who: AuthContext | null, id: string, headers?: Record<string, string>) => w!.call(who, 'POST', `/staff/${id}/slack-lookup`, { headers });
    const row = async (id: string) => w!.fx.contactRow!(id);
    const snap = async (id: string) => JSON.stringify(await row(id));
    const audits = async (action?: string) => (await w!.fx.audits()).filter((a) => !action || a.action === action);
    const err = (r: { body?: any }) => (r.body as any).error;
    const header = (r: { headers: Record<string, unknown> }, name: string) => Object.entries(r.headers).find(([k]) => k.toLowerCase() === name)?.[1] as string | undefined;
    const NOT_LINKED = (reason: string) => ({ result: 'NOT_LINKED', reason });

    describe('success', () => {
      it('a verified company e-mail: 200 LINKED; slackUserId, slackVerifiedAt = now, slackVerifiedVia EMAIL_LOOKUP; ONE contact.slack_linked audit; ONE DM', async () => {
        const slack = new FakeSlack();
        await open(slack);
        const r = await link(ADMIN, OK);
        expect(r.status).toBe(200);
        expect(body(r)).toEqual({ result: 'LINKED', reason: null });
        expect(slack.lookups).toEqual([OK_EMAIL]);
        expect(slack.dms).toEqual([SLACK_FOUND]);
        expect(await row(OK)).toMatchObject({ slackUserId: SLACK_FOUND, slackVerifiedAt: SLACK_CLOCK0.toISOString(), slackVerifiedVia: 'EMAIL_LOOKUP', email: OK_EMAIL, active: true });
        const a = await audits('contact.slack_linked');
        expect(a).toHaveLength(1);
        expect(a[0]).toMatchObject({ targetType: 'Contact', targetId: OK });
        expect(await audits('contact.slack_link_failed')).toHaveLength(0);
      });
    });

    describe('lookup step fails', () => {
      it.each(LOOKUP_REASONS)('%s: 200 NOT_LINKED with that reason; no DM; Contact unchanged; ONE contact.slack_link_failed (stage lookup)', async (reason) => {
        const slack = new FakeSlack();
        slack.lookupImpl = async () => ({ ok: false, reason });
        await open(slack);
        const before = await snap(OK);
        const r = await link(ADMIN, OK);
        expect([r.status, body(r)]).toEqual([200, NOT_LINKED(reason)]);
        expect(slack.dms).toHaveLength(0);
        expect(await snap(OK)).toBe(before);
        const a = await audits('contact.slack_link_failed');
        expect(a).toHaveLength(1);
        expect(a[0]!.after).toMatchObject({ stage: 'lookup', reason });
        expect(await audits('contact.slack_linked')).toHaveLength(0);
      });

      it.each(BAD_FLAGS)('a Slack user with %s: NOT_LINKED not_eligible (stage lookup); no DM; Contact unchanged', async (flag) => {
        const slack = new FakeSlack();
        slack.lookupImpl = async () => foundUser({ [flag]: true });
        await open(slack);
        const before = await snap(OK);
        const r = await link(ADMIN, OK);
        expect([r.status, body(r)]).toEqual([200, NOT_LINKED('not_eligible')]);
        expect(slack.dms).toHaveLength(0);
        expect(await snap(OK)).toBe(before);
        const a = await audits('contact.slack_link_failed');
        expect(a).toHaveLength(1);
        expect(a[0]!.after).toMatchObject({ stage: 'lookup', reason: 'not_eligible' });
      });

      it('the Slack id belongs to another Contact: NOT_LINKED already_linked; no DM; Contact unchanged; a failure audit', async () => {
        const slack = new FakeSlack();
        await open(slack);
        await w!.fx.patchContact('ct_sl_holder', { slackUserId: SLACK_FOUND });
        const before = await snap(OK);
        const r = await link(ADMIN, OK);
        expect([r.status, body(r)]).toEqual([200, NOT_LINKED('already_linked')]);
        expect(slack.dms).toHaveLength(0);
        expect(await snap(OK)).toBe(before);
        const a = await audits('contact.slack_link_failed');
        expect(a).toHaveLength(1);
        expect(a[0]!.after).toMatchObject({ reason: 'already_linked' });
      });

      it('a Slack call that throws never reaches the caller as a leak: no token, e-mail or profile in the answer, audit or log; Contact unchanged', async () => {
        const slack = new FakeSlack();
        slack.lookupImpl = async () => { throw new Error(`boom ${BOT_TOKEN} ${OK_EMAIL} ${SECRET_NAME}`); };
        await open(slack);
        const before = await snap(OK);
        const r = await link(ADMIN, OK);
        expect([200, 500, 502, 503], 'the route exists').toContain(r.status);
        expect(await snap(OK)).toBe(before);
        expect(slack.dms).toHaveLength(0);
        const all = JSON.stringify([r.body, await w!.fx.audits(), logs]);
        for (const s of [BOT_TOKEN, OK_EMAIL, SECRET_NAME]) expect(all).not.toContain(s);
      });
    });

    describe('DM step fails', () => {
      it.each(DM_REASONS)('%s: 200 NOT_LINKED with that reason; Contact does not change at all (slackUserId too); ONE failure audit (stage dm)', async (reason) => {
        const slack = new FakeSlack();
        slack.dmImpl = async () => ({ ok: false, reason });
        await open(slack);
        const before = await snap(OK);
        const r = await link(ADMIN, OK);
        expect([r.status, body(r)]).toEqual([200, NOT_LINKED(reason)]);
        expect(slack.lookups).toHaveLength(1);
        expect(slack.dms).toHaveLength(1);
        expect(await snap(OK)).toBe(before);
        expect((await row(OK))!.slackUserId).toBeNull();
        const a = await audits('contact.slack_link_failed');
        expect(a).toHaveLength(1);
        expect(a[0]!.after).toMatchObject({ stage: 'dm', reason });
        expect(await audits('contact.slack_linked')).toHaveLength(0);
      });

      it('after the cooldown the same Contact can be tried again and Slack is called again (a failed link is retryable)', async () => {
        const slack = new FakeSlack();
        slack.dmImpl = async () => ({ ok: false, reason: 'dm_failed' });
        await open(slack);
        expect(body(await link(ADMIN, OK))).toEqual(NOT_LINKED('dm_failed'));
        slack.dmImpl = async () => ({ ok: true });
        clock = new Date(SLACK_CLOCK0.getTime() + 61_000);
        w!.fx.setClock(() => clock);
        expect(body(await link(ADMIN, OK))).toEqual({ result: 'LINKED', reason: null });
        expect([slack.lookups.length, slack.dms.length]).toEqual([2, 2]);
        expect(await row(OK)).toMatchObject({ slackUserId: SLACK_FOUND, slackVerifiedVia: 'EMAIL_LOOKUP', slackVerifiedAt: clock.toISOString() });
      });
    });

    describe('the write after the DM', () => {
      it('another Contact took the Slack id meanwhile (unique violation 23505): NOT_LINKED already_linked (stage write); Contact unchanged; one failure audit', async () => {
        const slack = new FakeSlack();
        slack.duringDm = async () => { await w!.fx.patchContact('ct_sl_holder', { slackUserId: SLACK_FOUND }); };
        await open(slack);
        const before = await snap(OK);
        const r = await link(ADMIN, OK);
        expect([r.status, body(r)]).toEqual([200, NOT_LINKED('already_linked')]);
        expect(await snap(OK)).toBe(before);
        expect((await row('ct_sl_holder'))!.slackUserId).toBe(SLACK_FOUND);
        const a = await audits('contact.slack_link_failed');
        expect(a).toHaveLength(1);
        expect(a[0]!.after).toMatchObject({ stage: 'write', reason: 'already_linked' });
        expect(await audits('contact.slack_linked')).toHaveLength(0);
      });

      it.each([
        ['the e-mail changed', () => w!.fx.patchContact(OK, { email: 'changed@msp.example' }), { email: 'changed@msp.example', slackUserId: null }],
        ['a Slack id was filled', () => w!.fx.patchContact(OK, { slackUserId: 'U0OTHER99' }), { email: OK_EMAIL, slackUserId: 'U0OTHER99' }],
        ['the Contact was switched off', () => w!.fx.patchContact(OK, { active: false }), { email: OK_EMAIL, active: false, slackUserId: null }],
      ] as Array<[string, () => Promise<void>, Record<string, unknown>]>)('%s meanwhile: nothing is written; NOT_LINKED not_eligible (stage write)', async (_n, change, expected) => {
        const slack = new FakeSlack();
        await open(slack);
        slack.duringDm = change;
        const r = await link(ADMIN, OK);
        expect([r.status, body(r)]).toEqual([200, NOT_LINKED('not_eligible')]);
        expect(await row(OK)).toMatchObject({ ...expected, slackVerifiedAt: null, slackVerifiedVia: null });
        const a = await audits('contact.slack_link_failed');
        expect(a).toHaveLength(1);
        expect(a[0]!.after).toMatchObject({ stage: 'write', reason: 'not_eligible' });
        expect(await audits('contact.slack_linked')).toHaveLength(0);
      });
      // BUSY (40P01, 40001, 55P03, 57014) and a 23505 raised by the database itself: packages/store-sql/test/slack-link-busy.sql.test.ts
    });

    describe('Contacts that are not a target', () => {
      it.each(INELIGIBLE)('%s: NOT_LINKED not_eligible with ZERO Slack calls; Contact unchanged', async (id) => {
        const slack = new FakeSlack();
        await open(slack);
        const before = await snap(id);
        const r = await link(ADMIN, id);
        expect([r.status, body(r)]).toEqual([200, NOT_LINKED('not_eligible')]);
        expect(slack.calls).toBe(0);
        expect(await snap(id)).toBe(before);
      });

      it('an Invalid Date as emailVerifiedAt is not verified (memory only: a database cannot hold one)', async () => {
        const slack = new FakeSlack();
        await open(slack);
        if (w!.fx.kind !== 'memory') return;
        await w!.fx.patchContact(OK, { emailVerifiedAt: new Date('nope') });
        const r = await link(ADMIN, OK);
        expect([r.status, body(r)]).toEqual([200, NOT_LINKED('not_eligible')]);
        expect(slack.calls).toBe(0);
      });

      it('no company domain is configured: NOT_LINKED not_configured with ZERO Slack calls', async () => {
        const slack = new FakeSlack();
        await open(slack, { domains: [] });
        const before = await snap(OK);
        const r = await link(ADMIN, OK);
        expect([r.status, body(r)]).toEqual([200, NOT_LINKED('not_configured')]);
        expect(slack.calls).toBe(0);
        expect(await snap(OK)).toBe(before);
      });
    });

    describe('who may', () => {
      it('a portal session 404, VIEWER and OPERATOR 403 ROLE_REQUIRED, a narrowed ADMIN 403 FORBIDDEN, no session 401; ZERO Slack calls and nothing written; an unknown id is 404', async () => {
        const slack = new FakeSlack();
        await open(slack);
        const before = JSON.stringify([await row(OK), await w!.fx.audits()]);
        expect((await link(USERS.yuna, OK)).status).toBe(404);
        for (const who of [VIEWER, OPERATOR]) { const r = await link(who, OK); expect([r.status, err(r).code]).toEqual([403, 'ROLE_REQUIRED']); }
        for (const who of [NARROW_IDS, NARROW_SUB]) { const r = await link(who, OK); expect([r.status, err(r).code]).toEqual([403, 'FORBIDDEN']); }
        expect((await link(null, OK)).status).toBe(401);
        expect(slack.calls).toBe(0);
        expect(JSON.stringify([await row(OK), await w!.fx.audits()])).toBe(before);
        expect((await link(ADMIN, 'ct_nobody')).status).toBe(404);
        expect(slack.calls).toBe(0);
      });

      it('without ApiDeps.slackLookup: 503 NOT_CONFIGURED; no Slack call, Contact unchanged, no audit row', async () => {
        await open(null);
        const before = JSON.stringify([await row(OK), await w!.fx.audits()]);
        const r = await link(ADMIN, OK);
        expect([r.status, err(r).code]).toEqual([503, 'NOT_CONFIGURED']);
        expect(JSON.stringify([await row(OK), await w!.fx.audits()])).toBe(before);
      });
    });

    describe('cooldown and Idempotency-Key', () => {
      it('the same Contact again within 60 s: 429 RATE_LIMITED with Retry-After and ZERO new Slack calls', async () => {
        const slack = new FakeSlack();
        slack.lookupImpl = async () => ({ ok: false, reason: 'users_not_found' });
        await open(slack);
        expect(body(await link(ADMIN, OK))).toEqual(NOT_LINKED('users_not_found'));
        const calls = slack.calls;
        clock = new Date(SLACK_CLOCK0.getTime() + 30_000);
        w!.fx.setClock(() => clock);
        const r = await link(ADMIN, OK);
        expect([r.status, err(r).code]).toEqual([429, 'RATE_LIMITED']);
        expect(Number(header(r, 'retry-after'))).toBeGreaterThanOrEqual(1);
        expect(slack.calls).toBe(calls);
      });

      it('the same Idempotency-Key again is judged again, not replayed: inside the cooldown 429, after it Slack is called again', async () => {
        const slack = new FakeSlack();
        slack.lookupImpl = async () => ({ ok: false, reason: 'users_not_found' });
        await open(slack);
        const h = { 'idempotency-key': 'key-slack-1' };
        const first = await link(ADMIN, OK, h);
        expect(body(first)).toEqual(NOT_LINKED('users_not_found'));
        clock = new Date(SLACK_CLOCK0.getTime() + 10_000);
        w!.fx.setClock(() => clock);
        const again = await link(ADMIN, OK, h);
        expect([again.status, err(again).code]).toEqual([429, 'RATE_LIMITED']);
        expect(slack.lookups).toHaveLength(1);
        clock = new Date(SLACK_CLOCK0.getTime() + 61_000);
        w!.fx.setClock(() => clock);
        slack.lookupImpl = async () => foundUser();
        const later = await link(ADMIN, OK, h);
        expect([later.status, body(later)]).toEqual([200, { result: 'LINKED', reason: null }]);
        expect(slack.lookups).toHaveLength(2);
      });
    });

    describe('what leaves the server', () => {
      const SECRETS = [OK_EMAIL, BOT_TOKEN, SECRET_NAME, SECRET_PHONE];
      const scenarios: Array<[string, (s: FakeSlack) => void]> = [
        ['success', () => undefined],
        ['lookup throws text', (s) => { s.lookupImpl = async () => { throw new Error(`x ${BOT_TOKEN} ${OK_EMAIL} ${SECRET_NAME}`); }; }],
        ['DM throws text', (s) => { s.dmImpl = async () => { throw new Error(`d ${BOT_TOKEN} ${OK_EMAIL}`); }; }],
        ['DM fails', (s) => { s.dmImpl = async () => ({ ok: false, reason: 'dm_failed' }); }],
        ['Slack id already used', (s) => { s.duringDm = async () => { await w!.fx.patchContact('ct_sl_holder', { slackUserId: SLACK_FOUND }); }; }],
      ];
      it.each(scenarios)('%s: the answer, the audit rows (before and after, whole) and the log calls carry no e-mail, bot token or Slack profile field; the answer has no slackUserId', async (_n, script) => {
        const slack = new FakeSlack();
        script(slack);
        await open(slack);
        const r = await link(ADMIN, OK);
        expect([200, 500, 502, 503], 'the route exists').toContain(r.status);
        const text = JSON.stringify([r.body, await w!.fx.audits(), logs]);
        for (const x of SECRETS) expect(text, x).not.toContain(x);
        expect(JSON.stringify(r.body)).not.toMatch(/slackUserId|U0FOUND01/);
      });
    });

    describe('the attempt after POST /users/{id}/staff-contact', () => {
      let sw: CWorld | undefined;
      afterEach(async () => { await sw?.fx.close(); sw = undefined; });
      const openS = async (slack: FakeSlack, timeoutMs?: number): Promise<CWorld> => {
        clock = SLACK_CLOCK0; logs = [];
        sw = await sworld(make, wire(slack, { timeoutMs }));
        sw.fx.setClock(() => clock);
        return sw;
      };
      const create = (userId: string) => sw!.call(ADMIN, 'POST', `/users/${userId}/staff-contact`, { body: {} });
      const created = async () => (await sw!.fx.audits()).filter((a) => a.action === 'user.contact.create_link');
      const linkedAudits = async () => (await sw!.fx.audits()).filter((a) => a.action === 'contact.slack_linked');

      it('a verified e-mail: 201 { contactId, emailVerified:true } and, after the commit, the Contact is linked (one DM, one contact.slack_linked)', async () => {
        const slack = new FakeSlack();
        slack.lookupImpl = async () => foundUser({ profile: { email: SU.gina.email } });
        await openS(slack);
        const r = await create(SU.gina.id);
        expect(r.status).toBe(201);
        expect(Object.keys(body(r)).sort()).toEqual(['contactId', 'emailVerified']);
        expect(slack.lookups).toEqual([SU.gina.email]);
        expect(slack.dms).toEqual([SLACK_FOUND]);
        expect(await sw!.fx.contactRow!(body(r).contactId)).toMatchObject({ slackUserId: SLACK_FOUND, slackVerifiedVia: 'EMAIL_LOOKUP', slackVerifiedAt: SLACK_CLOCK0.toISOString() });
        expect(await linkedAudits()).toHaveLength(1);
        expect(await created()).toHaveLength(1);
      });

      it('an unverified e-mail (no Google account): 201 emailVerified:false and ZERO Slack calls', async () => {
        const slack = new FakeSlack();
        await openS(slack);
        const r = await create(SU.nogoogle.id);
        expect([r.status, body(r).emailVerified]).toEqual([201, false]);
        expect(slack.calls).toBe(0);
      });

      const failures: Array<[string, (s: FakeSlack) => void]> = [
        ['Slack throws', (s) => { s.lookupImpl = async () => { throw new Error(`boom ${BOT_TOKEN} ${SU.gina.email}`); }; }],
        ['the DM throws', (s) => { s.dmImpl = async () => { throw new Error('boom'); }; }],
        ['Slack never answers', (s) => { s.lookupImpl = () => new Promise<Lookup>(() => undefined); }],
        ...LOOKUP_REASONS.map((reason): [string, (s: FakeSlack) => void] => [`lookup says ${reason}`, (s) => { s.lookupImpl = async () => ({ ok: false, reason }); }]),
        ...DM_REASONS.map((reason): [string, (s: FakeSlack) => void] => [`the DM says ${reason}`, (s) => { s.dmImpl = async () => ({ ok: false, reason }); }]),
      ];
      it.each(failures)('%s: still 201 { contactId, emailVerified }; User, Contact and user.contact.create_link stay; the attempt ends within the injected timeout', async (_n, script) => {
        const slack = new FakeSlack();
        script(slack);
        await openS(slack, 50);
        const t0 = Date.now();
        const r = await create(SU.gina.id);
        expect(Date.now() - t0).toBeLessThan(3000);
        expect(r.status).toBe(201);
        expect(Object.keys(body(r)).sort()).toEqual(['contactId', 'emailVerified']);
        expect(body(r).emailVerified).toBe(true);
        const u = body(await sw!.call(ADMIN, 'GET', `/users/${SU.gina.id}`));
        expect(u.contactId).toBe(body(r).contactId);
        const c = await sw!.fx.contactRow!(body(r).contactId);
        expect(c).toMatchObject({ kind: 'INTERNAL', active: true, slackUserId: null, slackVerifiedAt: null });
        expect(await created()).toHaveLength(1);
        expect(await linkedAudits()).toHaveLength(0);
        expect(JSON.stringify([r.body, await sw!.fx.audits(), logs])).not.toContain(BOT_TOKEN);
      });
    });

    describe('trySlackAutoLink (first Google login)', () => {
      const tryFn = async (): Promise<(deps: unknown, contactId: string) => Promise<unknown>> => {
        const mod = (await import('../../src/index.js')) as unknown as Record<string, unknown>;
        expect(typeof mod.trySlackAutoLink, 'trySlackAutoLink is exported from the api package').toBe('function');
        return mod.trySlackAutoLink as (deps: unknown, contactId: string) => Promise<unknown>;
      };
      const depsOf = (repo: unknown, slack: FakeSlack | null) => ({ repo, now: () => clock, slackLookup: slack?.port, staffEmailDomains: SLACK_DOMAINS, slackLinkTimeoutMs: 50, timeoutMs: 50, log: (...a: unknown[]) => { logs.push(a); } });

      it('a Slack that throws, hangs or fails: it resolves and does not throw', async () => {
        const run = await tryFn();
        for (const script of [
          (s: FakeSlack) => { s.lookupImpl = async () => { throw new Error(`boom ${BOT_TOKEN}`); }; },
          (s: FakeSlack) => { s.lookupImpl = () => new Promise<Lookup>(() => undefined); },
          (s: FakeSlack) => { s.dmImpl = async () => { throw new Error('boom'); }; },
          (s: FakeSlack) => { s.dmImpl = async () => ({ ok: false, reason: 'dm_failed' }); },
        ]) {
          const slack = new FakeSlack();
          script(slack);
          await open(slack);
          await expect(run(depsOf(w!.fx.repo, slack), OK)).resolves.not.toThrow();
          await w!.fx.close();
          w = undefined;
        }
      });

      it('a store that throws on every call: it resolves and does not throw', async () => {
        const run = await tryFn();
        const slack = new FakeSlack();
        await open(slack);
        const broken = new Proxy({}, { get: () => async () => { throw new Error(`db down ${OK_EMAIL}`); } });
        await expect(run(depsOf(broken, slack), OK)).resolves.not.toThrow();
        await expect(run(depsOf(w!.fx.repo, null), OK)).resolves.not.toThrow();
        await expect(run(depsOf(w!.fx.repo, slack), 'ct_nobody')).resolves.not.toThrow();
      });

      it('a Contact that is not a target: ZERO Slack calls, no audit row, Contact unchanged', async () => {
        const run = await tryFn();
        const slack = new FakeSlack();
        await open(slack);
        for (const id of INELIGIBLE) {
          const before = await snap(id);
          await run(depsOf(w!.fx.repo, slack), id);
          expect(await snap(id), id).toBe(before);
        }
        expect(slack.calls).toBe(0);
        expect((await w!.fx.audits()).filter((a) => a.action.startsWith('contact.slack_'))).toHaveLength(0);
      });
    });
  });
}
