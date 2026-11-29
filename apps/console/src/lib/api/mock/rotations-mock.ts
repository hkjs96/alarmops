/**
 * Mock of API-CONTRACT §8.3 `/rotations` writes and reads (D-28, D-41, D-64). packages/api/src/rotationsApi.ts is the reference for the
 * order of the checks, and the plan of a change is the one the server uses (@alarmops/core planRotationChange and rotationPreviewHash),
 * so a preview here and a save here compute the same thing.
 *
 * `paging.rotations` is the one truth: GET /rotations, `rotations[]` of GET /oncall/now, the shifts, the usage and every write here
 * read and change that array (and `paging.rotationPlans` for the shift grid and the pins of a rotation that was written).
 *
 * Roles: reads for every staff member (a portal user gets 404), writes ADMIN (403 ROLE_REQUIRED). A 503 BUSY is answered by
 * `store.busyWrites` (any write) or `paging.rotationHooks[id].busyWrites` (PATCH of that rotation); the call is sent once more inside
 * the mock (withBusyRetry, retryAfterSec 0), like client.ts does for the real API.
 */
import { baseSegmentAt, handoverOf, latestHandover, planRotationChange, rotationPreviewHash, SHIFT_LEN_MS, type Handover, type RotationPlan } from "@alarmops/core";
import { ApiError, withBusyRetry, type ConsoleApi } from "../client";
import type { Role, RotationHandover, RotationPreview, RotationShifts, RotationSummary, RotationUsage } from "../types";
import type { FxPaging } from "./paging-fixtures";
import type { FxCustomer } from "./scope-fixtures";

export const ROTATION_NAME_MAX = 80;
export const ROTATION_MEMBERS_MAX = 50;
const DAY_MS = 86_400_000;
const RANK: Record<Role, number> = { VIEWER: 0, OPERATOR: 1, ADMIN: 2 };

type RotationsApi = Pick<ConsoleApi, "getRotationShifts" | "getRotationUsage" | "createRotation" | "previewRotation" | "saveRotation" | "deleteRotation">;

/** `busyWrites`: the next N writes of any rotation answer 503 BUSY (a test sets it); `seq` numbers new rotations */
export interface RotationsStore { busyWrites: number; seq: number }
export const createRotationsStore = (): RotationsStore => ({ busyWrites: 0, seq: 0 });

interface Ctx {
  store: RotationsStore;
  customers: FxCustomer[];
  paging: FxPaging;
  terminated: () => Set<string>;
  statusOf: (customerId: string) => string;
  me: { id?: string; name: string; role: Role; kind?: "INTERNAL" | "CUSTOMER" };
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

  const checkVersion = (r: RotationSummary, version: unknown) => {
    if (typeof version !== "number" || !Number.isInteger(version) || version < 0) throw invalid("If-Match with the version is required.", "If-Match");
    if (version !== r.version) throw x.err(409, "VERSION_CONFLICT", "The rotation was updated by someone else.", { currentVersion: r.version });
  };

  return {
    async getRotationShifts(id) {
      portalGate();
      const r = find(id);
      const from = nowDate();
      const to = new Date(from.getTime() + (r.cadence === "DAILY" ? 8 : 28) * DAY_MS);
      const core = coreOf(r);
      const grid = coreOf(r, false);
      const ovs = overridesOf(r).filter((o) => o.status === "PENDING" || o.status === "ACCEPTED");
      const rows: RotationShifts["rows"] = [];
      for (let t = from; t < to && rows.length < 100;) {
        const seg = baseSegmentAt(core, t);
        const sched = seg.pinned ? baseSegmentAt(grid, t).contactId : null;
        rows.push({
          start: iso(seg.start), end: iso(seg.end), contactId: seg.contactId, name: nameOf(seg.contactId),
          scheduled: sched && sched !== seg.contactId ? { contactId: sched, name: nameOf(sched)! } : null, pinned: seg.pinned,
          overrides: ovs.filter((o) => o.startAt < seg.end && seg.start < o.endAt).map((o) => ({ contactId: o.contactId, name: nameOf(o.contactId)!, startAt: iso(o.startAt), endAt: iso(o.endAt), kind: o.kind ?? null, status: o.status as "PENDING" | "ACCEPTED" })),
        });
        t = seg.end;
      }
      return structuredClone({ rotationId: r.id, version: r.version, cadence: r.cadence, handover: { ...r.handover }, from: iso(from), to: iso(to), rows });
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
