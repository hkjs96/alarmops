/**
 * Contract suite of cover and swap requests (D-28 shift handover, D-41 roles): POST /rotations/{id}/overrides,
 * POST /rotations/{id}/overrides/{oid}/accept and .../decline — the SAME tests against MemoryApiStore (test/contract.memory.test.ts)
 * and the SQL store (packages/store-sql/test/contract.api.test.ts).
 *
 * Expected values come from the criteria (issue text), not from running the implementation. Wire shapes the criteria leave open are fixed in ONE place each;
 * change them there if the contract names them differently:
 *  - create body: { kind: 'COVER'|'SWAP', startAt, endAt, toContactId, reason?, swapStartAt?, swapEndAt? } (ISO 8601 with offset)
 *  - override body (201 and 200): { id, kind, status, from: { contactId } | null, to: { contactId }, startAt, endAt, requestedAt, expiresAt, respondedAt, reason }
 *  - accept: no body. decline: { note? }. Errors: { error: { code, message, details, requestId } }
 *  - shifts rows: { overrides: [{ id, kind, status, fromContactId, contactId }] } (PENDING and ACCEPTED only)
 *  - fixture reads: StoreFixture.overrideRows() (columns of the Override table) and addLeave()
 *
 * World: the rworld of rotationsContract (now = Tue 2026-11-10 12:00 KST, rot_abc DAILY [A=Haeun, B=Junho, C=Minjae] handover 09:00, B on shift,
 * Mon A, Tue B, Wed C, Thu A, Fri B, Sat C), plus OPERATOR user Junho (ct_junho), VIEWER user Vera (ct_view), OPERATOR Rae (ct_rep) and an OPERATOR without a contact.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { onCallAt, type Rotation, type TickRepository } from '@alarmops/core';
import type { MakeFixture } from '../../../core/test/contract/fixture.js';
import type { MemoryApiStore, ApiRepository, ApiResponse, AuthContext } from '../../src/index.js';
import { USERS, body, wire } from '../helpers.js';
import { ADMIN, TUE12, kst, rworld, type RWorld } from './rotationsContract.js';

type Repo = TickRepository & ApiRepository;

const DAY = 86_400_000, HOUR = 3_600_000;
const iso = (d: Date): string => d.toISOString();
export const TUE09 = kst('2026-11-10T09:00'), WED09 = kst('2026-11-11T09:00'), THU09 = kst('2026-11-12T09:00'), FRI09 = kst('2026-11-13T09:00'), SAT09 = kst('2026-11-14T09:00');
const MON16 = kst('2026-11-16T09:00'), MON23 = kst('2026-11-23T09:00'), MON09 = kst('2026-11-09T09:00');
const plus = (d: Date, ms: number): Date => new Date(d.getTime() + ms);
const A = 'ct_haeun', B = 'ct_junho', C = 'ct_minjae';
const NAME: Record<string, string> = { ct_haeun: 'Haeun Kim', ct_junho: 'Junho Park', ct_minjae: 'Minjae Lee' };

export const OPER = USERS.haeun;
export const JUNHO: AuthContext = { userId: 'usr_junho', name: 'Junho Park', kind: 'INTERNAL', customerIds: '*', role: 'OPERATOR' };
export const VIEW = USERS.viewer; // linked to ct_view by the seed below
const REP: AuthContext = { userId: 'usr_rep', name: 'Rae Replacement', kind: 'INTERNAL', customerIds: '*', role: 'OPERATOR' };
const NOLINK: AuthContext = { userId: 'usr_nolink', name: 'No Link', kind: 'INTERNAL', customerIds: '*', role: 'OPERATOR' };
const PORTAL = { ...USERS.yuna, role: 'ADMIN' } as AuthContext;
const nList = (role: AuthContext['role']): AuthContext => ({ ...ADMIN, role, customerIds: ['cus_mirae'] });
const nSub = (role: AuthContext['role'], customerId: string, projectId: string): AuthContext => ({ ...ADMIN, role, customerIds: '*', subScopes: [{ customerId, projectId }] });
const im = (v: number) => ({ 'if-match': String(v) });

let phoneSeq = 0;
const addContact = (s: MemoryApiStore, id: string, name: string, extra: Record<string, unknown> = {}): void => {
  s.contacts.set(id, { ...s.contacts.get(A)!, id, name, email: `${id}@example.test`, phone: `+82107770${String(1000 + phoneSeq++)}`, slackUserId: `U_${id}`, ...extra } as never);
};

/** rworld plus the people these tests need. */
export function oworld(make: MakeFixture<Repo>, customize?: (s: MemoryApiStore) => void): Promise<RWorld> {
  return rworld(make, (s) => {
    addContact(s, 'ct_view', 'Vera Viewer');
    addContact(s, 'ct_off', 'Off Duty', { active: false });
    addContact(s, 'ct_rep', 'Rae Replacement');
    for (const [id, name, contactId, role] of [['usr_junho', 'Junho Park', 'ct_junho', 'OPERATOR'], ['usr_viewer', 'Viewer', 'ct_view', 'VIEWER'], ['usr_rep', 'Rae Replacement', 'ct_rep', 'OPERATOR'], ['usr_nolink', 'No Link', null, 'OPERATOR']] as const) {
      s.users.set(id, { id, name, contactId, email: `${id}@example.test`, role, customerId: null } as never);
    }
    customize?.(s);
  });
}

export const coverBody = (o: Record<string, unknown> = {}): Record<string, unknown> => ({ kind: 'COVER', startAt: iso(THU09), endAt: iso(FRI09), toContactId: B, ...o });
export const swapBody = (o: Record<string, unknown> = {}): Record<string, unknown> => ({ kind: 'SWAP', startAt: iso(THU09), endAt: iso(FRI09), toContactId: B, swapStartAt: iso(FRI09), swapEndAt: iso(SAT09), ...o });

