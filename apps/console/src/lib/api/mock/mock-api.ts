import { ApiError, type ConsoleApi } from "../client";
import type { AckResult, BulkItem, BulkResult, IncidentDetail, IncidentEvent, IncidentListItem, IncidentListQuery, IncidentStatus, Role, ScopeTreeResponse, UndoResult } from "../types";
import { computeCounts, isOpen, matchesBaseFilters, matchesStatus, outsideCounts, sortIncidents } from "../../incidents";
import { isSlug } from "../../validate";
import * as fx from "./fixtures";
import { customers14, customers34, type FxCustomer } from "./scope-fixtures";
import { createPaging, type FxPaging } from "./paging-fixtures";
import { applyBlockedSavesFixture, applyOverrideScenariosFixture, applyRotationWritesFixture, BLOCKED_SAVES, fixtureVariant } from "./e2e-fixtures";
import { createPeopleApi } from "./people-mock";
import { createPagingApi, directoryOf, hasOwnSteps, healthOf } from "./paging-mock";
import { createStatusApi, createStatusStore, type StatusStore } from "./status-mock";
import { createRevealApi, createRevealStore, type RevealStore } from "./reveal-mock";
import { createRetentionApi, createRetentionStore, type RetentionStore } from "./retention-mock";
import { createLinkLogApi, createLinkLogStore, type LinkLogStore } from "./link-log-mock";
import { createMspChannelsApi, createMspChannelsStore, type MspChannelsStore } from "./msp-channels-mock";
import { createUsersApi, createUsersStore, type UsersStore } from "./users-mock";
import { createOnboardingApi, createOnboardingStore, type OnboardingStore } from "./onboarding-mock";
import { createRotationsApi, createRotationsStore, type RotationsStore } from "./rotations-mock";
import { createTemplatesApi, createTemplatesStore, type TemplatesStore } from "./templates-mock";
import { createMonitoringApi, createMonitoringStore, type MonitoringStore } from "./monitoring-mock";

interface Store {
  customers: FxCustomer[];
  incidents: IncidentListItem[];
  timelines: Record<string, IncidentEvent[]>;
  undo: Map<string, { snapshot: IncidentListItem[]; after: Record<string, number>; by: string; exp: number }>;
  paging: FxPaging;
  mspChannels: MspChannelsStore;
  customerStatus: StatusStore;
  reveals: RevealStore;
  retention: RetentionStore;
  users: UsersStore;
  links: LinkLogStore;
  onboarding: OnboardingStore;
  monitoring: MonitoringStore;
  templates: TemplatesStore;
  rotationHooks: RotationsStore;
}

export interface MockUser { id: string; contactId: string; name: string; email: string; role: Role; kind?: "INTERNAL" | "CUSTOMER"; /** an ADMIN whose range is narrower than all customers (vitest) */ scoped?: boolean }
/**
 * The people who can sign in to the mock (/auth/dev-login?as=…), by session subject. Changing who gets called is an
 * ADMIN action in the contract (§8.3), acknowledging an OPERATOR one, so the default user is an admin and the other
 * two are there to see the console as someone who may do less.
 */
