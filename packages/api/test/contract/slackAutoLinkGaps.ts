/**
 * Review gaps of #332 (strict versions of what slackAutoLinkContract.ts leaves loose): a throwing Slack is a 200 NOT_LINKED with a code
 * (never 500), the customer Contact keeps its tenant on the audit row, every automatic attempt ends in exactly one audit row (a DM that
 * went out is never lost to a timer), and a failed automatic attempt leaves the log line `contact.slack_autolink_failed { reason }`.
 * Same tests on the memory and the SQL store.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthContext } from '../../src/index.js';
import { trySlackAutoLink } from '../../src/index.js';
import { body } from '../helpers.js';
import { cworld, type CWorld, type MakeApiFixture } from './apiContract.js';
import { SU, sworld } from './staffContactContract.js';
import type { Contact } from '@alarmops/core';
import { BOT_TOKEN, FakeSlack, OK_EMAIL, SLACK_CLOCK0, SLACK_DOMAINS, SLACK_FOUND, SLACK_OK_CONTACT, slackSeed } from './slackAutoLinkContract.js';

const ADMIN: AuthContext = { userId: 'usr_root', name: 'usr_root', kind: 'INTERNAL', customerIds: '*', role: 'ADMIN' };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function slackAutoLinkGapsContract(make: MakeApiFixture): void {
  describe('Slack auto-link: review gaps (#332)', () => {
    let w: CWorld | undefined;
    let logs: unknown[][] = [];
    afterEach(async () => { await w?.fx.close(); w = undefined; });
    const open = async (slack: FakeSlack): Promise<CWorld> => {
      logs = [];
      w = await cworld(make, slackSeed, { now: () => SLACK_CLOCK0, slackLookup: slack.port, staffEmailDomains: SLACK_DOMAINS, log: (...a: unknown[]) => { logs.push(a); } } as never);
      w.fx.setClock(() => SLACK_CLOCK0);
      return w;
    };
    const depsOf = (timeoutMs: number) => ({ repo: w!.fx.repo, now: () => SLACK_CLOCK0, slackLookup: undefined as unknown, staffEmailDomains: SLACK_DOMAINS, slackLinkTimeoutMs: timeoutMs, log: (...a: unknown[]) => { logs.push(a); } });
    const auto = (slack: FakeSlack, timeoutMs: number, id = SLACK_OK_CONTACT) => trySlackAutoLink({ ...depsOf(timeoutMs), slackLookup: slack.port } as never, id);
    const slackAudits = async () => (await w!.fx.audits()).filter((a) => a.action.startsWith('contact.slack_link'));

    it('a lookup that throws: 200 NOT_LINKED slack_error (not 500); no DM; Contact unchanged; one failure audit', async () => {
      const slack = new FakeSlack();
      slack.lookupImpl = async () => { throw new Error(`boom ${BOT_TOKEN} ${OK_EMAIL}`); };
      await open(slack);
      const r = await w!.call(ADMIN, 'POST', `/staff/${SLACK_OK_CONTACT}/slack-lookup`, {});
      expect([r.status, body(r)]).toEqual([200, { result: 'NOT_LINKED', reason: 'slack_error' }]);
      expect(slack.dms).toHaveLength(0);
      expect(await w!.fx.contactRow!(SLACK_OK_CONTACT)).toMatchObject({ slackUserId: null });
      expect((await slackAudits()).map((a) => [a.action, (a.after as { stage?: string }).stage])).toEqual([['contact.slack_link_failed', 'lookup']]);
    });

    it('a DM that throws: 200 NOT_LINKED dm_failed (not 500); Contact unchanged; one failure audit (stage dm)', async () => {
      const slack = new FakeSlack();
      slack.dmImpl = async () => { throw new Error('boom'); };
      await open(slack);
      const r = await w!.call(ADMIN, 'POST', `/staff/${SLACK_OK_CONTACT}/slack-lookup`, {});
      expect([r.status, body(r)]).toEqual([200, { result: 'NOT_LINKED', reason: 'dm_failed' }]);
      expect(await w!.fx.contactRow!(SLACK_OK_CONTACT)).toMatchObject({ slackUserId: null });
      expect((await slackAudits()).map((a) => (a.after as { stage?: string }).stage)).toEqual(['dm']);
    });

    it('a customer Contact asked for by an ADMIN: no Slack call, Contact unchanged, and the audit row stays in that customer (not MSP-wide)', async () => {
      const slack = new FakeSlack();
      await open(slack);
      const r = await w!.call(ADMIN, 'POST', '/staff/ct_sl_cust/slack-lookup', {});
      expect([r.status, body(r)]).toEqual([200, { result: 'NOT_LINKED', reason: 'not_eligible' }]);
      expect(slack.calls).toBe(0);
      const a = await slackAudits();
      expect(a).toHaveLength(1);
      expect(a[0]).toMatchObject({ targetId: 'ct_sl_cust', customerId: 'cus_mirae' });
      // and a staff Contact's row is still MSP-wide
      await w!.call(ADMIN, 'POST', '/staff/ct_sl_noemail/slack-lookup', {});
      expect((await slackAudits()).find((x) => x.targetId === 'ct_sl_noemail')).toMatchObject({ customerId: null });
    });

    it('automatic attempt, lookup and DM both slow but inside the limit: linked, ONE contact.slack_linked row', async () => {
      const slack = new FakeSlack();
      slack.lookupImpl = async () => { await sleep(40); return { ok: true, user: { id: SLACK_FOUND } }; };
      slack.dmImpl = async () => { await sleep(40); return { ok: true }; };
      await open(slack);
      await auto(slack, 400);
      expect(await w!.fx.contactRow!(SLACK_OK_CONTACT)).toMatchObject({ slackUserId: SLACK_FOUND, slackVerifiedVia: 'EMAIL_LOOKUP' });
      expect((await slackAudits()).map((a) => a.action)).toEqual(['contact.slack_linked']);
    });

    it('automatic attempt, the DM answers ok just after a slow lookup used most of the limit: never a DM without a row (linked, or one failure row)', async () => {
      const slack = new FakeSlack();
      slack.lookupImpl = async () => { await sleep(60); return { ok: true, user: { id: SLACK_FOUND } }; };
      slack.dmImpl = async () => ({ ok: true });
      await open(slack);
      await auto(slack, 100);
      const c = (await w!.fx.contactRow!(SLACK_OK_CONTACT))!;
      const a = await slackAudits();
      expect(a).toHaveLength(1);
      if (slack.dms.length > 0 && c.slackUserId === SLACK_FOUND) expect(a[0]!.action).toBe('contact.slack_linked');
      else expect(a[0]!.action).toBe('contact.slack_link_failed');
      // a DM that was accepted must have been written
      if (slack.dms.length > 0) expect(c.slackUserId).toBe(SLACK_FOUND);
    });

    it('automatic attempt, lookup + DM longer than the limit: one failure row (timeout), Contact unchanged, the log has the code only', async () => {
      const slack = new FakeSlack();
      slack.lookupImpl = async () => { await sleep(40); return { ok: true, user: { id: SLACK_FOUND } }; };
      slack.dmImpl = async () => { await sleep(200); return { ok: true }; };
      await open(slack);
      await auto(slack, 80);
      expect(await w!.fx.contactRow!(SLACK_OK_CONTACT)).toMatchObject({ slackUserId: null, slackVerifiedAt: null });
      const a = await slackAudits();
      expect(a).toHaveLength(1);
      expect(a[0]).toMatchObject({ action: 'contact.slack_link_failed', after: { reason: 'timeout', stage: 'dm', trigger: 'sso_verify' } });
      expect(logs).toContainEqual(['warn', 'contact.slack_autolink_failed', { reason: 'timeout' }]);
    });

    it('automatic attempt, Slack never answers the lookup: one failure row (lookup, timeout) and the log line', async () => {
      const slack = new FakeSlack();
      slack.lookupImpl = () => new Promise(() => undefined);
      await open(slack);
      await auto(slack, 50);
      const a = await slackAudits();
      expect(a).toHaveLength(1);
      expect(a[0]).toMatchObject({ action: 'contact.slack_link_failed', after: { reason: 'timeout', stage: 'lookup' } });
      expect(logs).toContainEqual(['warn', 'contact.slack_autolink_failed', { reason: 'timeout' }]);
    });

    it('automatic attempt, users_not_found: the log line carries the reason code and nothing else', async () => {
      const slack = new FakeSlack();
      slack.lookupImpl = async () => ({ ok: false, reason: 'users_not_found' });
      await open(slack);
      await auto(slack, 200);
      expect(logs).toContainEqual(['warn', 'contact.slack_autolink_failed', { reason: 'users_not_found' }]);
      expect(JSON.stringify(logs)).not.toContain(OK_EMAIL);
    });

    describe('security review 2 (#332)', () => {
      let sw: CWorld | undefined;
      afterEach(async () => { await sw?.fx.close(); sw = undefined; });

      it('POST /users/{id}/staff-contact with a Slack that never answers and the default 8s limit: 201 within the request-path limit (3s) plus slack, one timeout audit row', async () => {
        const slack = new FakeSlack();
        slack.lookupImpl = () => new Promise(() => undefined);
        logs = [];
        sw = await sworld(make, { now: () => SLACK_CLOCK0, slackLookup: slack.port, staffEmailDomains: SLACK_DOMAINS, slackLinkTimeoutMs: 8000, log: (...a: unknown[]) => { logs.push(a); } } as never);
        sw.fx.setClock(() => SLACK_CLOCK0);
        const t0 = Date.now();
        const r = await sw.call(ADMIN, 'POST', `/users/${SU.gina.id}/staff-contact`, { body: {} });
        const took = Date.now() - t0;
        expect(r.status).toBe(201);
        expect(took).toBeLessThan(3500);
        const a = (await sw.fx.audits()).filter((x) => x.action.startsWith('contact.slack_link'));
        expect(a).toHaveLength(1);
        expect(a[0]).toMatchObject({ action: 'contact.slack_link_failed', after: { reason: 'timeout', stage: 'lookup', trigger: 'staff_add' } });
      }, 10_000);

      const VERIFIED = new Date('2026-11-09T00:00:00Z');
      const staff = (id: string, email: string): Contact => ({ id, name: `Name ${id}`, kind: 'INTERNAL', customerId: null, active: true, email, phone: null, slackUserId: null, emailVerifiedAt: VERIFIED });
      const openWith = async (slack: FakeSlack, contacts: Contact[], domains: string[]): Promise<CWorld> => {
        logs = [];
        w = await cworld(make, (s: any) => { slackSeed(s); for (const c of contacts) s.contacts.set(c.id, c); }, { now: () => SLACK_CLOCK0, slackLookup: slack.port, staffEmailDomains: domains, log: (...a: unknown[]) => { logs.push(a); } } as never);
        w.fx.setClock(() => SLACK_CLOCK0);
        return w;
      };
      const lookup = (id: string) => w!.call(ADMIN, 'POST', `/staff/${id}/slack-lookup`, {});

      it('an e-mail with two @ ("a@b@<allowed domain>"): not_eligible, zero Slack calls', async () => {
        const slack = new FakeSlack();
        await openWith(slack, [staff('ct_two_at', 'a@b@msp.example')], SLACK_DOMAINS);
        const r = await lookup('ct_two_at');
        expect([r.status, body(r)]).toEqual([200, { result: 'NOT_LINKED', reason: 'not_eligible' }]);
        expect(slack.calls).toBe(0);
      });

      it('a domain with the Kelvin sign (U+212A): not_eligible, zero Slack calls', async () => {
        const slack = new FakeSlack();
        await openWith(slack, [staff('ct_kelvin', 'ok@\u212Aorp.example')], ['korp.example']);
        const r = await lookup('ct_kelvin');
        expect([r.status, body(r)]).toEqual([200, { result: 'NOT_LINKED', reason: 'not_eligible' }]);
        expect(slack.calls).toBe(0);
      });

      it('an allowed-domain list entry " @Acme.COM " is normalised (trim, lower-case, leading @ removed): the e-mail matches', async () => {
        const slack = new FakeSlack();
        await openWith(slack, [staff('ct_acme', 'Person@acme.com')], [' @Acme.COM ']);
        const r = await lookup('ct_acme');
        expect([r.status, body(r)]).toEqual([200, { result: 'LINKED', reason: null }]);
        expect(slack.lookups).toEqual(['person@acme.com']);
      });

      it('Slack answers is_stranger: true: not_eligible at stage lookup, no DM, Contact unchanged', async () => {
        const slack = new FakeSlack();
        slack.lookupImpl = async () => ({ ok: true, user: { id: SLACK_FOUND, is_stranger: true } });
        await open(slack);
        const r = await w!.call(ADMIN, 'POST', `/staff/${SLACK_OK_CONTACT}/slack-lookup`, {});
        expect([r.status, body(r)]).toEqual([200, { result: 'NOT_LINKED', reason: 'not_eligible' }]);
        expect(slack.dms).toHaveLength(0);
        expect(await w!.fx.contactRow!(SLACK_OK_CONTACT)).toMatchObject({ slackUserId: null });
        expect((await slackAudits()).map((a) => (a.after as { stage?: string }).stage)).toEqual(['lookup']);
      });
    });
  });
}
