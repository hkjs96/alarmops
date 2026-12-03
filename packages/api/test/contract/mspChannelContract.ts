/**
 * Contract suite of the MSP-wide Slack channel (#39, D-46, D-66): GET/POST /notification-channels, PATCH /notification-channels/{id},
 * POST /notification-channels/{id}/test. The SAME tests against MemoryApiStore and the SQL store. Expected values come from
 * API-CONTRACT "구현 메모 #39 MSP 공용 채널", not from what the code returns:
 * - order of checks: session 401 -> portal 404 -> role 403 ROLE_REQUIRED -> range 403 FORBIDDEN -> input 400;
 * - Slack channel id `C…`/`G…` only; one audit row per change (customerId null, targetType NotificationChannel);
 * - a test send sets verifiedAt only when the adapter says ok; at most one attempt per channel per minute (success or failure);
 * - a failure shows the reason code only; customer rows are never listed, changed or tested here;
 * - a channel is enabled only after a successful test (create is always disabled; PATCH enabled:true needs verifiedAt; a changed id is disabled and unverified again);
 * - at most 10 MSP rows; the test send gives up after a timeout (TIMEOUT) and a changed id during the send is never marked verified (CHANGED).
 * NOTE: the FOR UPDATE concurrency of the claim is only really exercised on a real Postgres (TEST_DATABASE_URL, the db CI job); memory and PGlite run calls one after the other.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { NotificationSender, OutboundMessage, SendResult } from '@alarmops/core';
import type { AuthContext, MemoryApiStore } from '../../src/index.js';
import { USERS, body } from '../helpers.js';
import { at } from '../../../core/test/world.js';
import { cworld, type CWorld, type MakeApiFixture } from './apiContract.js';

const stf = (userId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'VIEWER', customerIds: '*' | string[] = '*'): AuthContext => ({ userId, name, kind: 'INTERNAL', customerIds, role });
const ROOT = stf('usr_root', 'Root Admin', 'ADMIN');
const NARROW = stf('usr_narrow', 'Narrow Admin', 'ADMIN', ['cus_hanbit']);
const VIEWER = stf('usr_viewer', 'Viewer', 'VIEWER');
const PATH = '/notification-channels';
const CH = 'C0MSPOPS001';
const CH2 = 'G0MSPOPS002';

/** Records every message; answers with the scripted result (default ok). */
class ScriptedSender implements NotificationSender {
  sent: OutboundMessage[] = [];
  next: SendResult = { ok: true, providerMessageId: '1700000000.000100' };
  /** Runs while the message is "in flight" (after the attempt was claimed). */
  during: (() => Promise<void>) | null = null;
  hang = false;
  throwError = false;
  async send(msg: OutboundMessage): Promise<SendResult> {
    this.sent.push(msg);
    if (this.hang) return new Promise<SendResult>(() => undefined);
    if (this.throwError) throw new Error('xoxb-123-SECRET boom');
    if (this.during) await this.during();
    return this.next;
  }
}