export const MOCK_USERS: Record<string, MockUser> = {
  "usr-haeun": { id: "usr_haeun", contactId: "ct_haeun", name: "Haeun Kim", email: "haeun@msp.example", role: "ADMIN" },
  "usr-minjae": { id: "usr_minjae", contactId: "ct_minjae", name: "Minjae Lee", email: "minjae@msp.example", role: "OPERATOR" },
  "usr-sora": { id: "usr_sora", contactId: "ct_sora", name: "Sora Yoon", email: "sora@msp.example", role: "VIEWER" },
  "usr-junho": { id: "usr_junho", contactId: "ct_junho", name: "Junho Park", email: "junho@msp.example", role: "ADMIN" },
  /** staff whose login is linked to no person in People (GET /me contactId null): they hold no shift, so they only see what an admin may do for others */
  "usr-nolink-admin": { id: "usr_nolink_admin", contactId: "", name: "Rowan Admin", email: "rowan@msp.example", role: "ADMIN" },
  "usr-nolink-op": { id: "usr_nolink_op", contactId: "", name: "Robin Operator", email: "robin@msp.example", role: "OPERATOR" },
  /** an ADMIN with a range narrower than all customers: the staff-link record is for ADMINs of all customers only (403 FORBIDDEN) */
  "usr-narrow-admin": { id: "usr_narrow_admin", contactId: "", name: "Nara Scoped", email: "nara@msp.example", role: "ADMIN", scoped: true },
  /** a portal (customer) user: VIEWER, and the customer-status routes do not exist for them (404, D-36) */
  "usr-portal": { id: "usr_portal", contactId: "", name: "Yuna Seo", email: "yuna@mirae.example", role: "VIEWER", kind: "CUSTOMER" },
};
const RANK: Record<Role, number> = { VIEWER: 0, OPERATOR: 1, ADMIN: 2 };

/** `customers: 34` adds the 20 extra customers of the mockup's "34 customers" toggle. */
export function createStore(opts: { customers?: 14 | 34 } = {}): Store {
  // a copy: onboarding adds customers, projects and services to it, and the fixtures are shared by every store
  const customers = structuredClone(opts.customers === 34 ? customers34 : customers14);
  const paging = createPaging(customers);
  if (fixtureVariant() === BLOCKED_SAVES) { applyBlockedSavesFixture(customers, paging); applyRotationWritesFixture(customers, paging); applyOverrideScenariosFixture(paging); } // e2e only, off unless E2E_FIXTURE is set
  return {
    customers, paging, customerStatus: createStatusStore(), reveals: createRevealStore(customers), retention: createRetentionStore(), users: createUsersStore(), mspChannels: createMspChannelsStore(), links: createLinkLogStore(),
    onboarding: createOnboardingStore(),
    monitoring: createMonitoringStore(customers),
    templates: createTemplatesStore(),
    rotationHooks: createRotationsStore(),
    incidents: structuredClone([...fx.openIncidents, ...fx.resolvedIncidents, ...fx.suppressedIncidents]),
    timelines: structuredClone(fx.timelines),
    undo: new Map(),
  };
}

/** the contact a login acts as: a portal user none; a staff login with a row in Users, what an admin linked (null = none); one without a row keeps the fixture's */
function resolveContactId(store: Store, u: MockUser): string {
  if (u.kind === "CUSTOMER") return "";
  const row = store.users.rows.find((r) => r.id === u.id);
  return row && row.kind === "INTERNAL" ? row.contactId ?? "" : u.contactId;
}

let reqSeq = 0;
const notFound = () => new ApiError(404, "NOT_FOUND", "Not found.", `req_mock_${++reqSeq}`);

/**
 * In-memory implementation of ConsoleApi with contract semantics:
 * counts on the same filter basis, If-Match version checks (409 VERSION_CONFLICT),
 * bulk preview → execute → undoToken (5 min).
 */
