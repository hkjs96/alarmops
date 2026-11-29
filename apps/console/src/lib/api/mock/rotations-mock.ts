/**
 * Mock of API-CONTRACT §8.3 `/rotations` writes and reads (D-28, D-41, D-64). packages/api/src/rotationsApi.ts is the reference for the
 * order of the checks, and the plan of a change is the one the server uses (@alarmops/core planRotationChange and rotationPreviewHash),
 * so a preview here and a save here compute the same thing.
 *
 * `paging.rotations` is the one truth: GET /rotations, `rotations[]` of GET /oncall/now, the shifts, the usage and every write here
 * read and change that array (and `paging.rotationPlans` for the shift grid and the pins of a rotation that was written).
 *
 * Cover and swap requests (`/rotations/{id}/overrides…`, D-41 exception) follow the order of the checks of packages/api overridesApi.ts:
 * portal 404 → no such rotation or request 404 → VIEWER 403 ROLE_REQUIRED → not ADMIN and no linked person 403 NOT_PARTY → body 400 VALIDATION_FAILED
 * fields[] → 409 OVERRIDE_OVERLAP → party / on-shift check (403 NOT_PARTY, 400) → insert. Accept: 409 OVERRIDE_NOT_PENDING → SHIFT_CHANGED →
 * OVERRIDE_OVERLAP → SHIFT_CHANGED (the shift is not the requester's any more) → 400 toContactId. `paging.rotationHooks[id].force` makes a
 * write answer a refusal the data cannot reach by itself.
 *
 * Roles: reads for every staff member (a portal user gets 404), rotation writes ADMIN (403 ROLE_REQUIRED). A 503 BUSY is answered by
 * `store.busyWrites` (any write) or `paging.rotationHooks[id].busyWrites` (PATCH of that rotation); the call is sent once more inside
 * the mock (withBusyRetry, retryAfterSec 0), like client.ts does for the real API.
 */
import { applyLeave, baseSegmentAt, handoverOf, holderSegments, kstDate, latestHandover, overrideStatusAt, planRotationChange, rotationPreviewHash, SHIFT_LEN_MS, type Handover, type Override, type Rotation, type RotationPlan } from "@alarmops/core";
import { ApiError, withBusyRetry, type ConsoleApi } from "../client";
import type { OverrideRequestInput, OverrideResult, Role, RotationHandover, RotationPreview, RotationShifts, RotationSummary, RotationUsage } from "../types";
import type { FxPaging } from "./paging-fixtures";
import type { FxCustomer } from "./scope-fixtures";

export const ROTATION_NAME_MAX = 80;
export const ROTATION_MEMBERS_MAX = 50;
const DAY_MS = 86_400_000;
const RANK: Record<Role, number> = { VIEWER: 0, OPERATOR: 1, ADMIN: 2 };

type RotationsApi = Pick<ConsoleApi, "getRotationShifts" | "requestOverride" | "acceptOverride" | "declineOverride" | "getRotationUsage" | "createRotation" | "previewRotation" | "saveRotation" | "deleteRotation">;

/** `busyWrites`: the next N writes of any rotation answer 503 BUSY (a test sets it); `seq` numbers new rotations */
export interface RotationsStore { busyWrites: number; seq: number }
export const createRotationsStore = (): RotationsStore => ({ busyWrites: 0, seq: 0 });

interface Ctx {
  store: RotationsStore;
  customers: FxCustomer[];
  paging: FxPaging;
  terminated: () => Set<string>;
  statusOf: (customerId: string) => string;
  me: { id?: string; contactId?: string; name: string; role: Role; kind?: "INTERNAL" | "CUSTOMER" };
  now: () => string;
  clock: () => number;
  err: (status: number, code: string, message: string, details?: Record<string, unknown>) => ApiError;
}

const iso = (d: Date): string => d.toISOString().replace(".000Z", "Z");
const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((m, i) => b[i] === m);