export function mspChannelContract(make: MakeApiFixture): void {
  let w: CWorld;
  let sender: ScriptedSender;
  const open = async (withSender = true, extraDeps: Record<string, unknown> = {}): Promise<CWorld> => {
    sender = new ScriptedSender();
    return (w = await cworld(make, (s: MemoryApiStore) => {
      s.users.set('usr_root', { id: 'usr_root', name: 'Root Admin', contactId: null, email: 'usr_root@example.test', role: 'ADMIN', customerId: null });
      s.users.set('usr_narrow', { id: 'usr_narrow', name: 'Narrow Admin', contactId: null, email: 'usr_narrow@example.test', role: 'ADMIN', customerId: null });
      s.slackChannels.set('customer:cus_mirae', ['C0CUSTOMER1']); // a customer row (id nc_cus_mirae_0 in SQL)
    }, withSender ? { slackSender: sender, ...extraDeps } : {}));
  };
  afterEach(async () => { await w?.fx.close(); });
  const call = async (...a: Parameters<CWorld['call']>): Promise<any> => w.call(...a);
  const create = (who: AuthContext | null, b: unknown) => call(who, 'POST', PATH, { body: b });
  const list = async () => body(await call(ROOT, 'GET', PATH, { query: { scope: 'MSP' } })).items as any[];
  const make1 = async (slackChannelId = CH, extra: Record<string, unknown> = {}) => {
    const r = await create(ROOT, { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId, ...extra });
    expect(r.status).toBe(201);
    return body(r) as any;
  };
  const TEST_TEXT = '[AlarmOps] Test message: this MSP channel is wired up. Nothing to do.';
  /** Create, test (at the minute `min`) and enable: a channel the tick may use. */
  const makeLive = async (slackChannelId = CH, min = 1) => {
    const ch = await make1(slackChannelId);
    w.sim.now = at(min);
    expect(body(await test(ROOT, ch.id)).ok).toBe(true);
    const r = await call(ROOT, 'PATCH', `${PATH}/${ch.id}`, { body: { enabled: true } });
    expect([r.status, body(r).enabled]).toEqual([200, true]);
    return ch;
  };
  const test = (who: AuthContext | null, id: string) => call(who, 'POST', `${PATH}/${id}/test`);
  const audits = async (action?: string) => (await w.fx.audits()).filter((a) => a.targetType === 'NotificationChannel' && (!action || a.action === action));
  const fields = (r: { body?: any }) => (r.body.error.details.fields as Array<{ field: string }>).map((f) => f.field);

  describe('access', () => {
    it('no session 401; portal user 404 on every route; OPERATOR/VIEWER 403 ROLE_REQUIRED(ADMIN); narrow ADMIN 403 FORBIDDEN; nothing is written', async () => {
      await open();
      const ch = await make1();
      const before = (await w.fx.audits()).length;
      const calls: Array<[AuthContext | null, () => Promise<any>]> = [];
      for (const who of [null, USERS.yuna, USERS.haeun, VIEWER, NARROW] as Array<AuthContext | null>) {
        calls.push([who, () => call(who, 'GET', PATH, { query: { scope: 'MSP' } })]);
        calls.push([who, () => create(who, { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: CH2 })]);
        calls.push([who, () => call(who, 'PATCH', `${PATH}/${ch.id}`, { body: { enabled: false } })]);
        calls.push([who, () => test(who, ch.id)]);
      }
      for (const [who, run] of calls) {
        const r = await run();
        if (who === null) expect(r.status).toBe(401);
        else if (who.kind === 'CUSTOMER') { expect(r.status).toBe(404); expect(r.body.error.code).toBe('NOT_FOUND'); }
        else if (who === NARROW) { expect([r.status, r.body.error.code]).toEqual([403, 'FORBIDDEN']); }
        else { expect([r.status, r.body.error.code, r.body.error.details.role]).toEqual([403, 'ROLE_REQUIRED', 'ADMIN']); }
      }
      expect((await w.fx.audits()).length).toBe(before);
      expect(sender.sent).toEqual([]);
      expect((await list()).map((c) => [c.slackChannelId, c.enabled, c.verifiedAt])).toEqual([[CH, false, null]]);
    });

    it('the order is: role before range (a narrow OPERATOR gets ROLE_REQUIRED), range before input', async () => {
      await open();
      const op = stf('usr_op', 'Op', 'OPERATOR', ['cus_hanbit']);
      expect((await create(op, { nonsense: 1 })).body.error.code).toBe('ROLE_REQUIRED');
      expect((await create(NARROW, { nonsense: 1 })).body.error.code).toBe('FORBIDDEN');
      expect((await create(ROOT, { nonsense: 1 })).status).toBe(400);
    });
  });

  describe('validation', () => {
    it('create: only Slack channel ids C…/G… are accepted; unknown keys, scope, kind and enabled are checked; nothing is written', async () => {
      await open();
      const ok = { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: CH };
      const bad: Array<[string, unknown, string]> = [
        ['lower-case', { ...ok, slackChannelId: 'c0mspops001' }, 'slackChannelId'],
        ['user id prefix', { ...ok, slackChannelId: 'U0MSPOPS001' }, 'slackChannelId'],
        ['too short', { ...ok, slackChannelId: 'C123' }, 'slackChannelId'],
        ['too long', { ...ok, slackChannelId: 'C' + '1'.repeat(20) }, 'slackChannelId'],
        ['trailing space', { ...ok, slackChannelId: `${CH} ` }, 'slackChannelId'],
        ['hash name', { ...ok, slackChannelId: '#alerts' }, 'slackChannelId'],
        ['number', { ...ok, slackChannelId: 123 }, 'slackChannelId'],
        ['missing id', { scope: 'MSP', kind: 'SLACK_BOT' }, 'slackChannelId'],
        ['webhook kind', { ...ok, kind: 'SLACK_WEBHOOK' }, 'kind'],
        ['email kind', { ...ok, kind: 'EMAIL' }, 'kind'],
        ['customer scope', { ...ok, scope: 'CUSTOMER' }, 'scope'],
        ['no scope', { kind: 'SLACK_BOT', slackChannelId: CH }, 'scope'],
        ['enabled string', { ...ok, enabled: 'yes' }, 'enabled'],
        ['enabled true at creation (not tested yet)', { ...ok, enabled: true }, 'enabled'],
        ['C + 7 chars', { ...ok, slackChannelId: 'C' + '1'.repeat(7) }, 'slackChannelId'],
        ['C + 15 chars', { ...ok, slackChannelId: 'C' + '1'.repeat(15) }, 'slackChannelId'],
        ['unknown key', { ...ok, customerId: 'cus_mirae' }, 'customerId'],
        ['array body', [ok], 'body'],
      ];
      for (const [label, b, field] of bad) {
        const r = await create(ROOT, b);
        expect([label, r.status, r.body.error.code]).toEqual([label, 400, 'VALIDATION_FAILED']);
        expect(fields(r)).toContain(field);
      }
      expect(await list()).toEqual([]);
      expect(await audits()).toEqual([]);
    });

    it('id length boundaries: C + 8 and C + 14 characters are accepted, G… too', async () => {
      await open();
      for (const id of ['C' + '1'.repeat(8), 'G' + 'A'.repeat(14)]) expect((await create(ROOT, { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: id })).status).toBe(201);
    });

    it('GET needs scope=MSP; PATCH needs at least one known key and valid values', async () => {
      await open();
      const ch = await make1();
      expect((await call(ROOT, 'GET', PATH)).status).toBe(400);
      expect((await call(ROOT, 'GET', PATH, { query: { scope: 'CUSTOMER' } })).status).toBe(400);
      for (const b of [{}, { enabled: 'no' }, { slackChannelId: 'nope' }, { verifiedAt: '2026-01-01T00:00:00Z' }, { kind: 'EMAIL' }, 'x']) {
        expect([JSON.stringify(b), (await call(ROOT, 'PATCH', `${PATH}/${ch.id}`, { body: b })).status]).toEqual([JSON.stringify(b), 400]);
      }
      expect(await audits('notification_channel.update')).toEqual([]);
    });
  });

  describe('create / update / disable', () => {
    it('create answers 201 with Location and the view (verifiedAt null, ALWAYS disabled until tested) and writes one audit row', async () => {
      await open();
      w.sim.now = at(5);
      const r = await create(ROOT, { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: CH });
      expect(r.status).toBe(201);
      const v = body(r);
      expect(v).toEqual({ id: v.id, scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: CH, enabled: false, verifiedAt: null });
      expect(r.headers.location).toBe(`/api/v1/notification-channels/${v.id}`);
      const a = await audits();
      expect(a).toHaveLength(1);
      expect([a[0]!.action, a[0]!.actorType, a[0]!.actorId, a[0]!.customerId, a[0]!.targetType, a[0]!.targetId, a[0]!.at.getTime()])
        .toEqual(['notification_channel.create', 'USER', 'usr_root', null, 'NotificationChannel', v.id, at(5).getTime()]);
      expect(JSON.stringify(a[0]!.after)).toContain(CH);
      expect(await list()).toEqual([v]);
    });

    it('the same Slack channel twice is 409 ALREADY_EXISTS and writes nothing more; an explicit enabled:false at creation is accepted', async () => {
      await open();
      await make1();
      const r = await create(ROOT, { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: CH });
      expect([r.status, r.body.error.code]).toEqual([409, 'ALREADY_EXISTS']);
      expect(await audits()).toHaveLength(1);
      const off = await make1(CH2, { enabled: false });
      expect(off.enabled).toBe(false);
      expect((await list()).map((c) => c.slackChannelId).sort()).toEqual([CH, CH2].sort());
    });

    it('PATCH enabled:true needs verifiedAt (409 NOT_VERIFIED, nothing written); after a test it enables; enabled:false disables; the same value again writes no audit row; no DELETE', async () => {
      await open();
      const ch = await make1();
      const no = await call(ROOT, 'PATCH', `${PATH}/${ch.id}`, { body: { enabled: true } });
      expect([no.status, no.body.error.code]).toEqual([409, 'NOT_VERIFIED']);
      expect((await list())[0].enabled).toBe(false);
      expect(await audits('notification_channel.update')).toEqual([]);
      w.sim.now = at(3);
      expect(body(await test(ROOT, ch.id)).ok).toBe(true);
      const on = await call(ROOT, 'PATCH', `${PATH}/${ch.id}`, { body: { enabled: true } });
      expect([on.status, body(on).enabled]).toEqual([200, true]);
      const off = await call(ROOT, 'PATCH', `${PATH}/${ch.id}`, { body: { enabled: false } });
      expect([off.status, body(off).enabled, body(off).slackChannelId, body(off).verifiedAt]).toEqual([200, false, CH, at(3).toISOString()]);
      const a = await audits('notification_channel.update');
      expect(a).toHaveLength(2);
      expect([JSON.stringify(a[1]!.before), JSON.stringify(a[1]!.after)]).toEqual([expect.stringContaining('true'), expect.stringContaining('false')]);
      expect((await call(ROOT, 'PATCH', `${PATH}/${ch.id}`, { body: { enabled: false } })).status).toBe(200);
      expect(await audits('notification_channel.update')).toHaveLength(2);
      expect((await call(ROOT, 'DELETE', `${PATH}/${ch.id}`)).status).toBe(404); // no DELETE route: disabling is the end state
    });

    it('changing slackChannelId resets verifiedAt AND disables; enabling together with a new id is 409; moving onto another row is 409; unknown id 404', async () => {
      await open();
      const a = await makeLive(CH);
      const b = await make1(CH2);
      const both = await call(ROOT, 'PATCH', `${PATH}/${a.id}`, { body: { slackChannelId: 'C0NEWCHAN01', enabled: true } });
      expect([both.status, both.body.error.code]).toEqual([409, 'NOT_VERIFIED']);
      expect((await list()).find((c) => c.id === a.id)).toMatchObject({ slackChannelId: CH, enabled: true });
      const moved = await call(ROOT, 'PATCH', `${PATH}/${a.id}`, { body: { slackChannelId: 'C0NEWCHAN01' } });
      expect([moved.status, body(moved).slackChannelId, body(moved).verifiedAt, body(moved).enabled]).toEqual([200, 'C0NEWCHAN01', null, false]);
      const clash = await call(ROOT, 'PATCH', `${PATH}/${a.id}`, { body: { slackChannelId: CH2 } });
      expect([clash.status, clash.body.error.code]).toEqual([409, 'ALREADY_EXISTS']);
      expect((await list()).find((c) => c.id === a.id).slackChannelId).toBe('C0NEWCHAN01');
      expect((await list()).find((c) => c.id === b.id).slackChannelId).toBe(CH2);
      expect((await call(ROOT, 'PATCH', `${PATH}/nc_nope`, { body: { enabled: false } })).status).toBe(404);
    });

    it('at most 10 MSP rows: the 11th is 409 LIMIT_EXCEEDED and writes nothing', async () => {
      await open();
      for (let i = 0; i < 10; i++) await make1(`C0LIMIT${String(i).padStart(4, '0')}`);
      const r = await create(ROOT, { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: 'C0LIMIT9999' });
      expect([r.status, r.body.error.code]).toEqual([409, 'LIMIT_EXCEEDED']);
      expect(await list()).toHaveLength(10);
      expect(await audits('notification_channel.create')).toHaveLength(10);
    });
  });

  describe('test send', () => {
    it('ok: sends one fixed message to the channel and sets verifiedAt to the server clock (audit notification_channel.verify)', async () => {
      await open();
      const ch = await make1();
      w.sim.now = at(10);
      const r = await test(ROOT, ch.id);
      expect([r.status, body(r).ok, body(r).verifiedAt]).toEqual([200, true, at(10).toISOString()]);
      expect(sender.sent).toHaveLength(1);
      expect([sender.sent[0]!.to, sender.sent[0]!.kind, sender.sent[0]!.channel, sender.sent[0]!.customerId]).toEqual([CH, 'SLACK', 'SLACK_BOT', null]);
      expect((await list())[0].verifiedAt).toBe(at(10).toISOString());
      expect(await audits('notification_channel.verify')).toHaveLength(1);
      const tests = await audits('notification_channel.test');
      expect(tests).toHaveLength(1);
      expect(tests[0]!.after).toEqual({ slackChannelId: CH }); // the attempt record (X3)
      expect(sender.sent[0]!.text).toBe(TEST_TEXT); // fixed text, no user input
    });

    it('failure reasons: no code -> PROVIDER_REJECTED (permanent) / PROVIDER_ERROR (retryable); NOT_CONFIGURED and RATE_LIMITED pass through; an adapter exception -> PROVIDER_ERROR with no words', async () => {
      await open();
      const ch = await make1();
      const cases: Array<[() => void, string]> = [
        [() => { sender.next = { ok: false, error: 'nope', retryable: false }; }, 'PROVIDER_REJECTED'],
        [() => { sender.next = { ok: false, error: 'nope', retryable: true }; }, 'PROVIDER_ERROR'],
        [() => { sender.next = { ok: false, error: 'nope', retryable: false, code: 'NOT_CONFIGURED' }; }, 'NOT_CONFIGURED'],
        [() => { sender.next = { ok: false, error: 'nope', retryable: true, code: 'RATE_LIMITED' }; }, 'RATE_LIMITED'],
        [() => { sender.throwError = true; }, 'PROVIDER_ERROR'],
      ];
      for (const [i, [arm, reason]] of cases.entries()) {
        arm();
        w.sim.now = at(10 + i * 2);
        const r = await test(ROOT, ch.id);
        expect([r.status, body(r)]).toEqual([200, { ok: false, reason }]);
        expect(JSON.stringify(r.body)).not.toContain('xoxb');
      }
      expect((await list())[0].verifiedAt).toBeNull();
    });

    it('a send that never answers ends with reason TIMEOUT; the attempt record stays (the next call within a minute is 429); verifiedAt stays null', async () => {
      await open(true, { slackTestTimeoutMs: 20 });
      const ch = await make1();
      sender.hang = true;
      w.sim.now = at(10);
      const r = await test(ROOT, ch.id);
      expect([r.status, body(r)]).toEqual([200, { ok: false, reason: 'TIMEOUT' }]);
      expect(await audits('notification_channel.test')).toHaveLength(1);
      expect((await list())[0].verifiedAt).toBeNull();
      w.sim.now = new Date(at(10).getTime() + 5_000);
      expect((await test(ROOT, ch.id)).status).toBe(429);
    });

    it('the Slack channel changed while the message was in flight: {ok:false, reason:CHANGED}, the new id is NOT marked verified', async () => {
      await open();
      const ch = await make1();
      w.sim.now = at(10);
      sender.during = async () => { expect((await call(ROOT, 'PATCH', `${PATH}/${ch.id}`, { body: { slackChannelId: 'C0SWAPPED01' } })).status).toBe(200); };
      const r = await test(ROOT, ch.id);
      expect([r.status, body(r)]).toEqual([200, { ok: false, reason: 'CHANGED' }]);
      expect((await list())[0]).toMatchObject({ slackChannelId: 'C0SWAPPED01', verifiedAt: null, enabled: false });
      expect(await audits('notification_channel.verify')).toEqual([]);
    });

    it('the test route is never replayed from an Idempotency-Key: the same key twice is a second attempt (429), not a stored 200 (X4)', async () => {
      await open();
      const ch = await make1();
      w.sim.now = at(10);
      const h = { 'Idempotency-Key': 'idem-msp-channel-test-0001' };
      expect((await call(ROOT, 'POST', `${PATH}/${ch.id}/test`, { headers: h })).status).toBe(200);
      const again = await call(ROOT, 'POST', `${PATH}/${ch.id}/test`, { headers: h });
      expect(again.status).toBe(429);
      expect(sender.sent).toHaveLength(1);
    });

    it('failure: 200 {ok:false, reason} with the code only, verifiedAt stays null, provider words never leave; a verified channel keeps its verifiedAt', async () => {
      await open();
      const ch = await make1();
      sender.next = { ok: false, error: 'channel_not_found xoxb-123-SECRET token', retryable: false, code: 'INVALID_DESTINATION' };
      w.sim.now = at(10);
      const r = await test(ROOT, ch.id);
      expect([r.status, body(r)]).toEqual([200, { ok: false, reason: 'INVALID_DESTINATION' }]);
      expect(JSON.stringify(r.body)).not.toContain('xoxb');
      expect((await list())[0].verifiedAt).toBeNull();
      expect(await audits('notification_channel.verify')).toEqual([]);
      for (const a of await w.fx.audits()) expect(JSON.stringify(a)).not.toContain('xoxb');
      // verified, later fails: verifiedAt is not cleared
      sender.next = { ok: true, providerMessageId: 'x' };
      w.sim.now = at(12);
      expect(body(await test(ROOT, ch.id)).ok).toBe(true);
      sender.next = { ok: false, error: 'boom', retryable: true };
      w.sim.now = at(14);
      expect(body(await test(ROOT, ch.id))).toEqual({ ok: false, reason: 'PROVIDER_ERROR' });
      expect((await list())[0].verifiedAt).toBe(at(12).toISOString());
    });

    it('rate limit: one attempt per channel per minute, failures count too; 429 + Retry-After and no send; another channel is independent', async () => {
      await open();
      const a = await make1(CH);
      const b = await make1(CH2);
      w.sim.now = new Date(at(20).getTime());
      sender.next = { ok: false, error: 'x', retryable: true, code: 'TIMEOUT' };
      expect(body(await test(ROOT, a.id))).toEqual({ ok: false, reason: 'TIMEOUT' });
      w.sim.now = new Date(at(20).getTime() + 30_000);
      const r = await test(ROOT, a.id);
      expect([r.status, r.body.error.code, r.headers['retry-after'], r.body.error.details.retryAfterSec]).toEqual([429, 'RATE_LIMITED', '30', 30]);
      expect(sender.sent).toHaveLength(1);
      expect(body(await test(ROOT, b.id)).ok).toBe(false); // second channel, its own minute
      expect(sender.sent).toHaveLength(2);
      w.sim.now = new Date(at(20).getTime() + 60_000);
      sender.next = { ok: true, providerMessageId: 'y' };
      expect(body(await test(ROOT, a.id)).ok).toBe(true);
      expect(sender.sent).toHaveLength(3);
    });

    it('two calls at the same instant send once (the row lock itself is only proven on a real Postgres; memory and PGlite run them one after the other)', async () => {
      await open();
      const ch = await make1();
      w.sim.now = at(30);
      const rs = await Promise.all([test(ROOT, ch.id), test(ROOT, ch.id)]);
      expect(rs.map((r) => r.status).sort()).toEqual([200, 429]);
      expect(sender.sent).toHaveLength(1);
    });

    it('no sender configured: 503 NOT_CONFIGURED and no attempt is recorded', async () => {
      await open(false);
      const ch = await make1();
      const r = await test(ROOT, ch.id);
      expect([r.status, r.body.error.code]).toEqual([503, 'NOT_CONFIGURED']);
      expect(await audits('notification_channel.test')).toEqual([]);
    });

    it('a disabled channel can be tested; an unknown id is 404 without a send', async () => {
      await open();
      const ch = await make1(CH, { enabled: false });
      expect(body(await test(ROOT, ch.id)).ok).toBe(true);
      expect((await test(ROOT, 'nc_nope')).status).toBe(404);
      expect(sender.sent).toHaveLength(1);
    });
  });

  describe('tenant isolation', () => {
    it('a customer channel row is not listed and cannot be changed or tested here (404), and no message is sent', async () => {
      await open();
      await make1();
      expect((await list()).map((c) => c.slackChannelId)).toEqual([CH]);
      const customerRowId = 'nc_cus_mirae_0'; // SQL fixture id; the memory store has no such id (404 as well)
      expect((await call(ROOT, 'PATCH', `${PATH}/${customerRowId}`, { body: { enabled: false } })).status).toBe(404);
      expect((await call(ROOT, 'PATCH', `${PATH}/${customerRowId}`, { body: { slackChannelId: 'C0HIJACK001' } })).status).toBe(404);
      expect((await test(ROOT, customerRowId)).status).toBe(404);
      expect(sender.sent).toEqual([]);
      expect(await audits('notification_channel.update')).toEqual([]);
    });

    it('registering the MSP row with a channel a customer already uses is allowed (the customer row stays; SQL side checked in msp-channel.sql.test)', async () => {
      await open();
      const r = await create(ROOT, { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: 'C0CUSTOMER1' });
      expect(r.status).toBe(201);
    });
  });
}
