/**
 * What a store has to offer so that the SAME behavioural tests can run against it (contract suite).
 * - `memoryFixture` (here) wraps a MemoryTickStore.
 * - packages/store-sql/test/sqlFixture.ts loads the same seed into Postgres (PGlite, or a real server when
 *   TEST_DATABASE_URL is set) and reads the tables back.
 * A test never touches a store's internals: it seeds a MemoryTickStore the usual way (world.ts), hands it to
 * `make(seed)`, and from then on uses `repo` plus the methods below.
 */
import type {
  AuditInput, Contact, DeliveryLog, GroupMember, GroupRow, IncidentEventInput, IncidentRow, MaintenanceWindow, MemoryTickStore, NotificationJob, ResolutionInput, TickRepository,
} from '../../src/index.js';

export interface StoreFixture<R extends TickRepository = TickRepository> {
  readonly kind: 'memory' | 'sql';
  /** e.g. 'memory', 'sql:pglite', 'sql:postgres'. */
  readonly label: string;
  readonly repo: R;
  /** Another runner on the same data (its own repository object; on a real server its own connections). */
  secondRunner(): R;
  /** The store's own clock (R-14). */
  setClock(clock: () => Date): void;
  /** True while a store call is in flight (real I/O) — tests on fake timers wait for it. Always false in memory. */
  busy(): boolean;
  /** Can two transactions really run at the same time (a real server)? PGlite and memory run them one after the other. */
  readonly concurrent: boolean;

  // ── seeding after `make` ──
  addContact(c: Contact): Promise<void>;
  patchContact(id: string, patch: Partial<Pick<Contact, 'active' | 'phoneVerifiedAt' | 'customerId' | 'kind' | 'email' | 'slackUserId' | 'emailVerifiedAt'>>): Promise<void>;
  /** (MemoryApiStore / SqlApiStore only) One Contact row as stored, read back without the API (Dates as ISO strings, absent = null); null when there is none. */
  contactRow?(id: string): Promise<Record<string, unknown> | null>;
  /** A group as ingest leaves it, with its member alerts (episode state = `member.episodeOpen`). */
  addGroup(g: GroupRow, members: GroupMember[]): Promise<void>;
  setEpisode(alertId: string, open: boolean): Promise<void>;
  /** D-43: Customer.status changes after the incident exists (a person did it through PATCH /customers/{id}/status). */
  setCustomerStatus(customerId: string, status: 'ACTIVE' | 'SUSPENDED' | 'TERMINATED'): Promise<void>;
  /** D-43: an event that arrived after TERMINATED (OffboardResidual row). */
  addResidual(customerId: string, sourceKey: string, count: number, lastAt: Date): Promise<void>;
  /** D-68 (#328b): the bus allow-list columns of one CloudAccount, as the engine's add / sweep leaves them (the API never writes them). Only the keys given change. */
  setBus(accountId: string, patch: BusPatch): Promise<void>;
  /** D-68 (#328b): what is stored for one account (null when there is no such row). Read back without the API so a test sees a write the API did not report. */
  accountState(accountId: string): Promise<{ disabled: boolean; busAllowedAt: Date | null; busRemovedAt: Date | null } | null>;
  /** D-68 (#328b): move an offboarding's startedAt / completedAt (the API only ever stamps "now"); steps stay as they are. */
  patchOffboarding(customerId: string, patch: { startedAt?: Date; completedAt?: Date | null }): Promise<void>;
  addWindow(w: MaintenanceWindow): Promise<void>;
  revokeWindow(id: string, at: Date): Promise<void>;
  putJob(j: NotificationJob): Promise<void>;
  patchJob(idempotencyKey: string, patch: Partial<Pick<NotificationJob, 'status' | 'attempts' | 'nextAttemptAt' | 'dueAt' | 'lastError' | 'claimSeq'>>): Promise<void>;
  /** Forget which minutes were claimed (so a test can run the same minute again on purpose). */
  clearTickClaims(): Promise<void>;