export function createRotationsApi(x: Ctx): RotationsApi {
  const { paging } = x;
  const invalid = (message: string, field: string) => x.err(400, "VALIDATION_FAILED", message, { fields: [{ field, message }] });
  const notFound = () => x.err(404, "NOT_FOUND", "Not found.");
  const portalGate = () => { if (x.me.kind === "CUSTOMER") throw notFound(); };
  const needAdmin = () => { if (RANK[x.me.role] < RANK.ADMIN) throw x.err(403, "ROLE_REQUIRED", "This action needs the ADMIN role.", { role: "ADMIN" }); };
  const busyError = () => x.err(503, "BUSY", "The system was busy with another change. Send the same request again.", { retryAfterSec: 0 });
  const busy = (patchOf?: string) => {
    if (x.store.busyWrites > 0) { x.store.busyWrites -= 1; throw busyError(); }
    const hook = patchOf ? paging.rotationHooks[patchOf] : undefined;
    if (hook?.busyWrites && hook.busyWrites > 0) { hook.busyWrites -= 1; throw busyError(); }
  };
  const nameOf = (id: string | null | undefined): string | null => (id ? paging.contacts[id]?.name ?? id : null);
  const staffIds = (): Set<string> => new Set(Object.values(paging.contacts).filter((c) => c.kind === "STAFF" && c.active !== false).map((c) => c.id));
  const nowDate = () => new Date(x.clock());
  const isAdmin = (): boolean => RANK[x.me.role] >= RANK.ADMIN;

  const find = (id: string): RotationSummary => {
    const r = paging.rotations.find((k) => k.id === id);
    if (!r) throw notFound();
    return r;
  };
  const handoverOfRot = (r: RotationSummary): Handover => ({ minute: r.handover.minute, ...(r.cadence === "WEEKLY" ? { dow: r.handover.dow ?? 0 } : {}) });
  /** the shift grid and pins of a rotation: what was written, else the grid that has the first member on shift since the latest handover */
  function gridOf(r: RotationSummary) {
    const stored = paging.rotationPlans[r.id];
    const anchorAt = stored ? new Date(stored.anchorAt) : latestHandover(r.cadence, handoverOfRot(r), nowDate());
    const pins = (stored?.pins ?? []).map((p) => ({ contactId: p.contactId, startAt: new Date(p.startAt), endAt: new Date(p.endAt), reason: p.reason }));
    return { anchorAt, pins };
  }
  const coreOf = (r: RotationSummary, withPins = true) => {
    const g = gridOf(r);
    return { cadence: r.cadence, anchorAt: g.anchorAt, members: r.members.map((m, order) => ({ contactId: m.contactId, order })), pins: withPins ? g.pins : [] };
  };
  const overridesOf = (r: RotationSummary) => paging.rotationOverrides.filter((o) => o.rotationId === r.id);

  /** onShift and next, the way the server answers them: the holder now, until the holder first changes (at most 62 days), and who then */
  function refreshShift(r: RotationSummary): void {
    const core = coreOf(r);
    const now = nowDate();
    const seg = baseSegmentAt(core, now);
    if (!seg.contactId) { r.onShift = null; r.next = null; return; }
    const limit = new Date(now.getTime() + 62 * DAY_MS);
    let until = seg.end;
    while (until < limit && baseSegmentAt(core, until).contactId === seg.contactId) until = baseSegmentAt(core, until).end;
    if (until > limit) until = limit;
    r.onShift = { contactId: seg.contactId, name: nameOf(seg.contactId)!, until: iso(until), channels: structuredClone(paging.contacts[seg.contactId]?.channels ?? {}) };
    r.next = nameOf(baseSegmentAt(core, until).contactId);
  }

  // ---- usage: the call orders (and PROJECT / SERVICE overrides) that name the rotation, terminated customers too
  function usageOf(r: RotationSummary): RotationUsage {
    const customers = x.customers.flatMap((c) => {
      if (r.scope === "CUSTOMER" && c.id !== r.customerId) return [];
      const cp = paging.byCustomer[c.id];
      if (!cp) return [];
      const steps = [...(cp.config ? [cp.config] : []), ...cp.overrides].flatMap((cfg) =>
        cfg.steps.flatMap((s, n) => (s.targetType === "ROTATION" && s.targetId === r.id
          ? [{ pagingConfigId: cfg.id, level: cfg.scopeType as "CUSTOMER" | "PROJECT" | "SERVICE", scopeId: cfg.scopeId, stepIndex: n + 1, shared: r.scope === "MSP" }] : [])));
      return steps.length ? [{ id: c.id, name: c.name, slug: c.slug, status: x.statusOf(c.id), steps }] : [];
    });
    customers.sort((a, b) => a.name.localeCompare(b.name) || byId(a.id, b.id));
    return { rotationId: r.id, customers };
  }
  /** who a change reaches: the usage customers that are not terminated */
  const liveCustomers = (r: RotationSummary) => usageOf(r).customers.filter((c) => !x.terminated().has(c.id)).map((c) => ({ id: c.id, name: c.name }));

  // ---- input
  function readName(v: unknown): string {
    const name = typeof v === "string" ? v.trim() : "";
    if (!name || name.length > ROTATION_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) throw invalid(`name is required (at most ${ROTATION_NAME_MAX} characters).`, "name");
    return name;
  }
  function readMembers(list: unknown, allowed: ReadonlySet<string> = new Set()): string[] {
    // a hole in the list (an undefined, as a swap of 2nd and 3rd place in a two-person list leaves) is not a person: it is dropped
    const v = Array.isArray(list) ? list.filter((i) => i !== undefined) : list;
    if (!Array.isArray(v) || v.length < 1 || v.length > ROTATION_MEMBERS_MAX) throw invalid(`members must be a list of 1-${ROTATION_MEMBERS_MAX} staff contact ids.`, "members");
    if (new Set(v).size !== v.length) throw invalid("members must not repeat a person.", "members");
    const staff = staffIds();
    if (v.some((i) => typeof i !== "string" || !(staff.has(i) || allowed.has(i)))) throw invalid("members must be active MSP staff.", "members");
    return v as string[];
  }
  function readHandover(v: unknown, cadence: "DAILY" | "WEEKLY"): RotationHandover {
    const o = (v ?? {}) as Record<string, unknown>;
    if (typeof v !== "object" || v === null || Array.isArray(v) || Object.keys(o).some((k) => k !== "minute" && k !== "dow")) throw invalid("handover is { minute, dow? }.", "handover");
    const { minute, dow } = o;
    if (typeof minute !== "number" || !Number.isInteger(minute) || minute < 0 || minute > 1439) throw invalid("handover.minute is 0-1439.", "handover");
    if (cadence === "DAILY" && dow !== undefined) throw invalid("A daily rotation has no weekday.", "handover");
    if (cadence === "WEEKLY" && (typeof dow !== "number" || !Number.isInteger(dow) || dow < 0 || dow > 6)) throw invalid("A weekly rotation needs handover.dow 0-6.", "handover");
    return cadence === "WEEKLY" ? { minute, dow: dow as number } : { minute };
  }
  /** keys the body may carry; anything else, and a cadence that is not the stored one, is 400 */
  function readChange(r: RotationSummary, body: unknown, extra: string[]): { name?: string; members?: string[]; handover?: RotationHandover } {
    if (body === null || typeof body !== "object" || Array.isArray(body)) throw invalid("Body must be a JSON object.", "body");
    const o = body as Record<string, unknown>;
    const bad = Object.keys(o).filter((k) => o[k] !== undefined && !["name", "members", "handover", "cadence", ...extra].includes(k));
    if (bad.length) throw x.err(400, "VALIDATION_FAILED", "Not accepted here.", { fields: bad.map((field) => ({ field, message: "Not accepted here." })) });
    if (o.cadence !== undefined && o.cadence !== r.cadence) throw invalid("The cadence cannot change. Create a new rotation instead.", "cadence");
    if (o.name === undefined && o.members === undefined && o.handover === undefined) throw invalid("name, members or handover is required.", "members");
    return {
      ...(o.name !== undefined ? { name: readName(o.name) } : {}),
      ...(o.members !== undefined ? { members: readMembers(o.members, new Set(r.members.map((m) => m.contactId))) } : {}),
      ...(o.handover !== undefined ? { handover: readHandover(o.handover, r.cadence) } : {}),
    };
  }
  const nameTaken = (r: { scope: "MSP" | "CUSTOMER"; customerId?: string }, name: string, exceptId?: string) =>
    paging.rotations.some((k) => k.id !== exceptId && k.scope === r.scope && (k.customerId ?? null) === (r.customerId ?? null) && k.name === name);

  // ---- the plan of a change and its hash (a preview and the save use the same function)
  function planOf(r: RotationSummary, c: { name?: string; members?: string[]; handover?: RotationHandover }) {
    const members = c.members ?? r.members.map((m) => m.contactId);
    const g = gridOf(r);
    const plan: RotationPlan = planRotationChange({
      rotation: { cadence: r.cadence, anchorAt: g.anchorAt, members: r.members.map((m, order) => ({ contactId: m.contactId, order })) },
      pins: g.pins, overrides: overridesOf(r),
      proposal: { ...(c.members ? { members: c.members } : {}), ...(c.handover ? { handover: { minute: c.handover.minute, ...(c.handover.dow !== undefined ? { dow: c.handover.dow } : {}) } } : {}) },
      now: nowDate(),
    });
    const customers = liveCustomers(r);
    const handover: Handover = c.handover ?? handoverOfRot(r);
    const previewHash = rotationPreviewHash({
      rotationId: r.id, version: r.version, proposal: { name: c.name ?? r.name, members, handover }, plan, customerIds: customers.map((k) => k.id),
    });
    return { plan, customers, previewHash, members };
  }

  /** the shift now ends here: a request for cover or swap that comes in after the first preview sits on the shift after it */
  function afterFirstPreview(r: RotationSummary): void {
    const hook = paging.rotationHooks[r.id];
    const spec = hook?.afterFirstPreview;
    if (!hook || !spec) return;
    delete hook.afterFirstPreview;
    const seg = baseSegmentAt(coreOf(r), nowDate());
    paging.rotationOverrides.push({ rotationId: r.id, contactId: spec.contactId, startAt: seg.end, endAt: new Date(seg.end.getTime() + SHIFT_LEN_MS[r.cadence]), status: spec.status, kind: spec.kind });
  }

  // ---- cover and swap requests
  const hook = (r: RotationSummary) => paging.rotationHooks[r.id];
  /** a refusal the data cannot reach by itself (a hook of the e2e fixture) */
  const forced = (r: RotationSummary, what: "FORBIDDEN") => { if (hook(r)?.force?.[what]) throw x.err(403, "FORBIDDEN", "You don't have access to change this rotation."); };
  /** `force.NOT_PARTY`: the caller is not a party, whatever the data says */
  const forcedNotParty = (r: RotationSummary) => { if (hook(r)?.force?.NOT_PARTY) throw x.err(403, "NOT_PARTY", "Only the person on shift (or an admin) can ask, and only the person asked (or an admin) can answer."); };
  /** `force.BUSY`: the next N cover and swap writes of this rotation answer 503 BUSY (2 = the one retry fails too) */
  const forcedBusy = (r: RotationSummary) => { const f = hook(r)?.force; if (f?.BUSY && f.BUSY > 0) { f.BUSY -= 1; throw busyError(); } };
  /** `force.NOT_PENDING`: once, the request that is answered was just closed by somebody else (the status it is in is the hook's value) */
  const forcedNotPending = (r: RotationSummary, main: Override) => {
    const f = hook(r)?.force;
    const st = f?.NOT_PENDING;
    if (!f || !st) return;
    delete f.NOT_PENDING;
    for (const k of paging.rotationOverrides.filter((o) => o === main || o.pairId === main.id)) {
      if (st === "EXPIRED") k.expiresAt = new Date(nowDate().getTime() - 1);
      else k.status = st;
    }
  };
  const rotationOf = (r: RotationSummary): Rotation => ({ ...coreOf(r), id: r.id, scope: r.scope, customerId: r.customerId ?? null, name: r.name } as unknown as Rotation);
  /** PENDING that has not run out, and ACCEPTED: what the shifts show (an EXPIRED request is left out) */
  const liveOverrides = (r: RotationSummary): Override[] => overridesOf(r).filter((o) => { const st = overrideStatusAt(o, nowDate()); return st === "PENDING" || st === "ACCEPTED"; });
  const acceptedOf = (r: RotationSummary): Override[] => overridesOf(r).filter((o) => o.status === "ACCEPTED");
  /** VIEWER 403 ROLE_REQUIRED, then not an admin and not the person asked 403 NOT_PARTY */
  const answerGate = (main: Override) => {
    if (RANK[x.me.role] < RANK.OPERATOR) throw x.err(403, "ROLE_REQUIRED", "This action needs the OPERATOR role.", { role: "OPERATOR" });
    if (!isAdmin() && (!x.me.contactId || x.me.contactId !== main.contactId)) throw x.err(403, "NOT_PARTY", "Only the person asked can answer.");
  };
  const CTRL = /[\u0000-\u001f\u007f]/;
  function readOverride(body: unknown): { kind: "COVER" | "SWAP"; startAt: Date; endAt: Date; toContactId: string; swapStartAt?: Date; swapEndAt?: Date; reason?: string } {
    if (body === null || typeof body !== "object" || Array.isArray(body)) throw invalid("Body must be a JSON object.", "body");
    const o = body as OverrideRequestInput & Record<string, unknown>;
    const bad = Object.keys(o).filter((k) => o[k] !== undefined && !["kind", "startAt", "endAt", "toContactId", "swapStartAt", "swapEndAt", "reason"].includes(k));
    if (bad.length) throw x.err(400, "VALIDATION_FAILED", "Not accepted here.", { fields: bad.map((field) => ({ field, message: "Not accepted here." })) });
    const time = (v: unknown, field: string): Date => {
      const t = typeof v === "string" ? Date.parse(v) : NaN;
      if (Number.isNaN(t)) throw invalid(`${field} must be an ISO 8601 time.`, field);
      return new Date(t);
    };
    if (o.kind !== "COVER" && o.kind !== "SWAP") throw invalid("kind is COVER or SWAP.", "kind");
    const startAt = time(o.startAt, "startAt");
    const endAt = time(o.endAt, "endAt");
    const now = x.clock();
    if (!(startAt < endAt)) throw invalid("startAt must be before endAt.", "startAt");
    if (endAt.getTime() <= now) throw invalid("The range is already over.", "endAt");
    if (endAt.getTime() > now + 62 * DAY_MS) throw invalid("endAt is at most 62 days from now.", "endAt");
    if (typeof o.toContactId !== "string" || !staffIds().has(o.toContactId)) throw invalid("toContactId must be an active staff member.", "toContactId");
    if (o.reason !== undefined && (typeof o.reason !== "string" || o.reason.length > 500 || CTRL.test(o.reason))) throw invalid("reason is at most 500 characters, no control characters.", "reason");
    const out = { kind: o.kind, startAt, endAt, toContactId: o.toContactId, ...(o.reason ? { reason: o.reason } : {}) } as ReturnType<typeof readOverride>;
    if (o.kind === "SWAP") {
      if (o.swapStartAt === undefined || o.swapEndAt === undefined) throw invalid("A swap needs the other shift.", "swapStartAt");
      out.swapStartAt = time(o.swapStartAt, "swapStartAt");
      out.swapEndAt = time(o.swapEndAt, "swapEndAt");
      if (!(out.swapStartAt < out.swapEndAt) || out.swapEndAt.getTime() <= now || out.swapEndAt.getTime() > now + 62 * DAY_MS) throw invalid("The other shift is not a valid range.", "swapStartAt");
      if (out.swapStartAt < endAt && startAt < out.swapEndAt) throw invalid("The two shifts must not overlap.", "swapStartAt");
    } else if (o.swapStartAt !== undefined || o.swapEndAt !== undefined) throw invalid("Only a swap has another shift.", "swapStartAt");
    return out;
  }

  const checkVersion = (r: RotationSummary, version: unknown) => {
    if (typeof version !== "number" || !Number.isInteger(version) || version < 0) throw invalid("If-Match with the version is required.", "If-Match");
    if (version !== r.version) throw x.err(409, "VERSION_CONFLICT", "The rotation was updated by someone else.", { currentVersion: r.version });
  };

  return {
    async getRotationShifts(id, q = {}) {
      portalGate();
      const r = find(id);
      const now = nowDate();
      const parse = (v: string | undefined, name: string): Date | null => {
        if (v === undefined) return null;
        const t = Date.parse(v);
        if (Number.isNaN(t)) throw invalid(`${name} must be an ISO 8601 time.`, name);
        return new Date(t);
      };
      const from = parse(q.from, "from") ?? now;
      const to = parse(q.to, "to") ?? new Date(from.getTime() + (r.cadence === "DAILY" ? 8 : 28) * DAY_MS);
      if (from >= to || to.getTime() - from.getTime() > 62 * DAY_MS) throw invalid("from must be before to, at most 62 days apart.", "to");
      const core = coreOf(r);
      const grid = coreOf(r, false);
      const world = { overrides: liveOverrides(r), leaves: paging.rotationLeaves };
      const rows: RotationShifts["rows"] = [];
      for (let t = from; t < to && rows.length < 400;) {
        const seg = baseSegmentAt(core, t);
        const sched = seg.pinned ? baseSegmentAt(grid, t).contactId : null;
        const d0 = kstDate(seg.start);
        const d1 = kstDate(new Date(seg.end.getTime() - 1));
        const leave = seg.contactId ? paging.rotationLeaves.find((l) => !l.cancelledAt && l.contactId === seg.contactId && l.startDate <= d1 && d0 <= l.endDate) : undefined;
        const replacement = leave ? applyLeave(paging.rotationLeaves, seg.contactId!, new Date(Math.max(seg.start.getTime(), Date.parse(`${leave.startDate}T00:00:00+09:00`)))) : null;
        rows.push({
          start: iso(seg.start), end: iso(seg.end), contactId: seg.contactId, name: nameOf(seg.contactId),
          scheduled: sched && sched !== seg.contactId ? { contactId: sched, name: nameOf(sched)! } : null, pinned: seg.pinned,
          overrides: liveOverrides(r).filter((o) => o.startAt < seg.end && seg.start < o.endAt).map((o) => {
            const main = o.pairId ? liveOverrides(r).find((k) => k.id === o.pairId) ?? o : o;
            return {
              id: main.id!, contactId: o.contactId, name: nameOf(o.contactId)!, fromContactId: o.fromContactId ?? null, startAt: iso(o.startAt), endAt: iso(o.endAt),
              kind: o.kind ?? null, status: o.status as "PENDING" | "ACCEPTED", expiresAt: o.expiresAt ? iso(o.expiresAt) : null, side: o.pairId ? "SWAP" as const : "MAIN" as const,
              toContactId: main.contactId, requester: main.fromContactId ? { contactId: main.fromContactId, name: nameOf(main.fromContactId)! } : null,
            };
          }),
          holders: holderSegments(rotationOf(r), world, seg.start, seg.end).map((h) => ({ contactId: h.contactId, name: nameOf(h.contactId), start: iso(h.start), end: iso(h.end) })),
          ...(leave ? { leave: { startDate: leave.startDate, endDate: leave.endDate, replacement: replacement && replacement !== seg.contactId ? { contactId: replacement, name: nameOf(replacement)! } : null } } : {}),
        });
        t = seg.end;
      }
      return structuredClone({ rotationId: r.id, version: r.version, cadence: r.cadence, handover: { ...r.handover }, from: iso(from), to: iso(to), rows });
    },
    async requestOverride(id, body) {
      portalGate();
      const r = find(id);
      return withBusyRetry(async () => {
        forced(r, "FORBIDDEN");
        const me = x.me;
        if (RANK[me.role] < RANK.OPERATOR) throw x.err(403, "ROLE_REQUIRED", "This action needs the OPERATOR role.", { role: "OPERATOR" });
        const admin = isAdmin();
        if (!admin && !me.contactId) throw x.err(403, "NOT_PARTY", "Your sign-in is not linked to a person.");
        forcedNotParty(r);
        forcedBusy(r);
        busy();
        const req = readOverride(body);
        const now = nowDate();
        const eff = (a: Date, b: Date) => ({ a: new Date(Math.max(a.getTime(), now.getTime())), b });
        const first = eff(req.startAt, req.endAt);
        // both ranges of a swap are checked, like the server
        const second0 = req.kind === "SWAP" ? eff(req.swapStartAt!, req.swapEndAt!) : null;
        const clash = acceptedOf(r).find((o) => (o.startAt < first.b && first.a < o.endAt) || (second0 !== null && o.startAt < second0.b && second0.a < o.endAt));
        if (clash || hook(r)?.force?.OVERLAP) throw x.err(409, "OVERRIDE_OVERLAP", "Another accepted request covers part of this time.", clash?.id ? { overrideId: clash.id } : {});
        const world = { overrides: acceptedOf(r), leaves: paging.rotationLeaves };
        const segs = holderSegments(rotationOf(r), world, first.a, first.b);
        let from = me.contactId ?? "";
        if (admin) {
          const only = segs.length === 1 && segs[0]!.contactId ? segs[0]!.contactId : null;
          if (!only) throw invalid("Choose a range with one person on shift.", "startAt");
          from = only;
        } else if (segs.some((sg) => sg.contactId !== me.contactId)) {
          throw x.err(403, "NOT_PARTY", "Only the person on shift can ask for a cover or swap of it.");
        }
        if (from === req.toContactId) throw invalid("Choose someone other than the person on shift.", "toContactId");
        let second: { a: Date; b: Date } | null = null;
        if (req.kind === "SWAP") {
          second = eff(req.swapStartAt!, req.swapEndAt!);
          const theirs = holderSegments(rotationOf(r), world, second.a, second.b);
          if (theirs.some((sg) => sg.contactId !== req.toContactId)) throw invalid(`${nameOf(req.toContactId)} is not on shift for the whole of that range.`, "swapStartAt");
        }
        const limit = (rg: { start: Date; end: Date }) => (rg.start.getTime() <= now.getTime() ? rg.end : rg.start).getTime();
        const expiresAt = new Date(Math.min(now.getTime() + 48 * 3_600_000, limit({ start: req.startAt, end: req.endAt }), ...(req.kind === "SWAP" ? [limit({ start: req.swapStartAt!, end: req.swapEndAt! })] : [])));
        const oid = `ov_mock_${++x.store.seq}`;
        const common = { rotationId: r.id, status: "PENDING" as const, kind: req.kind, expiresAt, requestedAt: now, reason: req.reason ?? null, createdBy: me.id ?? null };
        paging.rotationOverrides.push({ ...common, id: oid, contactId: req.toContactId, fromContactId: from, startAt: req.startAt, endAt: req.endAt });
        if (req.kind === "SWAP") paging.rotationOverrides.push({ ...common, id: `${oid}_b`, pairId: oid, contactId: from, fromContactId: req.toContactId, startAt: req.swapStartAt!, endAt: req.swapEndAt! });
        return { id: oid, status: "PENDING", kind: req.kind, startAt: iso(req.startAt), endAt: iso(req.endAt), expiresAt: iso(expiresAt) } satisfies OverrideResult;
      }, async () => {});
    },
    async acceptOverride(id, overrideId) {
      portalGate();
      const r = find(id);
      return withBusyRetry(async () => {
        forced(r, "FORBIDDEN");
        const main = paging.rotationOverrides.find((o) => o.rotationId === r.id && o.id === overrideId && !o.pairId);
        if (!main) throw notFound();
        answerGate(main);
        forcedNotParty(r);
        forcedBusy(r);
        busy();
        forcedNotPending(r, main);
        const state = overrideStatusAt(main, nowDate());
        if (state !== "PENDING") throw x.err(409, "OVERRIDE_NOT_PENDING", "This request is not pending.", { status: state });
        if (!main.fromContactId) throw x.err(409, "SHIFT_CHANGED", "This request does not record who asked.", { range: "PRIMARY" });
        const pair = paging.rotationOverrides.find((o) => o.pairId === main.id);
        if (main.kind === "SWAP" && !pair) throw x.err(409, "SHIFT_CHANGED", "The other shift of the swap is missing.", { range: "SWAP" });
        const now = nowDate();
        const mine = [main, ...(pair ? [pair] : [])];
        const clash = acceptedOf(r).find((o) => mine.some((m) => Math.max(m.startAt.getTime(), now.getTime()) < o.endAt.getTime() && o.startAt.getTime() < m.endAt.getTime()));
        if (clash || hook(r)?.force?.OVERLAP) throw x.err(409, "OVERRIDE_OVERLAP", "Another accepted request covers part of this time.", clash?.id ? { overrideId: clash.id } : {});
        const forcedRange = hook(r)?.force?.SHIFT_CHANGED;
        if (forcedRange) throw x.err(409, "SHIFT_CHANGED", "The shift changed.", { range: forcedRange });
        const world = { overrides: acceptedOf(r), leaves: paging.rotationLeaves };
        const holds = (o: Override, who: string | null | undefined) => holderSegments(rotationOf(r), world, new Date(Math.max(o.startAt.getTime(), now.getTime())), o.endAt).every((sg) => sg.contactId === who);
        if (!holds(main, main.fromContactId)) throw x.err(409, "SHIFT_CHANGED", "The person on shift changed.", { range: "PRIMARY" });
        if (pair && !holds(pair, main.contactId)) throw x.err(409, "SHIFT_CHANGED", "The other shift changed.", { range: "SWAP" });
        const people = [main.contactId, ...(pair ? [pair.contactId] : [])];
        if (people.some((c) => !staffIds().has(c))) throw invalid("The person can no longer be paged for this rotation.", "toContactId");
        for (const o of mine) { o.startAt = new Date(Math.max(o.startAt.getTime(), now.getTime())); o.status = "ACCEPTED"; o.respondedAt = now; o.respondedBy = x.me.id ?? null; }
        refreshShift(r);
        return { id: main.id!, status: "ACCEPTED", kind: main.kind === "SWAP" ? "SWAP" : "COVER", startAt: iso(main.startAt), endAt: iso(main.endAt), expiresAt: main.expiresAt ? iso(main.expiresAt) : null } satisfies OverrideResult;
      }, async () => {});
    },
    async declineOverride(id, overrideId, body) {
      portalGate();
      const r = find(id);
      return withBusyRetry(async () => {
        forced(r, "FORBIDDEN");
        const main = paging.rotationOverrides.find((o) => o.rotationId === r.id && o.id === overrideId && !o.pairId);
        if (!main) throw notFound();
        answerGate(main);
        forcedNotParty(r);
        forcedBusy(r);
        busy();
        forcedNotPending(r, main);
        const o = (body ?? {}) as Record<string, unknown>;
        if (Object.keys(o).some((k) => k !== "note")) throw x.err(400, "VALIDATION_FAILED", "Not accepted here.", { fields: Object.keys(o).filter((k) => k !== "note").map((field) => ({ field, message: "Not accepted here." })) });
        if (o.note !== undefined && (typeof o.note !== "string" || o.note.length > 500 || /[\u0000-\u001f\u007f]/.test(o.note))) throw invalid("note is at most 500 characters, no control characters.", "note");
        const state = overrideStatusAt(main, nowDate());
        if (state !== "PENDING") throw x.err(409, "OVERRIDE_NOT_PENDING", "This request is not pending.", { status: state });
        for (const k of paging.rotationOverrides.filter((k) => k === main || k.pairId === main.id)) { k.status = "DECLINED"; k.respondedAt = nowDate(); k.respondedBy = x.me.id ?? null; }
        return { id: main.id!, status: "DECLINED" } satisfies OverrideResult;
      }, async () => {});
    },
    async getRotationUsage(id) {
      portalGate();
      return structuredClone(usageOf(find(id)));
    },
    async createRotation(body) {
      portalGate();
      needAdmin();
      return withBusyRetry(async () => {
        busy();
        const o = (body ?? {}) as unknown as Record<string, unknown>;
        if (typeof body !== "object" || body === null || Array.isArray(body)) throw invalid("Body must be a JSON object.", "body");
        const bad = Object.keys(o).filter((k) => !["scope", "name", "cadence", "handover", "members"].includes(k));
        if (bad.length) throw x.err(400, "VALIDATION_FAILED", "Not accepted here.", { fields: bad.map((field) => ({ field, message: "Not accepted here." })) });
        if (o.scope !== "MSP") throw invalid("scope must be MSP.", "scope");
        if (o.cadence !== "DAILY" && o.cadence !== "WEEKLY") throw invalid("cadence is DAILY or WEEKLY.", "cadence");
        const name = readName(o.name);
        const handover = readHandover(o.handover, o.cadence);
        const members = readMembers(o.members);
        if (nameTaken({ scope: "MSP" }, name)) throw x.err(409, "ALREADY_EXISTS", "A rotation with that name already exists.");
        const r: RotationSummary = {
          id: `rot_new_${++x.store.seq}`, scope: "MSP", name, cadence: o.cadence, handover, version: 0,
          members: members.map((contactId) => ({ contactId, name: nameOf(contactId)! })), onShift: null, next: null,
        };
        paging.rotations.push(r);
        paging.rotationPlans[r.id] = { anchorAt: iso(latestHandover(r.cadence, handoverOfRot(r), nowDate())), pins: [] };
        refreshShift(r);
        return structuredClone(r);
      }, async () => {});
    },
    async previewRotation(id, change) {
      portalGate();
      const r = find(id);
      needAdmin();
      return withBusyRetry(async () => {
        busy();
        const c = readChange(r, change, []);
        const { plan, customers, previewHash } = planOf(r, c);
        const out: RotationPreview = {
          rotationId: r.id, version: r.version, handover: handoverOf(r.cadence, plan.anchorAt), anchorAt: iso(plan.anchorAt),
          rows: plan.rows.map((row) => ({ start: iso(row.start), end: iso(row.end), before: nameOf(row.before), after: nameOf(row.after), kept: row.kept, changed: row.changed })),
          nextShift: { before: nameOf(plan.nextShift.before?.contactId), after: nameOf(plan.nextShift.after?.contactId) },
          pins: plan.pins.map((p) => ({ contactId: p.contactId, startAt: iso(p.startAt), endAt: iso(p.endAt), reason: p.reason })),
          customers, totals: { customers: customers.length, changedRows: plan.changedRows, pins: plan.pins.length }, previewHash,
        };
        const answer = structuredClone(out);
        afterFirstPreview(r);
        return answer;
      }, async () => {});
    },
    async saveRotation(id, change, o) {
      portalGate();
      const r = find(id);
      needAdmin();
      return withBusyRetry(async () => {
        checkVersion(r, o?.version);
        const c = readChange(r, change, ["previewHash"]);
        const hash = o.previewHash;
        const needsHash = c.members !== undefined || c.handover !== undefined;
        if (hash !== undefined && (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash))) throw invalid("previewHash must be 64 hex characters.", "previewHash");
        if (needsHash && hash === undefined) throw invalid("previewHash from the preview of this change is required.", "previewHash");
        busy(r.id);
        if (c.name !== undefined && nameTaken(r, c.name, r.id)) throw x.err(409, "ALREADY_EXISTS", "A rotation with that name already exists.");
        const { plan, customers, previewHash, members } = planOf(r, c);
        if (hash !== undefined && hash !== previewHash) throw x.err(409, "PREVIEW_STALE", "The rotation, its requests for cover or its customers changed after the preview. Preview again.", { currentVersion: r.version });
        const newName = c.name ?? r.name;
        const newHandover = c.handover ? handoverOf(r.cadence, plan.anchorAt) : r.handover;
        if (newName === r.name && sameList(members, r.members.map((m) => m.contactId)) && newHandover.minute === r.handover.minute && newHandover.dow === r.handover.dow) {
          return structuredClone({ ...r, affected: 0 });
        }
        r.name = newName;
        r.members = members.map((contactId) => ({ contactId, name: nameOf(contactId)! }));
        r.handover = handoverOf(r.cadence, plan.anchorAt);
        r.version += 1;
        paging.rotationPlans[r.id] = { anchorAt: iso(plan.anchorAt), pins: plan.pins.map((p) => ({ contactId: p.contactId, startAt: iso(p.startAt), endAt: iso(p.endAt), reason: p.reason })) };
        refreshShift(r);
        return structuredClone({ ...r, affected: customers.length });
      }, async () => {});
    },
    async deleteRotation(id, o) {
      portalGate();
      const r = find(id);
      needAdmin();
      return withBusyRetry(async () => {
        checkVersion(r, o?.version);
        busy();
        const usage = usageOf(r);
        if (usage.customers.length) throw x.err(409, "IN_USE", "Call orders still use this rotation.", { usage: structuredClone(usage) });
        paging.rotations.splice(paging.rotations.indexOf(r), 1);
        paging.rotationOverrides = paging.rotationOverrides.filter((k) => k.rotationId !== r.id);
        delete paging.rotationPlans[r.id];
        delete paging.rotationHooks[r.id];
        return { id: r.id, deleted: true as const };
      }, async () => {});
    },
  };
}