export function overridesContract(make: MakeFixture<Repo>): void {
  let w: RWorld;
  const open = async (customize?: (s: MemoryApiStore) => void): Promise<RWorld> => { await w?.fx.close(); return (w = await oworld(make, customize)); };
  afterEach(async () => { await w?.fx.close(); });

  const err = (r: ApiResponse) => body(r).error as { code: string; message: string; details: any };
  const fieldsOf = (r: ApiResponse): string[] => (err(r).details?.fields ?? []).map((f: { field: string }) => f.field);
  const hasField = (r: ApiResponse, f: string): boolean => fieldsOf(r).some((x) => x === f || x.startsWith(`${f}.`) || x.startsWith(`${f}[`));
  const strip = (r: ApiResponse): string => wire({ ...r, body: { error: { ...err(r), requestId: '' } } });

  const post = (auth: AuthContext | null, b: unknown, rot = 'rot_abc') => w.call(auth, 'POST', `/rotations/${rot}/overrides`, { body: b });
  const accept = (auth: AuthContext | null, id: string, rot = 'rot_abc') => w.call(auth, 'POST', `/rotations/${rot}/overrides/${id}/accept`, {});
  const decline = (auth: AuthContext | null, id: string, note?: string, rot = 'rot_abc') => w.call(auth, 'POST', `/rotations/${rot}/overrides/${id}/decline`, { body: note === undefined ? {} : { note } });
  /** 201 and the body. */
  const mk = async (auth: AuthContext, b: Record<string, unknown> = coverBody(), rot = 'rot_abc'): Promise<any> => {
    const r = await post(auth, b, rot);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return body(r);
  };

  const counts = async () => w.fx.rotationCounts!();
  const rowsNow = async () => (await w.fx.overrideRows!()).map((r) => ({ id: r.id, status: r.status, startAt: r.startAt, endAt: r.endAt, respondedAt: r.respondedAt, respondedBy: r.respondedBy }));
  /** Everything a failed request must leave alone: row counts (Override and AuditLog included) and the status, startAt and respondedAt of every Override row. */
  const snap = async (): Promise<string> => JSON.stringify([await counts(), await rowsNow()]);
  const frozen = async (fn: () => Promise<ApiResponse>): Promise<ApiResponse> => { const before = await snap(); const r = await fn(); expect(await snap()).toBe(before); return r; };
  const audits = async (action: string) => (await w.fx.audits()).filter((a) => a.action === action);
  const rowOf = async (id: string) => (await w.fx.overrideRows!()).find((r) => r.id === id)!;

  const shifts = async (from: Date, to: Date, rot = 'rot_abc', auth: AuthContext = ADMIN): Promise<Array<{ start: string; end: string; contactId: string; overrides: Array<Record<string, any>> }>> => {
    const r = await w.call(auth, 'GET', `/rotations/${rot}/shifts`, { query: { from: iso(from), to: iso(to) } });
    expect(r.status).toBe(200);
    return body(r).rows;
  };
  const rotation = async (rot = 'rot_abc') => {
    const r = await w.call(ADMIN, 'GET', '/rotations');
    expect(r.status).toBe(200);
    return body(r).find((x: any) => x.id === rot);
  };
  const oncall = async (rot = 'rot_abc') => body(await w.call(ADMIN, 'GET', '/oncall/now')).rotations.find((r: any) => r.id === rot);
  const pathNow = async () => body(await w.call(ADMIN, 'GET', '/oncall/paging-path', { query: { customerId: 'cus_mirae' } })).steps[0].nowIds as string[];
  /** The holder as the three read paths say it. */
  const holders = async () => ({ rotations: (await rotation()).onShift?.contactId ?? null, oncall: (await oncall()).onShift?.contactId ?? null, path: await pathNow() });
  const all = (who: string) => ({ rotations: who, oncall: who, path: [who] });

  let sevN = 0;
  /** Opens a new Mirae incident at `t`; returns who its ROTATION step resolved to and who the first step's pages go to. */
  const openAt = async (t: Date): Promise<{ resolved: string | undefined; paged: Array<string | null> }> => {
    const sev = (['SEV_1', 'SEV_2', 'SEV_3', 'SEV_4', 'SEV_5'] as const)[sevN++ % 5]!;
    w.setNow(t);
    await w.sim.group({ customerId: 'cus_mirae', severity: sev, at: t, alerts: [{ id: `al_ov_${sevN}` }] });
    await w.sim.tick();
    const inc = (await w.fx.incidents()).at(-1)!;
    const snapshot = typeof inc.assignmentSnapshot === 'string' ? JSON.parse(inc.assignmentSnapshot) : inc.assignmentSnapshot;
    const jobs = (await w.fx.jobs(inc.id)).filter((j) => j.stepIndex === 0);
    return { resolved: snapshot.steps.find((s: any) => s.targetType === 'ROTATION').resolved[0]?.contactId, paged: [...new Set(jobs.map((j) => j.contactId))] };
  };

  // ---------------------------------------------------------------- the happy path
  describe('COVER of a future shift', () => {
    it('OPER requests her next shift for Junho: 201 PENDING with from, to, requestedAt, expiresAt = startAt (the shift has not started); one audit row and one Override row more', async () => {
      await open();
      const c0 = await counts();
      const r = await post(OPER, coverBody());
      expect(r.status).toBe(201);
      expect(body(r)).toMatchObject({ kind: 'COVER', status: 'PENDING', from: { contactId: A }, to: { contactId: B }, requestedAt: iso(TUE12), startAt: iso(THU09), endAt: iso(FRI09) });
      expect(body(r).expiresAt).toBe(iso(THU09)); // min(startAt, now + 48h = Thu 12:00)
      const c1 = await counts();
      expect([c1.Override, c1.AuditLog]).toEqual([c0.Override + 1, c0.AuditLog + 1]);
      expect(await audits('override.request')).toHaveLength(1);
    });

    it('right after the request the Thursday row shows it as PENDING from Haeun; the holder stays Haeun on Thursday on all three read paths (D-28: nothing is applied before the answer)', async () => {
      await open();
      const o = await mk(OPER);
      const row = (await shifts(THU09, FRI09))[0]!;
      expect(row.overrides).toHaveLength(1);
      expect(row.overrides[0]).toMatchObject({ id: o.id, kind: 'COVER', status: 'PENDING', fromContactId: A });
      w.setNow(plus(THU09, HOUR));
      expect(await holders()).toEqual(all(A));
    });

    it('a request on the shift that runs now is not applied while it is PENDING: the holder stays Junho', async () => {
      await open();
      await mk(JUNHO, coverBody({ startAt: iso(TUE09), endAt: iso(WED09), toContactId: A }));
      expect(await holders()).toEqual(all(B));
    });

    it('the receiver (the OPERATOR user linked to Junho) accepts: 200 ACCEPTED with respondedAt = now; then Junho is on shift for the range on /rotations, /oncall/now and paging-path; one override.accept audit', async () => {
      await open();
      const o = await mk(OPER);
      const r = await accept(JUNHO, o.id);
      expect(r.status).toBe(200);
      expect(body(r)).toMatchObject({ id: o.id, status: 'ACCEPTED', respondedAt: iso(TUE12) });
      expect(await audits('override.accept')).toHaveLength(1);
      w.setNow(plus(THU09, HOUR));
      expect(await holders()).toEqual(all(B));
      const g = await rotation();
      expect([g.onShift.contactId, g.onShift.until, g.next]).toEqual([B, iso(SAT09), NAME[C]]); // Junho also holds Friday by the timetable
      const row = (await shifts(THU09, FRI09))[0]!;
      expect(row.overrides[0]).toMatchObject({ id: o.id, status: 'ACCEPTED' });
    });
  });

  describe('COVER of the shift that is running (start < now)', () => {
    it('201 keeps the requested startAt (in the past) in the response and the row; expiresAt is the end of the shift (it ends before requestedAt + 48h)', async () => {
      await open();
      const r = await post(JUNHO, coverBody({ startAt: iso(TUE09), endAt: iso(WED09), toContactId: A }));
      expect(r.status).toBe(201);
      expect(body(r)).toMatchObject({ status: 'PENDING', from: { contactId: B }, to: { contactId: A }, startAt: iso(TUE09), endAt: iso(WED09), expiresAt: iso(WED09), requestedAt: iso(TUE12) });
      expect(new Date((await rowOf(body(r).id)).startAt).toISOString()).toBe(iso(TUE09));
    });

    it('accept moves startAt to the accept time (response and row), keeps endAt; the audit has the requested startAt as before; Haeun holds now..end, Junho before the accept time, on all read paths', async () => {
      await open();
      const o = await mk(JUNHO, coverBody({ startAt: iso(TUE09), endAt: iso(WED09), toContactId: A }));
      const r = await accept(OPER, o.id);
      expect(r.status).toBe(200);
      expect(body(r)).toMatchObject({ status: 'ACCEPTED', startAt: iso(TUE12), endAt: iso(WED09), respondedAt: iso(TUE12) });
      const row = await rowOf(o.id);
      expect([new Date(row.startAt).toISOString(), new Date(row.endAt).toISOString()]).toEqual([iso(TUE12), iso(WED09)]);
      const [a] = await audits('override.accept');
      expect(new Date((a!.before as any).startAt).toISOString()).toBe(iso(TUE09));
      expect(await holders()).toEqual(all(A));
      expect((await rotation()).onShift.until).toBe(iso(WED09));
      w.setNow(plus(TUE12, -HOUR));
      expect(await holders()).toEqual(all(B));
      w.setNow(plus(WED09, -1));
      expect(await holders()).toEqual(all(A));
    });

    it('a new incident opened after the accept pages the receiver on the first step (tick); one opened before the accept time would have paged Junho', async () => {
      await open();
      const o = await mk(JUNHO, coverBody({ startAt: iso(TUE09), endAt: iso(WED09), toContactId: A }));
      expect((await accept(OPER, o.id)).status).toBe(200);
      const got = await openAt(TUE12);
      expect(got.resolved).toBe(A);
      expect(got.paged).toEqual([A]);
    });
  });

  // ---------------------------------------------------------------- expiry
  describe('expiry (D-28: a request nobody answered stops counting; the clock decides, no job)', () => {
    const expired = (r: ApiResponse): void => { expect([r.status, err(r).code, err(r).details.status]).toEqual([409, 'OVERRIDE_NOT_PENDING', 'EXPIRED']); };

    it('started shift ending before requestedAt + 48h: expiresAt = endAt; at now = end accept and decline are 409 EXPIRED, the row leaves shifts, nothing is written', async () => {
      await open();
      const o = await mk(JUNHO, coverBody({ startAt: iso(TUE09), endAt: iso(WED09), toContactId: A }));
      expect(o.expiresAt).toBe(iso(WED09));
      w.setNow(WED09);
      expired(await frozen(() => accept(OPER, o.id)));
      expired(await frozen(() => decline(OPER, o.id)));
      expect((await shifts(TUE09, WED09)).every((r) => r.overrides.length === 0)).toBe(true);
    });

    it('started shift that outlasts requestedAt + 48h (a week-long customer rotation): expiresAt = requestedAt + 48h; at that time accept and decline are 409 EXPIRED, the row leaves shifts, nothing is written', async () => {
      await open();
      const o = await mk(ADMIN, { kind: 'COVER', startAt: iso(MON09), endAt: iso(MON16), toContactId: 'ct_sora' }, 'rot_hanbit');
      expect([o.from.contactId, o.expiresAt]).toEqual(['ct_dohyun', iso(plus(TUE12, 2 * DAY))]);
      w.setNow(plus(TUE12, 2 * DAY));
      expired(await frozen(() => accept(ADMIN, o.id, 'rot_hanbit')));
      expired(await frozen(() => decline(ADMIN, o.id, undefined, 'rot_hanbit')));
      expect((await shifts(MON09, MON16, 'rot_hanbit')).every((r) => r.overrides.length === 0)).toBe(true);
    });

    it('future shift: expiresAt = min(startAt, requestedAt + 48h); a shift later than that is limited by 48h', async () => {
      await open();
      const near = await mk(OPER);
      expect(near.expiresAt).toBe(iso(THU09));
      const far = await mk(JUNHO, coverBody({ startAt: iso(FRI09), endAt: iso(SAT09), toContactId: A }));
      expect(far.expiresAt).toBe(iso(plus(TUE12, 2 * DAY)));
      w.setNow(plus(TUE12, 2 * DAY));
      expired(await frozen(() => accept(OPER, far.id)));
    });

    it('future shift: one millisecond before startAt accept is 200', async () => {
      await open();
      const o = await mk(OPER);
      w.setNow(plus(THU09, -1));
      const r = await accept(JUNHO, o.id);
      expect([r.status, body(r).status]).toEqual([200, 'ACCEPTED']);
    });

    it('future shift: at startAt (now >= startAt) accept and decline are 409 EXPIRED; it is not PENDING any more in shifts and nothing is written', async () => {
      await open();
      const o = await mk(OPER);
      w.setNow(THU09);
      expired(await frozen(() => accept(JUNHO, o.id)));
      expired(await frozen(() => decline(JUNHO, o.id)));
      expect((await shifts(THU09, FRI09))[0]!.overrides).toEqual([]);
    });

    it('SWAP whose second range starts first: at now >= swapStartAt (before the main range starts) accept is 409 EXPIRED', async () => {
      await open();
      const o = await mk(JUNHO, swapBody({ startAt: iso(FRI09), endAt: iso(SAT09), toContactId: A, swapStartAt: iso(THU09), swapEndAt: iso(FRI09) }));
      w.setNow(THU09);
      expired(await frozen(() => accept(OPER, o.id)));
    });

    it('a PENDING request that has really expired does not protect its shift in PATCH /rotations/{id}; the same request before expiry does (KEEP_OVERRIDE pin)', async () => {
      const handover = async (now: Date) => {
        await open();
        await mk(JUNHO, coverBody({ startAt: iso(FRI09), endAt: iso(SAT09), toContactId: A })); // expires Thu 12:00
        w.setNow(now);
        const p = await w.call(ADMIN, 'POST', '/rotations/rot_abc/preview', { body: { handover: { minute: 600 } } });
        expect(p.status).toBe(200);
        const r = await w.call(ADMIN, 'PATCH', '/rotations/rot_abc', { body: { handover: { minute: 600 }, previewHash: body(p).previewHash }, headers: im(0) });
        expect(r.status).toBe(200);
        return (await w.fx.rotationPins!('rot_abc')).map((x) => x.kind);
      };
      expect(await handover(kst('2026-11-11T12:00'))).toContain('KEEP_OVERRIDE');
      expect(await handover(kst('2026-11-12T12:00'))).not.toContain('KEEP_OVERRIDE');
    });
  });

  describe('old PENDING rows (requestedAt, fromContactId and expiresAt are NULL)', () => {
    it('show as PENDING in shifts at any time; accept is 409 SHIFT_CHANGED; decline is 200 DECLINED with from, requestedAt and expiresAt null', async () => {
      await open();
      await w.fx.addOverride!({ rotationId: 'rot_abc', contactId: A, startAt: WED09, endAt: THU09, status: 'PENDING' });
      for (const t of [TUE12, kst('2026-11-20T12:00')]) {
        w.setNow(t);
        const row = (await shifts(WED09, THU09))[0]!;
        expect(row.overrides.map((o) => o.status), iso(t)).toEqual(['PENDING']);
      }
      w.setNow(TUE12);
      const id = (await shifts(WED09, THU09))[0]!.overrides[0]!.id as string;
      const a = await frozen(() => accept(OPER, id));
      expect([a.status, err(a).code]).toEqual([409, 'SHIFT_CHANGED']);
      const d = await decline(OPER, id);
      expect(d.status).toBe(200);
      expect(body(d)).toMatchObject({ status: 'DECLINED', from: null, requestedAt: null, expiresAt: null });
    });
  });

  // ---------------------------------------------------------------- PR-1: shifts fields requester, toContactId, side, holders
  // Wire shapes fixed here: shifts row.overrides[i] = { id, kind, status, fromContactId, contactId, toContactId, side: 'MAIN'|'SWAP', requester: { contactId } | null };
  // row.holders = [{ start, end, contactId }] (the effective holders of the row, pin -> ACCEPTED Override -> Leave).
  describe('shifts fields: requester, toContactId, side, holders (PR-1)', () => {
    it('SWAP: both rows carry the same override id and toContactId = the receiver (main row contactId); Thursday row side MAIN, Friday row side SWAP; requester is the requester', async () => {
      await open();
      const o = await mk(OPER, swapBody());
      const [thu, fri] = await shifts(THU09, SAT09);
      expect([thu!.contactId, fri!.contactId]).toEqual([A, B]);
      expect(thu!.overrides).toHaveLength(1);
      expect(fri!.overrides).toHaveLength(1);
      const [t, f] = [thu!.overrides[0]!, fri!.overrides[0]!];
      expect([t.id, f.id]).toEqual([o.id, o.id]);
      expect([t.toContactId, f.toContactId]).toEqual([B, B]);
      expect([t.side, f.side]).toEqual(['MAIN', 'SWAP']);
      expect(t.requester).toMatchObject({ contactId: A });
      expect(f.requester).toMatchObject({ contactId: A });
    });

    it('COVER: the entry is side MAIN, toContactId = the receiver, requester = the requester', async () => {
      await open();
      const o = await mk(OPER, coverBody());
      const e = (await shifts(THU09, FRI09))[0]!.overrides[0]!;
      expect(e).toMatchObject({ id: o.id, side: 'MAIN', toContactId: B, requester: { contactId: A } });
    });

    it('an old PENDING row without fromContactId has requester null', async () => {
      await open();
      await w.fx.addOverride!({ rotationId: 'rot_abc', contactId: A, startAt: WED09, endAt: THU09, status: 'PENDING' });
      const e = (await shifts(WED09, THU09))[0]!.overrides[0]!;
      expect(e.status).toBe('PENDING');
      expect(e.requester).toBeNull();
    });

    const rot = (): Rotation => ({ id: 'rot_abc', scope: 'MSP', customerId: null, name: 'ABC desk', cadence: 'DAILY', anchorAt: MON09, members: [{ contactId: A, order: 0 }, { contactId: B, order: 1 }, { contactId: C, order: 2 }] });
    const holdersOf = async (from: Date, to: Date) => (await shifts(from, to))[0] as unknown as { holders: Array<{ start: string; end: string; contactId: string | null }> };

    it('an ACCEPTED 18:00-23:00 partial cover: the row has three holders [A, B 18-23, A], each equal to core onCallAt at its start', async () => {
      await open();
      const s = plus(THU09, 9 * HOUR), e = plus(THU09, 14 * HOUR); // Thu 18:00 - 23:00 KST
      await w.fx.addOverride!({ rotationId: 'rot_abc', contactId: B, startAt: s, endAt: e, status: 'ACCEPTED' });
      const row = await holdersOf(THU09, FRI09);
      expect(row.holders.map((h) => [h.contactId, h.start, h.end])).toEqual([[A, iso(THU09), iso(s)], [B, iso(s), iso(e)], [A, iso(e), iso(FRI09)]]);
      const world = { overrides: [{ rotationId: 'rot_abc', contactId: B, startAt: s, endAt: e, status: 'ACCEPTED' as const }], leaves: [] };
      for (const h of row.holders) expect(h.contactId).toBe(onCallAt(rot(), world, new Date(h.start)).contactId);
    });

    it('a Leave replacement row gives the replacement as the holder, equal to core onCallAt', async () => {
      await open();
      await w.fx.addLeave!({ contactId: A, replacementId: C, startDate: '2026-11-12', endDate: '2026-11-12' });
      const row = await holdersOf(THU09, FRI09);
      const FRI00 = kst('2026-11-13T00:00'); // the Leave (endDate 11-12) is a KST-midnight range: it ends Fri 00:00, A is back for Fri 00:00-09:00
      expect(row.holders.map((h) => [h.contactId, h.start, h.end])).toEqual([[C, iso(THU09), iso(FRI00)], [A, iso(FRI00), iso(FRI09)]]);
      const world = { overrides: [], leaves: [{ contactId: A, replacementId: C, startDate: '2026-11-12', endDate: '2026-11-12' }] };
      for (const h of row.holders) expect(h.contactId).toBe(onCallAt(rot(), world, new Date(h.start)).contactId);
    });

    it('chained Leave (A -> X, X is not in the rotation and is on leave -> B): holders show B, the same person the tick pages (/rotations, /oncall/now, paging path)', async () => {
      await open();
      await w.fx.addLeave!({ contactId: A, replacementId: 'ct_view', startDate: '2026-11-12', endDate: '2026-11-12' });
      await w.fx.addLeave!({ contactId: 'ct_view', replacementId: B, startDate: '2026-11-12', endDate: '2026-11-12' });
      const FRI00 = kst('2026-11-13T00:00');
      const row = await holdersOf(THU09, FRI09);
      expect(row.holders.map((h) => [h.contactId, h.start, h.end])).toEqual([[B, iso(THU09), iso(FRI00)], [A, iso(FRI00), iso(FRI09)]]);
      w.setNow(plus(THU09, HOUR));
      expect(await holders()).toEqual(all(B)); // the tick's answer, read from the store, not from a hand-built world
    });

    it('a split point where the holder stays the same is merged: a Leave of someone else inside the row leaves one segment', async () => {
      await open();
      await w.fx.addLeave!({ contactId: C, replacementId: B, startDate: '2026-11-12', endDate: '2026-11-12' }); // C is not on this row: Fri 00:00 becomes a candidate, A stays
      const row = await holdersOf(THU09, FRI09);
      expect(row.holders.map((h) => [h.contactId, h.start, h.end])).toEqual([[A, iso(THU09), iso(FRI09)]]);
    });

    it('three-hop Leave chain (A -> ct_view -> ct_rep -> B, both middle people outside the rotation): holders show B, same as the tick', async () => {
      await open();
      await w.fx.addLeave!({ contactId: A, replacementId: 'ct_view', startDate: '2026-11-12', endDate: '2026-11-12' });
      await w.fx.addLeave!({ contactId: 'ct_view', replacementId: 'ct_rep', startDate: '2026-11-12', endDate: '2026-11-12' });
      await w.fx.addLeave!({ contactId: 'ct_rep', replacementId: B, startDate: '2026-11-12', endDate: '2026-11-12' });
      const FRI00 = kst('2026-11-13T00:00');
      const row = await holdersOf(THU09, FRI09);
      expect(row.holders.map((h) => [h.contactId, h.start, h.end])).toEqual([[B, iso(THU09), iso(FRI00)], [A, iso(FRI00), iso(FRI09)]]);
      w.setNow(plus(THU09, HOUR));
      expect(await holders()).toEqual(all(B));
    });

    it('a PENDING request does not change holders: one holder for the whole row', async () => {
      await open();
      await mk(OPER, coverBody());
      const row = await holdersOf(THU09, FRI09);
      expect(row.holders.map((h) => [h.contactId, h.start, h.end])).toEqual([[A, iso(THU09), iso(FRI09)]]);
    });
  });

  describe('decline', () => {
    it('the receiver declines with a note: 200 DECLINED, not applied and not in shifts, one override.decline audit; accepting afterwards is 409 OVERRIDE_NOT_PENDING (DECLINED)', async () => {
      await open();
      const o = await mk(OPER);
      const r = await decline(JUNHO, o.id, 'on a trip');
      expect([r.status, body(r).status]).toEqual([200, 'DECLINED']);
      expect(await audits('override.decline')).toHaveLength(1);
      expect((await shifts(THU09, FRI09))[0]!.overrides).toEqual([]);
      w.setNow(plus(THU09, HOUR));
      expect(await holders()).toEqual(all(A));
      const a = await frozen(() => accept(JUNHO, o.id));
      expect([a.status, err(a).code, err(a).details.status]).toEqual([409, 'OVERRIDE_NOT_PENDING', 'DECLINED']);
    });

    it('declining an ACCEPTED request is 409 OVERRIDE_NOT_PENDING (ACCEPTED) and changes nothing', async () => {
      await open();
      const o = await mk(OPER);
      expect((await accept(JUNHO, o.id)).status).toBe(200);
      const r = await frozen(() => decline(JUNHO, o.id));
      expect([r.status, err(r).code, err(r).details.status]).toEqual([409, 'OVERRIDE_NOT_PENDING', 'ACCEPTED']);
    });
  });

  // ---------------------------------------------------------------- roles and parties
  describe('roles and parties', () => {
    it('VIEWER: request, accept and decline are 403 ROLE_REQUIRED (role OPERATOR) even when the viewer is the receiver; nothing changes', async () => {
      await open();
      const o = await mk(ADMIN, coverBody({ toContactId: 'ct_view' }));
      const before = await snap();
      for (const r of [await post(VIEW, coverBody()), await accept(VIEW, o.id), await decline(VIEW, o.id)]) {
        expect([r.status, err(r).code, err(r).details.role]).toEqual([403, 'ROLE_REQUIRED', 'OPERATOR']);
      }
      expect(await snap()).toBe(before);
    });

    it('an OPERATOR who is not the receiver gets 403 NOT_PARTY on accept and decline; ADMIN (full scope) may answer another person\'s request: 200', async () => {
      await open();
      const o = await mk(OPER);
      for (const r of [await frozen(() => accept(OPER, o.id)), await frozen(() => decline(OPER, o.id))]) expect([r.status, err(r).code]).toEqual([403, 'NOT_PARTY']);
      const a = await accept(ADMIN, o.id);
      expect([a.status, body(a).status]).toEqual([200, 'ACCEPTED']);
      await open();
      const o2 = await mk(OPER);
      const d = await decline(ADMIN, o2.id);
      expect([d.status, body(d).status]).toEqual([200, 'DECLINED']);
    });

    it('OPER asking for a range whose holder is not Haeun is 403 NOT_PARTY; ADMIN sends the same body: 201 and from is the holder; an OPERATOR without a contact gets 403 NOT_PARTY even for a broken body', async () => {
      await open();
      const wed = coverBody({ startAt: iso(WED09), endAt: iso(THU09) });
      const r = await frozen(() => post(OPER, wed));
      expect([r.status, err(r).code]).toEqual([403, 'NOT_PARTY']);
      const ok = await post(ADMIN, wed);
      expect(ok.status).toBe(201);
      expect(body(ok).from.contactId).toBe(C);
      for (const b of [{}, undefined, { kind: 'NOPE' }, coverBody()]) {
        const n = await frozen(() => post(NOLINK, b));
        expect([n.status, err(n).code]).toEqual([403, 'NOT_PARTY']);
      }
    });

    it('the person on shift because of a Leave (an INTERNAL replacement who is not a member) may ask for that range: 201 with from = the replacement', async () => {
      await open((s) => { s.leaves.push({ contactId: A, replacementId: 'ct_rep', startDate: '2026-11-12', endDate: '2026-11-13' } as never); });
      const r = await post(REP, coverBody());
      expect(r.status).toBe(201);
      expect(body(r).from.contactId).toBe('ct_rep');
    });

    it('a narrowed ADMIN (customerIds [cus_mirae]) on an MSP rotation: request is 403 FORBIDDEN even with an empty body, as a member and on her own shift; accept and decline of a request that is not hers too; as the receiver accept is 200', async () => {
      await open();
      const o = await mk(OPER);
      const narrow = nList('ADMIN'); // usr_minjae = ct_minjae
      for (const b of [{}, coverBody({ startAt: iso(WED09), endAt: iso(THU09) })]) {
        const r = await frozen(() => post(narrow, b));
        expect([r.status, err(r).code]).toEqual([403, 'FORBIDDEN']);
      }
      for (const r of [await frozen(() => accept(narrow, o.id)), await frozen(() => decline(narrow, o.id))]) expect([r.status, err(r).code]).toEqual([403, 'FORBIDDEN']);
      const mine = await mk(OPER, coverBody({ toContactId: C }));
      const ok = await accept(narrow, mine.id);
      expect([ok.status, body(ok).status]).toEqual([200, 'ACCEPTED']);
    });

    it('a narrowed VIEWER answering a request that is not hers is FORBIDDEN (not ROLE_REQUIRED); a full-scope VIEWER gets ROLE_REQUIRED', async () => {
      await open();
      const o = await mk(OPER);
      const n = await frozen(() => accept(nList('VIEWER'), o.id));
      expect([n.status, err(n).code]).toEqual([403, 'FORBIDDEN']);
      const f = await frozen(() => accept(VIEW, o.id));
      expect([f.status, err(f).code]).toEqual([403, 'ROLE_REQUIRED']);
    });
  });

  describe('tenancy: the one 404', () => {
    it('a portal user (stored role ADMIN) gets the same 404 bytes as for an id that does not exist on all three paths, and nothing is written', async () => {
      await open();
      const o = await mk(OPER);
      const before = await snap();
      const pairs: Array<[ApiResponse, ApiResponse]> = [
        [await post(PORTAL, coverBody()), await post(PORTAL, coverBody(), 'rot_missing')],
        [await accept(PORTAL, o.id), await accept(PORTAL, 'ov_missing')],
        [await decline(PORTAL, o.id), await decline(PORTAL, 'ov_missing')],
      ];
      for (const [real, missing] of pairs) {
        expect(real.status).toBe(404);
        expect(strip(real)).toBe(strip(missing));
      }
      expect(await snap()).toBe(before);
    });

    it('staff who are not customer-wide get the same 404 as for a missing id on a CUSTOMER rotation: request, accept and decline', async () => {
      await open();
      const hb = { kind: 'COVER', startAt: iso(MON16), endAt: iso(MON23), toContactId: 'ct_dohyun' };
      const o = await mk(ADMIN, hb, 'rot_hanbit');
      const narrow = nSub('OPERATOR', 'cus_hanbit', 'prj_shop');
      const before = await snap();
      const missingRot = await post(narrow, hb, 'rot_missing');
      const r1 = await post(narrow, hb, 'rot_hanbit');
      expect(r1.status).toBe(404);
      expect(strip(r1)).toBe(strip(missingRot));
      const missingOv = await accept(narrow, 'ov_missing', 'rot_hanbit');
      const r2 = await accept(narrow, o.id, 'rot_hanbit');
      const r3 = await decline(narrow, o.id, undefined, 'rot_hanbit');
      expect(r2.status).toBe(404);
      expect(strip(r2)).toBe(strip(missingOv));
      expect(strip(r3)).toBe(strip(await decline(narrow, 'ov_missing', undefined, 'rot_hanbit')));
      expect(await snap()).toBe(before);
    });

    it('the second row of a SWAP (its pair) is not addressable: accepting by its id is 404', async () => {
      await open();
      await mk(OPER, swapBody());
      const side = (await w.fx.overrideRows!()).find((r) => r.pairId);
      expect(side).toBeTruthy();
      const r = await frozen(() => accept(JUNHO, side!.id));
      expect(r.status).toBe(404);
    });

    it('a terminated customer: request, accept and decline on its CUSTOMER rotation are 409 CUSTOMER_TERMINATED and write nothing', async () => {
      await open();
      const hb = { kind: 'COVER', startAt: iso(MON16), endAt: iso(MON23), toContactId: 'ct_dohyun' };
      const o = await mk(ADMIN, hb, 'rot_hanbit');
      await w.fx.setCustomerStatus('cus_hanbit', 'TERMINATED');
      for (const r of [await frozen(() => post(ADMIN, hb, 'rot_hanbit')), await frozen(() => accept(ADMIN, o.id, 'rot_hanbit')), await frozen(() => decline(ADMIN, o.id, undefined, 'rot_hanbit'))]) {
        expect([r.status, err(r).code]).toEqual([409, 'CUSTOMER_TERMINATED']);
      }
    });
  });

  // ---------------------------------------------------------------- body validation
  describe('body validation: 400 VALIDATION_FAILED with the field, no row added', () => {
    const cases: Array<[string, Record<string, unknown>, string[]]> = [
      ['kind missing', { kind: undefined }, ['kind']],
      ['kind with a wrong value', { kind: 'TRADE' }, ['kind']],
      ['startAt not ISO', { startAt: 'Thursday' }, ['startAt']],
      ['endAt not ISO', { endAt: '12/13/2026' }, ['endAt']],
      ['startAt equal to endAt', { endAt: iso(THU09) }, ['startAt', 'endAt']],
      ['startAt after endAt', { startAt: iso(FRI09), endAt: iso(THU09) }, ['startAt', 'endAt']],
      ['endAt not after now', { startAt: iso(TUE09), endAt: iso(TUE12) }, ['endAt']],
      ['endAt more than 62 days ahead', { endAt: iso(plus(TUE12, 62 * DAY + 1)) }, ['endAt']],
      ['unknown key', { shout: true }, ['shout']],
      ['fromContactId in the body', { fromContactId: A }, ['fromContactId']],
      ['toContactId inactive', { toContactId: 'ct_off' }, ['toContactId']],
      ['toContactId a customer contact on an MSP rotation', { toContactId: 'ct_yuna' }, ['toContactId']],
      ['toContactId is the holder herself', { toContactId: A }, ['toContactId']],
      ['SWAP without a second range', { kind: 'SWAP' }, ['swapStartAt', 'swapEndAt']],
      ['SWAP whose second range overlaps the first', { kind: 'SWAP', swapStartAt: iso(plus(THU09, 12 * HOUR)), swapEndAt: iso(plus(FRI09, 12 * HOUR)) }, ['swapStartAt', 'swapEndAt']],
      ['reason of 501 characters', { reason: 'x'.repeat(501) }, ['reason']],
    ];
    it.each(cases)('%s', async (_name, patch, fields) => {
      await open();
      const b = Object.fromEntries(Object.entries({ ...coverBody(), ...patch }).filter(([, v]) => v !== undefined));
      const r = await frozen(() => post(ADMIN, b));
      expect([r.status, err(r).code]).toEqual([400, 'VALIDATION_FAILED']);
      expect(fields.some((f) => hasField(r, f)), JSON.stringify(err(r).details)).toBe(true);
    });
  });

  // ---------------------------------------------------------------- swap
  describe('SWAP', () => {
    it('OPER swaps her Thursday with Junho\'s Friday: 201, both rows show the same PENDING id; after Junho accepts, Junho holds Thursday and Haeun Friday on /oncall/now, paging-path and /rotations', async () => {
      await open();
      const o = await mk(OPER, swapBody());
      expect(o.kind).toBe('SWAP');
      const rows = await shifts(THU09, SAT09);
      for (const row of rows.slice(0, 2)) expect(row.overrides.map((x) => [x.id, x.status])).toEqual([[o.id, 'PENDING']]);
      expect((await accept(JUNHO, o.id)).status).toBe(200);
      w.setNow(plus(THU09, HOUR));
      expect(await holders()).toEqual(all(B));
      expect((await rotation()).onShift.until).toBe(iso(FRI09));
      w.setNow(plus(FRI09, HOUR));
      expect(await holders()).toEqual(all(A));
    });

    it('accept re-checks the holders: after Junho got a Leave over Friday the accept is 409 SHIFT_CHANGED (range SWAP); after Haeun got one over Thursday it is SHIFT_CHANGED (range PRIMARY); the row stays PENDING and nothing is audited', async () => {
      await open();
      const o = await mk(OPER, swapBody());
      await w.fx.addLeave!({ contactId: B, replacementId: C, startDate: '2026-11-13', endDate: '2026-11-14' });
      const r = await frozen(() => accept(JUNHO, o.id));
      expect([r.status, err(r).code, err(r).details.range]).toEqual([409, 'SHIFT_CHANGED', 'SWAP']);
      expect((await rowOf(o.id)).status).toBe('PENDING');
      expect(await audits('override.accept')).toHaveLength(0);
      await open();
      const o2 = await mk(OPER, swapBody());
      await w.fx.addLeave!({ contactId: A, replacementId: C, startDate: '2026-11-12', endDate: '2026-11-13' });
      const r2 = await frozen(() => accept(JUNHO, o2.id));
      expect([r2.status, err(r2).code, err(r2).details.range]).toEqual([409, 'SHIFT_CHANGED', 'PRIMARY']);
      expect((await rowOf(o2.id)).status).toBe('PENDING');
      expect(await audits('override.accept')).toHaveLength(0);
    });
  });

  describe('SWAP with a missing pair row', () => {
    it('the pair row is gone (deleted directly): accept is 409 SHIFT_CHANGED (range SWAP), never a one-way COVER; the row stays PENDING and nothing is audited; decline is 200 DECLINED', async () => {
      await open();
      const o = await mk(OPER, swapBody());
      await w.fx.deleteOverridePair!(o.id);
      const r = await frozen(() => accept(JUNHO, o.id));
      expect([r.status, err(r).code, err(r).details.range]).toEqual([409, 'SHIFT_CHANGED', 'SWAP']);
      expect((await rowOf(o.id)).status).toBe('PENDING');
      expect(await audits('override.accept')).toHaveLength(0);
      const d = await decline(JUNHO, o.id);
      expect([d.status, body(d).status]).toEqual([200, 'DECLINED']);
    });
  });

  // ---------------------------------------------------------------- overlap
  describe('overlap', () => {
    it('two PENDING requests for one range with different receivers: the first accept is 200, the second is 409 OVERRIDE_OVERLAP naming the first (not SHIFT_CHANGED) and stays PENDING', async () => {
      await open();
      const p1 = await mk(OPER, coverBody({ toContactId: B }));
      const p2 = await mk(OPER, coverBody({ toContactId: C }));
      expect((await accept(JUNHO, p1.id)).status).toBe(200);
      const r = await frozen(() => accept(ADMIN, p2.id)); // usr_minjae is ct_minjae
      expect([r.status, err(r).code, err(r).details.overrideId]).toEqual([409, 'OVERRIDE_OVERLAP', p1.id]);
      expect((await rowOf(p2.id)).status).toBe('PENDING');
    });

    it('a new COVER over an ACCEPTED range is 409 OVERRIDE_OVERLAP from the current holder (Junho) and from ADMIN', async () => {
      await open();
      const p = await mk(OPER);
      expect((await accept(JUNHO, p.id)).status).toBe(200);
      const again = coverBody({ toContactId: C });
      for (const who of [JUNHO, ADMIN]) {
        const r = await frozen(() => post(who, again));
        expect([r.status, err(r).code], who.userId).toEqual([409, 'OVERRIDE_OVERLAP']);
      }
    });

    it('PENDING requests alone do not block a new one, and neither does a RotationPin', async () => {
      await open();
      await mk(OPER);
      expect((await post(OPER, coverBody({ toContactId: C }))).status).toBe(201);
      await open((s) => { ((s as unknown as { rotationPins?: Array<Record<string, unknown>> }).rotationPins ??= []).push({ id: 'pin_thu', rotationId: 'rot_abc', contactId: A, startAt: THU09, endAt: FRI09 }); });
      expect((await post(OPER, coverBody())).status).toBe(201);
    });
  });

  // ---------------------------------------------------------------- contact delete
  describe('DELETE /contacts/{id} and the person a request was asked of', () => {
    const withX = (s: MemoryApiStore): void => {
      addContact(s, 'ct_x', 'Xavier Cho');
      s.rotations.get('rot_abc')!.members.push({ contactId: 'ct_x', order: 3 } as never); // Mon A, Tue B, Wed C, Thu X
    };
    const removeX = async (): Promise<void> => {
      const b = { members: [A, B, C] };
      const p = await w.call(ADMIN, 'POST', '/rotations/rot_abc/preview', { body: b });
      expect(p.status).toBe(200);
      const r = await w.call(ADMIN, 'PATCH', '/rotations/rot_abc', { body: { ...b, previewHash: body(p).previewHash }, headers: im(0) });
      expect(r.status).toBe(200);
    };

    it('X is only the fromContactId of a DECLINED request (no user, no member, no leave, no pin, no step): DELETE is 409 IN_USE and Contact and Override stay; without the request the same delete is 200', async () => {
      await open(withX);
      const o = await mk(ADMIN, coverBody());
      expect(o.from.contactId).toBe('ct_x');
      expect((await decline(JUNHO, o.id)).status).toBe(200);
      await removeX();
      expect((await w.fx.rotationPins!('rot_abc')).filter((p) => p.contactId === 'ct_x')).toEqual([]);
      expect(((await rotation()).members as Array<{ contactId: string }>).map((m) => m.contactId)).not.toContain('ct_x');
      const rows = await w.fx.overrideRows!();
      expect(rows.map((r) => [r.contactId, r.fromContactId])).toEqual([[B, 'ct_x']]);
      const before = await snap();
      const r = await w.call(ADMIN, 'DELETE', '/contacts/ct_x');
      expect([r.status, err(r).code]).toEqual([409, 'IN_USE']);
      expect(await w.fx.repo.getContact('ct_x')).not.toBeNull();
      expect(await snap()).toBe(before);

      await open(withX);
      await removeX();
      const ok = await w.call(ADMIN, 'DELETE', '/contacts/ct_x');
      expect(ok.status).toBe(200);
      expect(await w.fx.repo.getContact('ct_x')).toBeNull();
    });
  });

  // ---------------------------------------------------------------- review blockers: each test fails when the check it names is removed
  describe('checks that only one branch of the code makes', () => {
    const deactivate = async (contactId: string): Promise<void> => {
      const r = await w.call(ADMIN, 'PATCH', `/contacts/${contactId}`, { body: { active: false } });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    };

    it('accept re-checks the person asked: Junho deactivated while the request is PENDING, so accept is 403 NOT_PARTY for Junho and 400 on toContactId for ADMIN, and nothing changes; decline still works', async () => {
      await open();
      const o = await mk(OPER);
      await deactivate(B);
      // Junho's own Contact is inactive: he is no party any more (403 NOT_PARTY); ADMIN still gets the 400 about the person asked
      const asJunho = await frozen(() => accept(JUNHO, o.id));
      expect([asJunho.status, err(asJunho).code]).toEqual([403, 'NOT_PARTY']);
      const asAdmin = await frozen(() => accept(ADMIN, o.id));
      expect([asAdmin.status, err(asAdmin).code]).toEqual([400, 'VALIDATION_FAILED']);
      expect(hasField(asAdmin, 'toContactId')).toBe(true);
      expect((await rowOf(o.id)).status).toBe('PENDING');
      expect(await audits('override.accept')).toHaveLength(0);
      expect((await decline(ADMIN, o.id)).status).toBe(200);
    });

    it('accept of a SWAP re-checks the person who asked too: Haeun deactivated, Junho\'s accept is 400 and both rows stay PENDING', async () => {
      await open();
      const o = await mk(OPER, swapBody());
      await deactivate(A);
      const r = await frozen(() => accept(JUNHO, o.id));
      expect([r.status, err(r).code]).toEqual([400, 'VALIDATION_FAILED']);
      expect((await w.fx.overrideRows!()).map((x) => x.status)).toEqual(['PENDING', 'PENDING']);
    });

    it('SWAP whose second range is held by somebody else than the person asked: 400 on swapStartAt only, no row', async () => {
      await open();
      const r = await frozen(() => post(OPER, swapBody({ swapStartAt: iso(SAT09), swapEndAt: iso(plus(SAT09, DAY)) }))); // Saturday is Minjae's, the person asked is Junho
      expect([r.status, err(r).code]).toEqual([400, 'VALIDATION_FAILED']);
      expect(fieldsOf(r)).toEqual(['swapStartAt']);
    });

    it('SWAP whose two ranges overlap: 400 names both swapStartAt and swapEndAt (the overlap check, not the holder check)', async () => {
      await open();
      const r = await frozen(() => post(OPER, swapBody({ swapStartAt: iso(plus(THU09, 12 * HOUR)), swapEndAt: iso(plus(FRI09, 12 * HOUR)) })));
      expect([r.status, err(r).code]).toEqual([400, 'VALIDATION_FAILED']);
      expect(hasField(r, 'swapStartAt')).toBe(true);
      expect(hasField(r, 'swapEndAt')).toBe(true);
    });

    it('create: the SECOND range of a SWAP over an ACCEPTED request is 409 OVERRIDE_OVERLAP naming it (not a 400 about who is on shift)', async () => {
      await open();
      const fri = await mk(JUNHO, coverBody({ startAt: iso(FRI09), endAt: iso(SAT09), toContactId: C })); // Junho holds Friday; Minjae takes it
      expect((await accept(ADMIN, fri.id)).status).toBe(200);
      const r = await frozen(() => post(OPER, swapBody())); // Thursday (Haeun) for Friday (asked: Junho)
      expect([r.status, err(r).code, err(r).details.overrideId]).toEqual([409, 'OVERRIDE_OVERLAP', fri.id]);
    });

    it('accept: the SECOND range of a SWAP over a request accepted meanwhile is 409 OVERRIDE_OVERLAP naming it (not SHIFT_CHANGED), and both rows stay PENDING', async () => {
      await open();
      const swap = await mk(OPER, swapBody());
      const fri = await mk(JUNHO, coverBody({ startAt: iso(FRI09), endAt: iso(SAT09), toContactId: C }));
      expect((await accept(ADMIN, fri.id)).status).toBe(200);
      const r = await frozen(() => accept(JUNHO, swap.id));
      expect([r.status, err(r).code, err(r).details.overrideId]).toEqual([409, 'OVERRIDE_OVERLAP', fri.id]);
      expect((await rowOf(swap.id)).status).toBe('PENDING');
    });
  });

  describe('failed requests write nothing', () => {
    it('a 4xx on any of the three paths leaves the row counts (Override and AuditLog included) and the target row alone', async () => {
      await open();
      const o = await mk(OPER);
      const attempts: Array<() => Promise<ApiResponse>> = [
        () => post(VIEW, coverBody()), () => post(OPER, coverBody({ kind: 'X' })), () => post(PORTAL, coverBody()), () => post(ADMIN, coverBody(), 'rot_missing'),
        () => accept(OPER, o.id), () => decline(OPER, o.id), () => accept(VIEW, o.id), () => accept(JUNHO, 'ov_missing'), () => decline(JUNHO, 'ov_missing'), () => accept(PORTAL, o.id),
      ];
      for (const fn of attempts) {
        const r = await frozen(fn);
        expect(r.status).toBeGreaterThanOrEqual(400);
        expect(r.status).toBeLessThan(500);
      }
    });
  });
}