  // ── reading back ──
  /** In the order they were created. */
  incidents(): Promise<IncidentRow[]>;
  /** In the order they were queued. */
  jobs(incidentId?: string): Promise<NotificationJob[]>;
  events(incidentId: string): Promise<Array<IncidentEventInput & { id: string }>>;
  logs(): Promise<Array<DeliveryLog & { id: string }>>;
  group(id: string): Promise<GroupRow | null>;
  alertAcked(alertId: string): Promise<boolean>;
  resolutions(): Promise<ResolutionInput[]>;
  audits(): Promise<AuditInput[]>;
  /** ContactRevealLog rows (D-35, MemoryApiStore / SqlApiStore only), oldest first. Every column the table has, so a test can look for a contact value. */
  revealRows?(): Promise<Array<Record<string, unknown>>>;
  /** From now on every ContactRevealLog write fails (a trigger / a switch); `close()` removes it. */
  breakRevealLog?(): Promise<void>;
  /** Rotation tables (MemoryApiStore / SqlApiStore only): row counts, so a test can say "nothing was written". */
  rotationCounts?(): Promise<{ Rotation: number; RotationMember: number; RotationPin: number; Override: number; AuditLog: number; EscalationStep: number }>;
  /** RotationPin rows of one rotation by start time. `kind` is the row's reason column (e.g. KEEP_OVERRIDE), whatever the store calls it. */
  rotationPins?(rotationId: string): Promise<Array<{ contactId: string; startAt: Date; endAt: Date; kind: string | null }>>;
  /** The stored Rotation row: version, anchorAt and the stored handover columns. */
  rotationRow?(rotationId: string): Promise<{ version: number; anchorAt: Date; handoverDow: number; handoverMin: number; name: string; cadence: string } | null>;
  /** An Override row written after `make` (someone asked for cover while a preview was open). */
  addOverride?(o: { rotationId: string; contactId: string; startAt: Date; endAt: Date; status: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'CANCELLED' }): Promise<void>;
  /** Every Override row (all rotations) by startAt, id: id, rotationId, kind, status, contactId, fromContactId, startAt, endAt, requestedAt, expiresAt, respondedAt, respondedBy, pairId (null when the store has no such value). */
  overrideRows?(): Promise<Array<Record<string, any>>>;
  /** Delete the second row of a SWAP (the row whose pairId is `mainId`) directly in the store: a broken pair. */
  deleteOverridePair?(mainId: string): Promise<void>;
  /** A Leave row written after `make` (dates are KST calendar dates, both ends included). */
  addLeave?(l: { contactId: string; replacementId: string; startDate: string; endDate: string }): Promise<void>;
  /** (MemoryApiStore / SqlApiStore only) The User that a Contact is linked to (Contact.userId), null when none. */
  contactUserId?(contactId: string): Promise<string | null>;
  /** (MemoryApiStore / SqlApiStore only) A stamp of the User row's and its linked Contact row's updatedAt; '' when the store keeps none. */
  linkStamp?(userId: string): Promise<string>;
  close(): Promise<void>;
}

/** Columns of CloudAccount the engine (bus_*) or the offboarding / retention job (disabled, connectionPurgedAt) writes; the API never does. Only the keys given change. */
export interface BusPatch { busAllowedAt?: Date | null; busRemovedAt?: Date | null; busLastFailedAt?: Date | null; busLastCode?: string | null; disabled?: boolean; connectionPurgedAt?: Date | null }

export type MakeFixture<R extends TickRepository = TickRepository> = (seed: MemoryTickStore) => Promise<StoreFixture<R>>;

