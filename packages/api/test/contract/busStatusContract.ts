/**
 * Contract suite (#347): `busAllowlistStatus` { state, code, at } on the account list, POST 201, PATCH 200 and GET /accounts/{id}/status,
 * the SAME tests against MemoryApiStore and the SQL store. Expected values come from the criteria of #347, not from the implementation.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { T0 } from '../../../core/test/world.js';
import type { BusPatch } from '../../../core/test/contract/fixture.js';
import type { AuthContext } from '../../src/index.js';
import { USERS, body, wire } from '../helpers.js';
import { cworld, type CWorld, type MakeApiFixture } from './apiContract.js';

const HANBIT_ADMIN: AuthContext = { userId: 'usr_hb', name: 'Hanbit Admin', kind: 'INTERNAL', customerIds: ['cus_hanbit'], role: 'ADMIN' };
const t = (min: number): Date => new Date(T0.getTime() + min * 60_000);
const NONE = { state: 'NONE', code: null, at: null };

export function busStatusContract(make: MakeApiFixture): void {
  let w: CWorld;
  afterEach(async () => { await w?.fx.close(); });
  const admin = USERS.minjae;
  const newAcc = { awsAccountId: '666666666666', alias: 'bus-x', environment: 'PRD' };

  /** A fresh account of Mirae Pay (all bus columns NULL), then the given engine / job columns written to it. */
  const account = async (patch: BusPatch = {}, awsAccountId = newAcc.awsAccountId): Promise<string> => {
    w = w ?? (await cworld(make));
    const r = await w.call(admin, 'POST', '/customers/cus_mirae/accounts', { body: { ...newAcc, awsAccountId } });
    expect(r.status).toBe(201);
    const id = body(r).id as string;
    await w.fx.setBus(id, patch);
    return id;
  };
  const fresh = async (): Promise<void> => { await w?.fx.close(); w = await cworld(make); };
  const statusOf = async (id: string) => { const r = await w.call(admin, 'GET', `/accounts/${id}/status`); expect(r.status).toBe(200); return body(r).busAllowlistStatus; };
  const listedOf = async (id: string) => body(await w.call(admin, 'GET', '/customers/cus_mirae/accounts')).items.find((x: any) => x.id === id).busAllowlistStatus;
  /** What every surface says about this account. */
  const everywhere = async (id: string) => ({ status: await statusOf(id), list: await listedOf(id) });

  describe('busAllowlistStatus', () => {
    it('all bus columns NULL: { NONE, null, null } on the list, POST 201, PATCH 200 and /status', async () => {
      await fresh();
      const post = await w.call(admin, 'POST', '/customers/cus_mirae/accounts', { body: newAcc });
      expect(post.status).toBe(201);
      expect(body(post).busAllowlistStatus).toEqual(NONE);
      const id = body(post).id as string;
      const patch = await w.call(admin, 'PATCH', `/accounts/${id}`, { body: { alias: 'renamed' } });
      expect(patch.status).toBe(200);
      expect(body(patch).busAllowlistStatus).toEqual(NONE);
      expect(await everywhere(id)).toEqual({ status: NONE, list: NONE });
      const seeded = body(await w.call(admin, 'GET', '/customers/cus_mirae/accounts')).items as any[];
      expect(seeded.length).toBeGreaterThan(1);
      for (const a of seeded) expect(a.busAllowlistStatus).toEqual(NONE);
    });

    it('active, busAllowedAt only: ALLOWED, at = that ISO time, code null', async () => {
      await fresh();
      const id = await account({ busAllowedAt: t(1) });
      expect(await everywhere(id)).toEqual({ status: { state: 'ALLOWED', code: null, at: t(1).toISOString() }, list: { state: 'ALLOWED', code: null, at: t(1).toISOString() } });
    });

    it('active, busAllowedAt with failure columns still left: ALLOWED and code null', async () => {
      await fresh();
      const id = await account({ busAllowedAt: t(1), busLastFailedAt: t(2), busLastCode: 'ASSUME_ROLE_FAILED' });
      const s = await statusOf(id);
      expect(s.state).toBe('ALLOWED');
      expect(s.code).toBeNull();
      expect(s.at).toBe(t(1).toISOString());
    });

    it('active, no busAllowedAt, failure with ASSUME_ROLE_FAILED: ADD_FAILED, that code, at = failure time', async () => {
      await fresh();
      const id = await account({ busLastFailedAt: t(3), busLastCode: 'ASSUME_ROLE_FAILED' });
      const want = { state: 'ADD_FAILED', code: 'ASSUME_ROLE_FAILED', at: t(3).toISOString() };
      expect(await everywhere(id)).toEqual({ status: want, list: want });
    });

    it.each([['disabled', { disabled: true }], ['connectionPurgedAt', { connectionPurgedAt: t(5) }]] as const)(
      '%s account: busRemovedAt set -> REMOVED (at = busRemovedAt); busRemovedAt NULL -> REMOVE_PENDING, with or without a failure', async (_n, off) => {
        await fresh();
        const removed = await account({ ...off, busAllowedAt: t(1), busRemovedAt: t(4) });
        expect(await statusOf(removed)).toEqual({ state: 'REMOVED', code: null, at: t(4).toISOString() });
        expect(await listedOf(removed)).toEqual({ state: 'REMOVED', code: null, at: t(4).toISOString() });
        const pending = await account({ ...off, busAllowedAt: t(1) }, '777777777777');
        expect(await statusOf(pending)).toEqual({ state: 'REMOVE_PENDING', code: null, at: null });
      });

    it('disabled / purged, no busRemovedAt, with a failure: REMOVE_PENDING carries the code and the failure time', async () => {
      for (const off of [{ disabled: true }, { connectionPurgedAt: t(5) }] as BusPatch[]) {
        await fresh();
        const id = await account({ ...off, busAllowedAt: t(1), busLastFailedAt: t(6), busLastCode: 'REMOVE_FAILED' });
        const want = { state: 'REMOVE_PENDING', code: 'REMOVE_FAILED', at: t(6).toISOString() };
        expect(await everywhere(id)).toEqual({ status: want, list: want });
      }
    });

    it('active with busAllowedAt and busRemovedAt: REMOVED; with a later failure on top: ADD_FAILED', async () => {
      await fresh();
      const id = await account({ busAllowedAt: t(1), busRemovedAt: t(2) });
      expect(await statusOf(id)).toEqual({ state: 'REMOVED', code: null, at: t(2).toISOString() });
      await w.fx.setBus(id, { busLastFailedAt: t(7), busLastCode: 'PUT_FAILED' });
      expect(await statusOf(id)).toEqual({ state: 'ADD_FAILED', code: 'PUT_FAILED', at: t(7).toISOString() });
    });

    it.each(['NEW_UNLISTED_CODE', 'arn:aws:iam::123456789012:role/x', '123456789012 broke', 'assume_role_failed'])(
      'a busLastCode outside the allowed set (%s) is reported as OTHER and the original text is nowhere in the response', async (raw) => {
        await fresh();
        const id = await account({ busLastFailedAt: t(3), busLastCode: raw });
        const rs = [await w.call(admin, 'GET', `/accounts/${id}/status`), await w.call(admin, 'GET', '/customers/cus_mirae/accounts')];
        expect(body(rs[0]!).busAllowlistStatus).toEqual({ state: 'ADD_FAILED', code: 'OTHER', at: t(3).toISOString() });
        const listed = (body(rs[1]!).items as any[]).find((x) => x.id === id);
        expect(listed.busAllowlistStatus.code).toBe('OTHER');
        for (const r of rs) {
          expect(wire(r)).not.toContain(raw);
          expect(wire(r)).not.toContain('123456789012');
        }
      });

    it('the object has exactly the keys state, code, at and never the ExternalId', async () => {
      await fresh();
      const id = await account({ busLastFailedAt: t(3), busLastCode: 'ASSUME_ROLE_FAILED' });
      const ext = (body(await w.call(admin, 'GET', '/customers/cus_mirae/accounts')).items as any[]).find((x) => x.id === id).externalId as string;
      expect(ext).toMatch(/^ao-/);
      for (const o of [await statusOf(id), await listedOf(id)]) {
        expect(Object.keys(o).sort()).toEqual(['at', 'code', 'state']);
        expect(JSON.stringify(o)).not.toContain(ext);
      }
      expect(JSON.stringify(await statusOf(id))).not.toContain(ext);
    });

    it('portal users get 404 on the list and on /status; staff narrowed to Hanbit gets 404 on /status of a Mirae account and the list is refused as before', async () => {
      await fresh();
      const id = await account({ busAllowedAt: t(1) });
      expect((await w.call(USERS.yuna, 'GET', '/customers/cus_mirae/accounts')).status).toBe(404);
      expect((await w.call(USERS.yuna, 'GET', `/accounts/${id}/status`)).status).toBe(404);
      expect((await w.call(USERS.dohyun, 'GET', '/customers/cus_mirae/accounts')).status).toBe(404);
      const foreign = await w.call(HANBIT_ADMIN, 'GET', `/accounts/${id}/status`, { requestId: 'req_same' });
      const missing = await w.call(HANBIT_ADMIN, 'GET', '/accounts/acc_nope/status', { requestId: 'req_same' });
      expect(foreign.status).toBe(404);
      expect(wire(foreign)).toBe(wire(missing));
      expect(JSON.stringify(body(foreign))).not.toContain('busAllowlistStatus');
      expect((await w.call(HANBIT_ADMIN, 'GET', '/customers/cus_mirae/accounts')).status).toBe(404);
    });

    it('DELETE ?disable=true: the 202 body is exactly { id, disabled: true, busAllowlist: REMOVE_PENDING }', async () => {
      await fresh();
      const id = await account();
      const r = await w.call(admin, 'DELETE', `/accounts/${id}`, { query: { disable: 'true' } });
      expect(r.status).toBe(202);
      expect(body(r)).toEqual({ id, disabled: true, busAllowlist: 'REMOVE_PENDING' });
    });
  });
}