/** the default clock is a fixed moment for the incident fixtures; the staff-link record is stamped with the real time then, so rows made one after the other are told apart */
const FIXED_NOW = () => Date.parse(fx.MOCK_NOW);
export function createMockApi(store: Store = createStore(), clock: () => number = FIXED_NOW, SIGNED_IN: MockUser = MOCK_USERS["usr-haeun"]!): ConsoleApi {
  // the person this login acts as is read from the store on every request (the next request of a user an admin just linked or unlinked sees it)
  const ME: MockUser = { ...SIGNED_IN, contactId: resolveContactId(store, SIGNED_IN) };
  /** "My customers": those whose Responders include the person this login acts as. Every INTERNAL staff member keeps the unmapped accounts there (API-CONTRACT 8.4), not only an admin. */
  const myCustomerIds = () => new Set(store.customers.filter((c) => ME.contactId !== "" && directoryOf(store.paging, c).staff.some((s) => s.contactId === ME.contactId)).map((c) => c.id));
  const find = (id: string) => store.incidents.find((i) => i.id === id);
  /** after "can you see it" (404), before the version and the state: 403 ROLE_REQUIRED */
  const need = (role: Role) => { if (RANK[ME.role] < RANK[role]) throw new ApiError(403, "ROLE_REQUIRED", `This action needs the ${role} role.`, `req_mock_${++reqSeq}`, { role }); };
  const nowIso = () => new Date(clock()).toISOString().replace(".000", "");

  /**
   * Scope filter → predicate. Unknown slugs are 404 with the same body as an unknown incident, so a link to a
   * customer the user may not see is indistinguishable from a link to nothing.
   */
  function scopeOf(q: IncidentListQuery): { active: boolean; inView: (i: IncidentListItem) => boolean; customerIds: Set<string> | null } {
    if (q.customer === undefined) {
      if (q.project !== undefined || q.service !== undefined) throw notFound();
      if (!q.mine) return { active: false, inView: () => true, customerIds: null };
      const ids = myCustomerIds();
      // unmapped accounts belong to nobody: every MSP staff member (API-CONTRACT 8.4) keeps them in "My customers"; a portal user never sees them
      const keepUnmapped = ME.kind !== "CUSTOMER";
      return { active: true, inView: (i) => (keepUnmapped && i.unmapped) || (i.org.customer !== null && ids.has(i.org.customer.id)), customerIds: ids };
    }
    if (![q.customer, q.project, q.service].every((v) => v === undefined || isSlug(v))) throw notFound();
    const c = store.customers.find((x) => x.slug === q.customer);
    const p = q.project === undefined ? undefined : c?.projects.find((x) => x.slug === q.project);
    const s = q.service === undefined ? undefined : p?.services.find((x) => x.slug === q.service);
    if (!c || (q.project !== undefined && !p) || (q.service !== undefined && !s)) throw notFound();
    return {
      active: true, customerIds: new Set([c.id]),
      inView: (i) => i.org.customer?.id === c.id && (!p || i.org.project?.id === p.id) && (!s || i.org.service?.id === s.id),
    };
  }

  function detail(i: IncidentListItem): IncidentDetail {
    const extra: Omit<IncidentDetail, keyof IncidentListItem> =
      i.id === fx.openIncidents[0]!.id
        ? fx.paymentsDetailExtra
        : {
            alerts: [], assignmentSnapshot: null, why: null, suppression: [], remediation: null,
            rcaPlaceholder: { availableAfterPoc: true },
            details: { source: i.source === "CLOUDWATCH" ? "CloudWatch" : i.source === "PROMETHEUS" ? "Prometheus" : "Grafana", resource: i.title.split(" ")[0]!, alarm: i.title },
            paged: [], notificationCount: (fx.notifications[i.id] ?? []).length,
          };
    return structuredClone({ ...i, ...extra });
  }

  function transition(i: IncidentListItem, to: IncidentStatus) {
    if (to === "ACKNOWLEDGED" && i.status !== "TRIGGERED") throw new ApiError(409, "INVALID_TRANSITION", "Incident is not triggered.", `req_mock_${++reqSeq}`);
    if (to === "RESOLVED" && i.status === "RESOLVED") throw new ApiError(409, "INVALID_TRANSITION", "Incident is already resolved.", `req_mock_${++reqSeq}`);
    const at = nowIso();
    i.status = to;
    i.escalated = false;
    i.version += 1;
    if (to === "ACKNOWLEDGED") {
      i.acknowledgedAt = at;
      i.acknowledgedBy = { contactId: ME.contactId, name: ME.name };
      i.assigneeNote = `ack'd ${new Date(clock() + 9 * 3600_000).toISOString().slice(11, 16)}`;
      if (i.escalation.state !== "NEVER_ESCALATING") i.escalation = { ...i.escalation, state: "STOPPED_ACKED", nextAt: null, nextLabel: null, stoppedAt: at };
    } else {
      i.resolvedAt = at;
      i.resolvedVia = "MANUAL";
      i.escalation = { ...i.escalation, state: "STOPPED_RESOLVED", nextAt: null, nextLabel: null, stoppedAt: i.acknowledgedAt ?? at };
    }
    (store.timelines[i.id] ??= []).unshift({
      id: `ev_${i.version}_${to}`, at, kind: to === "ACKNOWLEDGED" ? "ACKED" : "RESOLVED", actorType: "USER", actorId: ME.id,
      message: `${to === "ACKNOWLEDGED" ? "Acknowledged" : "Resolved"} by ${ME.name}`,
    });
  }

  /** undo token for a single ack or a bulk run: 5 minutes, the person who pressed, once */
  function remember(snapshot: IncidentListItem[]): string {
    const undoToken = `undo_${++reqSeq}`;
    store.undo.set(undoToken, { snapshot, after: Object.fromEntries(snapshot.map((s) => [s.id, find(s.id)!.version])), by: ME.id, exp: clock() + 5 * 60_000 });
    return undoToken;
  }

  function checkVersion(i: IncidentListItem, version: number) {
    if (i.version !== version) throw new ApiError(409, "VERSION_CONFLICT", "Incident was updated by someone else.", `req_mock_${++reqSeq}`);
  }

  const pagingApi = createPagingApi({
    customers: store.customers, paging: store.paging, me: ME, now: nowIso,
    isMine: (c) => myCustomerIds().has(c.id),
    openCustomerIds: () => new Set(store.incidents.filter(isOpen).map((i) => i.org.customer?.id).filter((v): v is string => Boolean(v))),
    err: (status, code, message, details) => new ApiError(status, code, message, `req_mock_${++reqSeq}`, details),
  });

  const statusApi = createStatusApi({
    store: store.customerStatus, customers: store.customers, incidents: () => store.incidents, me: ME, now: nowIso, need, portal: ME.kind === "CUSTOMER",
    err: (status, code, message, details) => new ApiError(status, code, message, `req_mock_${++reqSeq}`, details),
  });

  const retentionApi = createRetentionApi({
    store: store.retention, status: store.customerStatus, customers: store.customers, me: ME, now: nowIso, need, portal: ME.kind === "CUSTOMER",
    err: (status, code, message, details) => new ApiError(status, code, message, `req_mock_${++reqSeq}`, details),
  });

  const revealApi = createRevealApi({
    paging: store.paging, customers: store.customers, me: ME, store: store.reveals,
    // like the staff-link record: the real time (milliseconds included) on the default clock, so a reveal made now is inside "the last 24 hours"
    now: () => new Date(clock === FIXED_NOW ? Date.now() : clock()).toISOString(),
    directory: (c) => directoryOf(store.paging, c),
    err: (status, code, message, details) => new ApiError(status, code, message, `req_mock_${++reqSeq}`, details),
  });

  const templatesApi = createTemplatesApi({
    store: store.templates, customers: store.customers, paging: store.paging, me: ME, now: nowIso,
    terminated: () => new Set(Object.entries(store.customerStatus.status).filter(([, s]) => s.status === "TERMINATED").map(([id]) => id)),
    err: (status, code, message, details) => new ApiError(status, code, message, `req_mock_${++reqSeq}`, details),
  });

  const rotationsApi = createRotationsApi({
    store: store.rotationHooks, customers: store.customers, paging: store.paging, me: ME, now: nowIso, clock,
    terminated: () => new Set(Object.entries(store.customerStatus.status).filter(([, s]) => s.status === "TERMINATED").map(([id]) => id)),
    statusOf: (id) => store.customerStatus.status[id]?.status ?? "ACTIVE",
    err: (status, code, message, details) => new ApiError(status, code, message, `req_mock_${++reqSeq}`, details),
  });

  const peopleApi = createPeopleApi({
    customers: store.customers, paging: store.paging, me: ME,
    err: (status, code, message, details) => new ApiError(status, code, message, `req_mock_${++reqSeq}`, details),
  });

  const usersApi = createUsersApi({
    store: store.users, customers: store.customers, paging: store.paging, terminated: () => new Set(Object.entries(store.customerStatus.status).filter(([, s]) => s.status === "TERMINATED").map(([id]) => id)),
    me: ME, now: nowIso, links: { store: store.links, at: () => new Date(clock === FIXED_NOW ? Date.now() : clock()).toISOString() }, err: (status, code, message, details) => new ApiError(status, code, message, `req_mock_${++reqSeq}`, details),
  });

  const mspChannelsApi = createMspChannelsApi({
    store: store.mspChannels, me: ME, now: nowIso,
    err: (status, code, message, details) => new ApiError(status, code, message, `req_mock_${++reqSeq}`, details),
  });

  const linkLogApi = createLinkLogApi({
    store: store.links, me: ME,
    err: (status, code, message, details) => new ApiError(status, code, message, `req_mock_${++reqSeq}`, details),
  });

  const onboardingApi = createOnboardingApi({
    store: store.onboarding, customers: store.customers, paging: store.paging, me: ME, need, portal: ME.kind === "CUSTOMER", clock: () => Date.now(),
    err: (status, code, message, details) => new ApiError(status, code, message, `req_mock_${++reqSeq}`, details),
  });

  const monitoringApi = createMonitoringApi({
    store: store.monitoring, customers: store.customers, me: ME, need, mineIds: myCustomerIds,
    err: (status, code, message, details) => new ApiError(status, code, message, `req_mock_${++reqSeq}`, details),
  });

  return {
    ...pagingApi,
    ...templatesApi,
    ...rotationsApi,
    ...revealApi,
    ...statusApi,
    ...retentionApi,
    ...usersApi,
    ...mspChannelsApi,
    ...linkLogApi,
    ...onboardingApi,
    ...monitoringApi,
    // a new customer person made through Responders is also the onboarding store's contact (its verification links and its place in the wizard list)
    async addResponder(customerId, input, opts) {
      const r = await pagingApi.addResponder(customerId, input, opts);
      if ("name" in input) onboardingApi.adoptContact({ id: r.contactId, customerId, name: input.name.trim(), email: input.email?.trim() || undefined, phone: input.phone?.trim() || undefined });
      return r;
    },
    // customer people (onboarding) or the MSP staff (kind INTERNAL, #209)
    async listContacts(q) {
      if ("kind" in q) return peopleApi.listStaffContacts();
      // the onboarding store (checks the role and the customer), plus that customer's fixture people, one row per id
      const r = await onboardingApi.listContacts(q);
      const seen = new Set(r.items.map((c) => c.id));
      const extra = peopleApi.fixtureCustomerContacts(q.customerId).filter((c) => !seen.has(c.id) && (!q.needsAction || c.needsAction));
      return { ...r, items: [...r.items, ...extra].sort((a, b) => a.name.localeCompare(b.name)) };
    },
    slackLookupStaff: (id) => peopleApi.slackLookupStaff(id),
    // a manual check of an MSP staff contact is the people store's; every other contact and method is the onboarding store's
    async verifyContact(id, b) {
      if (b.method === "manual" && (b.channel === "EMAIL" || b.channel === "SMS" || b.channel === "SLACK") && peopleApi.verifyStaffManual(id, b.channel)) return { verified: true, channel: b.channel, method: "manual" };
      return onboardingApi.verifyContact(id, b);
    },
    /**
     * PATCH /contacts/{id}: an MSP staff contact is the people store's (#306). The console does not PATCH a customer's person yet (the People panel
     * will, a later issue), so any other id is 404 here.
     */
    async updateContact(id, b) {
      const r = await peopleApi.patchStaffContact(id, b);
      if (r) return r;
      throw new ApiError(404, "NOT_FOUND", "Not found.", `req_mock_${++reqSeq}`);
    },
    async createContact(b) { return "kind" in b ? peopleApi.createStaffContact(b) : onboardingApi.createContact(b); },
    async me() { return { id: ME.id, name: ME.name, email: ME.email, role: ME.role, ...(ME.kind ? { kind: ME.kind } : {}), contactId: ME.kind === "CUSTOMER" ? null : ME.contactId || null, mspWide: ME.kind !== "CUSTOMER" && !ME.scoped }; },
    async listIncidents(q = {}) {
      const scope = scopeOf(q);
      const base = store.incidents.filter((i) => scope.inView(i) && matchesBaseFilters(i, q, ME.contactId));
      const muted = fx.mutedAlerts.filter((m) => (!q.customerId || m.customerId === q.customerId) && (!scope.customerIds || scope.customerIds.has(m.customerId))
        && (!q.project && !q.service) && (!q.severity || m.severity === q.severity));
      const counts = computeCounts(base, clock(), q.unmapped || q.assignee || q.source || q.q ? 0 : muted.length, new Set(muted.map((m) => m.windowId)).size);
      const items = sortIncidents(base.filter((i) => matchesStatus(i, q.status)));
      const limit = Math.min(q.limit ?? 50, 200);
      const start = q.cursor ? Number(q.cursor) : 0;
      const page = items.slice(start, start + limit);
      const unmapped = q.customerId || q.customer || ME.kind === "CUSTOMER" ? [] : fx.unmappedAccounts;
      const outside = scope.active ? outsideCounts(store.incidents, scope.inView) : null;
      return { items: structuredClone(page), nextCursor: start + limit < items.length ? String(start + limit) : null, counts, unmapped, outside };
    },
    async getIncident(id) {
      const i = find(id);
      if (!i) throw notFound();
      return detail(i);
    },
    async getTimeline(id) {
      if (!find(id)) throw notFound();
      return { items: structuredClone(store.timelines[id] ?? []), nextCursor: null };
    },
    async getNotifications(id) {
      if (!find(id)) throw notFound();
      return { items: structuredClone(fx.notifications[id] ?? []), nextCursor: null };
    },
    async ack(id, version): Promise<AckResult> {
      const i = find(id);
      if (!i) throw notFound();
      need("OPERATOR");
      checkVersion(i, version);
      const snapshot = [structuredClone(i)];
      transition(i, "ACKNOWLEDGED");
      return { incident: detail(i), undoToken: remember(snapshot) };
    },
    async resolve(id, version) {
      const i = find(id);
      if (!i) throw notFound();
      need("OPERATOR");
      checkVersion(i, version);
      transition(i, "RESOLVED");
      return detail(i);
    },
    async escalate(id, version) {
      const i = find(id);
      if (!i) throw notFound();
      need("OPERATOR");
      checkVersion(i, version);
      if (i.status !== "TRIGGERED") throw new ApiError(409, "INVALID_TRANSITION", "Only a triggered incident can be escalated.", `req_mock_${++reqSeq}`);
      if (i.escalation.state === "MUTED") throw new ApiError(409, "MUTED_BY_MAINTENANCE", "Paging for this incident is muted by a maintenance window. Only SEV-1 incidents page during maintenance.", `req_mock_${++reqSeq}`, { mutedUntil: null });
      if (i.escalation.state !== "PAGING" && i.escalation.state !== "UNREACHABLE") throw new ApiError(409, "INVALID_TRANSITION", "No call order applies to this incident: there is nobody to escalate to.", `req_mock_${++reqSeq}`);
      i.escalated = true;
      i.version += 1;
      const step = Math.min(i.escalation.step + 1, i.escalation.totalSteps - 1);
      i.escalation = { ...i.escalation, step, firedSteps: step + 1 };
      return detail(i);
    },
    async bulkPreview(action, items: BulkItem[]) {
      need("OPERATOR");
      const targets = [];
      const skipped = [];
      for (const { id, version } of items) {
        const i = find(id);
        if (!i) { skipped.push({ id, reason: "NOT_FOUND" }); continue; }
        if (i.version !== version) { skipped.push({ id, reason: "VERSION_CONFLICT" }); continue; }
        const ok = action === "ack" ? i.status === "TRIGGERED" : i.status !== "RESOLVED";
        if (ok) targets.push({ id: i.id, key: i.key, title: i.title, status: i.status });
        else skipped.push({ id, reason: "INVALID_TRANSITION" });
      }
      return { action, targets, skipped };
    },
    async bulkExecute(action, items: BulkItem[]): Promise<BulkResult> {
      need("OPERATOR");
      // a version that moved on is skipped and reported; the rest runs (API-CONTRACT §8.1)
      const done: IncidentListItem[] = [];
      const conflicts: BulkResult["conflicts"] = [];
      for (const { id, version } of items) {
        const i = find(id);
        if (!i) conflicts.push({ id, code: "NOT_FOUND" });
        else if (i.version !== version) conflicts.push({ id, code: "VERSION_CONFLICT" });
        else if (action === "ack" ? i.status !== "TRIGGERED" : i.status === "RESOLVED") conflicts.push({ id, code: "INVALID_TRANSITION" });
        else done.push(i);
      }
      const snapshot = structuredClone(done);
      for (const i of done) transition(i, action === "ack" ? "ACKNOWLEDGED" : "RESOLVED");
      return { done: done.map((i) => i.id), conflicts, undoToken: remember(snapshot) };
    },
    async bulkUndo(undoToken): Promise<UndoResult> {
      need("OPERATOR");
      const u = store.undo.get(undoToken);
      // unknown, used, expired and someone else's token: the same 404 (API-CONTRACT §8.1)
      if (!u || u.exp < clock() || u.by !== ME.id) throw notFound();
      store.undo.delete(undoToken);
      const restored: string[] = [];
      const skipped: UndoResult["skipped"] = [];
      for (const snap of u.snapshot) {
        const idx = store.incidents.findIndex((i) => i.id === snap.id);
        if (idx < 0) { skipped.push({ id: snap.id, code: "NOT_FOUND" }); continue; }
        // only what nobody touched since: the version must still be the one the action left
        if (store.incidents[idx]!.version !== u.after[snap.id]) { skipped.push({ id: snap.id, code: "VERSION_CONFLICT" }); continue; }
        store.incidents[idx] = { ...snap, version: store.incidents[idx]!.version + 1 };
        const tl = store.timelines[snap.id];
        if (tl?.[0] && (tl[0].kind === "ACKED" || tl[0].kind === "RESOLVED") && tl[0].actorId === ME.id) tl.shift();
        restored.push(snap.id);
      }
      return { restored, skipped };
    },
    async scopeTree(): Promise<ScopeTreeResponse> {
      const open = store.incidents.filter(isOpen);
      const n = (f: (i: IncidentListItem) => boolean) => open.filter(f).length;
      return {
        customers: store.customers.map((c) => ({
          id: c.id, slug: c.slug, name: c.name, mine: myCustomerIds().has(c.id), callHealth: healthOf(store.paging, c).level, status: store.customerStatus.status[c.id]?.status ?? "ACTIVE",
          openIncidents: n((i) => i.org.customer?.id === c.id),
          projects: c.projects.map((p) => ({
            id: p.id, slug: p.slug, name: p.name, ownSteps: hasOwnSteps(store.paging, c.id, "PROJECT", p.id),
            openIncidents: n((i) => i.org.project?.id === p.id),
            services: p.services.map((v) => ({ id: v.id, slug: v.slug, name: v.name, ownSteps: hasOwnSteps(store.paging, c.id, "SERVICE", v.id), openIncidents: n((i) => i.org.service?.id === v.id) })),
          })),
        })),
      };
    },
  };
}