export function memoryFixture<S extends MemoryTickStore>(store: S): StoreFixture<S> {
  return {
    kind: 'memory', label: 'memory', repo: store, concurrent: false,
    secondRunner: () => store,
    setClock: (clock) => { store.clock = clock; },
    busy: () => false,
    async addContact(c) { store.contacts.set(c.id, { ...c }); },
    async patchContact(id, patch) { Object.assign(store.contacts.get(id)!, patch); },
    async contactRow(id) {
      const c = store.contacts.get(id) as unknown as Record<string, unknown> | undefined;
      if (!c) return null;
      const cols = ['id', 'kind', 'customerId', 'name', 'email', 'phone', 'slackUserId', 'active', 'emailVerifiedAt', 'phoneVerifiedAt', 'slackVerifiedAt', 'emailVerifiedVia', 'phoneVerifiedVia', 'slackVerifiedVia'];
      return Object.fromEntries(cols.map((k) => [k, c[k] instanceof Date ? (Number.isNaN((c[k] as Date).getTime()) ? 'Invalid Date' : (c[k] as Date).toISOString()) : (c[k] ?? null)]));
    },
    async addGroup(g, members) {
      store.groups.set(g.id, structuredClone(g));
      store.members.set(g.id, structuredClone(members));
      for (const m of members) if (!store.episodes.has(m.alertId)) store.episodes.set(m.alertId, m.episodeOpen);
    },
    async setEpisode(alertId, open) { store.episodes.set(alertId, open); },
    async setCustomerStatus(customerId, status) { store.customers.set(customerId, { ...store.customers.get(customerId)!, status }); },
    async addResidual(customerId, sourceKey, count, lastAt) {
      // MemoryApiStore keeps them; the tick store alone has no offboarding.
      const m = (store as unknown as { residuals: Map<string, Array<{ sourceKey: string; lastAt: Date; count: number }>> }).residuals;
      m.set(customerId, [...(m.get(customerId) ?? []), { sourceKey, lastAt, count }]);
    },
    async setBus(accountId, patch) {
      const { connectionPurgedAt, ...rest } = patch; // the memory account calls connectionPurgedAt `purgedAt`
      Object.assign(store.accounts.get(accountId)!, rest, 'connectionPurgedAt' in patch ? { purgedAt: connectionPurgedAt } : {});
    },
    async accountState(accountId) {
      const a = store.accounts.get(accountId) as unknown as Record<string, any> | undefined;
      return a ? { disabled: !!a.disabled, busAllowedAt: a.busAllowedAt ?? null, busRemovedAt: a.busRemovedAt ?? null } : null;
    },
    async patchOffboarding(customerId, patch) {
      const m = (store as unknown as { offboardings: Map<string, { startedAt: Date; completedAt: Date | null }> }).offboardings;
      Object.assign(m.get(customerId)!, patch);
    },
    async addWindow(w) { store.windows.push({ ...w }); },
    async revokeWindow(id, at) { store.windows.find((w) => w.id === id)!.revokedAt = at; },
    async putJob(j) { store.jobs.set(j.idempotencyKey, structuredClone(j)); },
    async patchJob(key, patch) { Object.assign(store.jobs.get(key)!, patch); },
    async clearTickClaims() { store.ticks.clear(); },
    async incidents() { return structuredClone([...store.incidents.values()]); },
    async jobs(incidentId) { return structuredClone(store.jobList(incidentId)); },
    async events(incidentId) { return structuredClone(store.eventsOf(incidentId)); },
    async logs() { return structuredClone(store.logs); },
    async group(id) { const g = store.groups.get(id); return g ? structuredClone(g) : null; },
    async alertAcked(alertId) { return store.alertAcked.get(alertId) === true; },
    async resolutions() { return structuredClone(store.resolutions); },
    async audits() { return structuredClone(store.audits); },
    async revealRows() { return structuredClone((store as unknown as { revealLogs?: Array<Record<string, unknown>> }).revealLogs ?? []); },
    async breakRevealLog() { (store as unknown as { failRevealWrites: boolean }).failRevealWrites = true; },
    async rotationCounts() {
      const m = store as unknown as { rotationPins?: unknown[]; overrides: unknown[]; audits: unknown[]; configs: Array<{ steps: unknown[] }>; rotations: Map<string, { members: unknown[] }> };
      return {
        Rotation: m.rotations.size, RotationMember: [...m.rotations.values()].reduce((n, r) => n + r.members.length, 0), RotationPin: m.rotationPins?.length ?? 0,
        Override: m.overrides.length, AuditLog: m.audits.length, EscalationStep: m.configs.reduce((n, c) => n + c.steps.length, 0),
      };
    },
    async rotationPins(rotationId) {
      const pins = ((store as unknown as { rotationPins?: Array<Record<string, any>> }).rotationPins ?? []).filter((p) => p.rotationId === rotationId);
      return pins.map((p) => ({ contactId: p.contactId, startAt: new Date(p.startAt ?? p.startsAt), endAt: new Date(p.endAt ?? p.endsAt), kind: (p.kind ?? p.reason ?? null) as string | null }))
        .sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
    },
    async rotationRow(rotationId) {
      const r = (store.rotations.get(rotationId) as unknown as Record<string, any> | undefined);
      return r ? { version: r.version ?? 0, anchorAt: new Date(r.anchorAt), handoverDow: r.handoverDow ?? 1, handoverMin: r.handoverMin ?? 0, name: r.name, cadence: r.cadence } : null;
    },
    // Same as the SQL fixture (`ov_late_*`): a row written after `make` has a stable id, so shifts/accept/decline can name it.
    async addOverride(o) { (store.overrides as unknown as Array<Record<string, unknown>>).push({ id: `ov_late_${Math.random().toString(36).slice(2)}`, ...o }); },
    async overrideRows() {
      const cols = ['id', 'rotationId', 'kind', 'status', 'contactId', 'fromContactId', 'startAt', 'endAt', 'requestedAt', 'expiresAt', 'respondedAt', 'respondedBy', 'pairId'];
      const rows = (store as unknown as { overrides: Array<Record<string, any>> }).overrides.map((o) => Object.fromEntries(cols.map((c) => [c, o[c] ?? null])));
      return structuredClone(rows).sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime() || String(a.id).localeCompare(String(b.id)));
    },
    async deleteOverridePair(mainId) {
      const rows = (store as unknown as { overrides: Array<Record<string, any>> }).overrides;
      const i = rows.findIndex((o) => o.pairId === mainId);
      if (i >= 0) rows.splice(i, 1);
    },
    async addLeave(l) { store.leaves.push({ ...l }); },
    async contactUserId(contactId) {
      const users = (store as unknown as { users?: Map<string, { id: string; contactId: string | null }> }).users;
      return [...(users?.values() ?? [])].find((u) => u.contactId === contactId)?.id ?? null;
    },
    async linkStamp() { return ''; },
    async close() { /* nothing to release */ },
  };
}
