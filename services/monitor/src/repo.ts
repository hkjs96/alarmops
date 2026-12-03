/**
 * The watcher's database module (pg, no ORM). It runs as `alarmops_monitor`, so it names ONLY the tables and columns
 * granted to that role in db/sql/roles.sql: test/grants.test.ts parses this file's statements and that file's GRANTs
 * and fails on any column that is not covered; test/pg runs every statement as the real role.
 *
 * Rules kept here:
 * - one table per statement (the grant check relies on it); output aliases that must not look like columns are
 *   lower-case and unquoted (`prev_state`) or follow `AS`.
 * - MonitorAlertState is global (no customerId, D-44). Everything that touches people filters MSP staff in SQL
 *   (`Rotation.scope = 'MSP'`, `Contact.kind = 'INTERNAL' AND customerId IS NULL`, `User.customerId IS NULL`) and again in
 *   core (`resolveTargets`).
 * - Never read: Contact.phone / *VerifiedVia / name, User.email / googleSub, CloudAccount, incident titles, tokens.
 * - Claims are single statements: the row lock inside the statement makes overlapping invocations take turns, and the
 *   loser re-checks the WHERE on the winner's committed row (READ COMMITTED), so it updates nothing.
 */
import type { Leave, Override, Rotation } from '@alarmops/core';
import type { Claim, HeartbeatRow, MonitorStore, StaffContact, StaffWorld } from './types.js';

/** Every statement, by name. test/grants.test.ts iterates this object. */
export const SQL = {
  now: `SELECT now() AS now`,
  heartbeats: `SELECT "name", "lastStatus", "consecutiveFailures",
  (EXTRACT(EPOCH FROM (now() - "lastFinishedAt")) * 1000)::float8 AS "finishedAgeMs",
  (EXTRACT(EPOCH FROM (now() - "lastStartedAt")) * 1000)::float8 AS "startedAgeMs"
FROM "TickHeartbeat"`,
  problemNames: `SELECT "name" FROM "MonitorAlertState" WHERE "state" = 'PROBLEM' ORDER BY "name"`,
  ensureState: `INSERT INTO "MonitorAlertState"("name", "state") VALUES ($1, 'OK') ON CONFLICT ("name") DO NOTHING`,
  // OK -> PROBLEM. The sub-select locks the row and returns what it held (for the rollback).
  claimOpen: `UPDATE "MonitorAlertState" AS s
SET "state" = 'PROBLEM', "openedAt" = now(), "lastSentAt" = now()
FROM (SELECT "name", "state" AS prev_state, "openedAt" AS prev_opened, "lastSentAt" AS prev_sent
      FROM "MonitorAlertState" WHERE "name" = $1 FOR UPDATE) AS o
WHERE s."name" = o."name" AND s."state" = 'OK'
RETURNING s."openedAt" AS opened, s."lastSentAt" AS sent, o.prev_state, o.prev_opened, o.prev_sent`,
  // PROBLEM and lastSentAt <= now() - interval -> lastSentAt = now() ($2 = minutes). repeat = whole intervals since openedAt.
  claimRepeat: `UPDATE "MonitorAlertState" AS s
SET "lastSentAt" = now()
FROM (SELECT "name", "state" AS prev_state, "openedAt" AS prev_opened, "lastSentAt" AS prev_sent
      FROM "MonitorAlertState" WHERE "name" = $1 FOR UPDATE) AS o
WHERE s."name" = o."name" AND s."state" = 'PROBLEM' AND s."lastSentAt" <= now() - make_interval(mins => $2::int)
RETURNING s."openedAt" AS opened, s."lastSentAt" AS sent, o.prev_state, o.prev_opened, o.prev_sent,
  floor(extract(epoch FROM (s."lastSentAt" - s."openedAt")) / ($2::int * 60))::int AS repeat`,
  // PROBLEM -> OK; openedAt and lastSentAt stay, so the winner can name the episode in the key.
  claimRecover: `UPDATE "MonitorAlertState" AS s
SET "state" = 'OK'
FROM (SELECT "name", "state" AS prev_state, "openedAt" AS prev_opened, "lastSentAt" AS prev_sent
      FROM "MonitorAlertState" WHERE "name" = $1 FOR UPDATE) AS o
WHERE s."name" = o."name" AND s."state" = 'PROBLEM'
RETURNING s."openedAt" AS opened, s."lastSentAt" AS sent, o.prev_state, o.prev_opened, o.prev_sent`,
  // Undo an open / repeat: WHERE lastSentAt = the value that claim wrote. $1 name, $2 claimed openedAt, $3 claimed lastSentAt, $4..$6 previous state / openedAt / lastSentAt.
  rollbackSend: `UPDATE "MonitorAlertState" SET "state" = $4, "openedAt" = $5, "lastSentAt" = $6
WHERE "name" = $1 AND "state" = 'PROBLEM' AND "openedAt" = $2 AND "lastSentAt" = $3`,
  // Undo a recovery: back to PROBLEM, only while nothing happened since (still OK, same episode).
  rollbackRecover: `UPDATE "MonitorAlertState" SET "state" = 'PROBLEM'
WHERE "name" = $1 AND "state" = 'OK' AND "openedAt" = $2 AND "lastSentAt" IS NOT DISTINCT FROM $3::timestamptz`,
  rotations: `SELECT "id", "cadence", "anchorAt" FROM "Rotation" WHERE "scope" = 'MSP' AND "customerId" IS NULL ORDER BY "id"`,
  members: `SELECT "rotationId", "contactId", "order" FROM "RotationMember" WHERE "rotationId" = ANY($1::text[]) ORDER BY "rotationId", "order", "contactId"`,
  pins: `SELECT "rotationId", "contactId", "startAt", "endAt" FROM "RotationPin" WHERE "rotationId" = ANY($1::text[]) ORDER BY "rotationId", "startAt"`,
  overrides: `SELECT "id", "rotationId", "contactId", "startAt", "endAt", "kind", "status", "fromContactId", "expiresAt", "pairId"
FROM "Override" WHERE "rotationId" = ANY($1::text[]) AND "status" = 'ACCEPTED' AND "endAt" > now() - interval '2 days'`,
  leaves: `SELECT "contactId", "replacementId", to_char("startDate", 'YYYY-MM-DD') AS "startDate", to_char("endDate", 'YYYY-MM-DD') AS "endDate", "cancelledAt"
FROM "Leave" WHERE "cancelledAt" IS NULL AND "endDate" >= ((now() AT TIME ZONE 'Asia/Seoul')::date - 2)`,
  // MSP staff only; no name, phone or verification-via columns.
  contacts: `SELECT "id", "kind", "customerId", "userId", "email", "slackUserId", "emailVerifiedAt", "slackVerifiedAt", "active"
FROM "Contact" WHERE "kind" = 'INTERNAL' AND "customerId" IS NULL AND "active" = true ORDER BY "id"`,
  admins: `SELECT "id" FROM "User" WHERE "role" = 'ADMIN' AND "status" = 'ACTIVE' AND "customerId" IS NULL ORDER BY "id"`,
} as const;

/** What the module needs from a pg Pool / Client. */
export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

type Row = Record<string, unknown>;
const date = (v: unknown): Date | null => (v instanceof Date ? v : null);

export class PgMonitorStore implements MonitorStore {
  constructor(private readonly db: Queryable) {}

  private async rows(sql: string, values: unknown[] = []): Promise<Row[]> {
    return (await this.db.query(sql, values)).rows as Row[];
  }

  async dbNow(): Promise<Date> {
    const [r] = await this.rows(SQL.now);
    const d = date(r?.now);
    if (!d) throw new Error('database returned no time');
    return d;
  }

  async heartbeats(): Promise<HeartbeatRow[]> {
    return (await this.rows(SQL.heartbeats)).map((r) => ({
      name: String(r.name),
      lastStatus: r.lastStatus === 'OK' || r.lastStatus === 'ERROR' || r.lastStatus === 'DEGRADED' ? r.lastStatus : null,
      consecutiveFailures: Number(r.consecutiveFailures ?? 0),
      finishedAgeMs: r.finishedAgeMs === null || r.finishedAgeMs === undefined ? null : Number(r.finishedAgeMs),
      startedAgeMs: r.startedAgeMs === null || r.startedAgeMs === undefined ? null : Number(r.startedAgeMs),
    }));
  }

  async problemNames(): Promise<string[]> {
    return (await this.rows(SQL.problemNames)).map((r) => String(r.name));
  }

  async ensureState(name: string): Promise<void> {
    await this.db.query(SQL.ensureState, [name]);
  }

  private toClaim(kind: Claim['kind'], name: string, r: Row | undefined): Claim | null {
    if (!r) return null;
    const sent = date(r.sent);
    if (!sent) throw new Error('claim returned no lastSentAt');
    return {
      kind, name,
      openedAt: date(r.opened) ?? sent,
      repeat: kind === 'repeat' ? Number(r.repeat ?? 1) : 0,
      sentAt: sent,
      prev: { state: r.prev_state === 'PROBLEM' ? 'PROBLEM' : 'OK', openedAt: date(r.prev_opened), lastSentAt: date(r.prev_sent) },
    };
  }

  async claimOpen(name: string): Promise<Claim | null> {
    return this.toClaim('open', name, (await this.rows(SQL.claimOpen, [name]))[0]);
  }

  async claimRepeat(name: string, repeatMinutes: number): Promise<Claim | null> {
    return this.toClaim('repeat', name, (await this.rows(SQL.claimRepeat, [name, Math.max(1, Math.floor(repeatMinutes))]))[0]);
  }

  async claimRecover(name: string): Promise<Claim | null> {
    return this.toClaim('recover', name, (await this.rows(SQL.claimRecover, [name]))[0]);
  }

  async rollback(c: Claim): Promise<boolean> {
    const res = c.kind === 'recover'
      ? await this.db.query(SQL.rollbackRecover, [c.name, c.openedAt, c.sentAt])
      : await this.db.query(SQL.rollbackSend, [c.name, c.openedAt, c.sentAt, c.prev.state, c.prev.openedAt, c.prev.lastSentAt]);
    return ((res as { rowCount?: number | null }).rowCount ?? 0) > 0;
  }

  async staffWorld(): Promise<StaffWorld> {
    const rot = await this.rows(SQL.rotations);
    const ids = rot.map((r) => String(r.id));
    const [members, pins, ovs] = ids.length
      ? await Promise.all([this.rows(SQL.members, [ids]), this.rows(SQL.pins, [ids]), this.rows(SQL.overrides, [ids])])
      : [[], [], []];
    const rotations: Rotation[] = rot.map((r) => ({
      id: String(r.id), scope: 'MSP', customerId: null, name: '', cadence: r.cadence === 'WEEKLY' ? 'WEEKLY' : 'DAILY', anchorAt: date(r.anchorAt) ?? new Date(0),
      members: members.filter((m) => m.rotationId === r.id).map((m) => ({ contactId: String(m.contactId), order: Number(m.order) })),
      pins: pins.filter((p) => p.rotationId === r.id).map((p) => ({ contactId: String(p.contactId), startAt: date(p.startAt)!, endAt: date(p.endAt)! })),
    }));
    const overrides: Override[] = ovs.map((o) => ({
      id: String(o.id), rotationId: String(o.rotationId), contactId: String(o.contactId), startAt: date(o.startAt)!, endAt: date(o.endAt)!,
      status: o.status as Override['status'], kind: o.kind === null ? null : String(o.kind),
      fromContactId: o.fromContactId === null ? null : String(o.fromContactId), expiresAt: date(o.expiresAt), pairId: o.pairId === null ? null : String(o.pairId),
    }));
    const leaves: Leave[] = (await this.rows(SQL.leaves)).map((l) => ({
      contactId: String(l.contactId), replacementId: String(l.replacementId), startDate: String(l.startDate), endDate: String(l.endDate), cancelledAt: date(l.cancelledAt),
    }));
    const contacts: StaffContact[] = (await this.rows(SQL.contacts)).map((c) => ({
      id: String(c.id), kind: c.kind === 'INTERNAL' ? 'INTERNAL' : 'CUSTOMER', customerId: c.customerId === null ? null : String(c.customerId), name: '', active: c.active === true,
      userId: c.userId === null ? null : String(c.userId), email: c.email === null ? null : String(c.email), slackUserId: c.slackUserId === null ? null : String(c.slackUserId),
      emailVerifiedAt: date(c.emailVerifiedAt), slackVerifiedAt: date(c.slackVerifiedAt),
    }));
    const adminUserIds = new Set((await this.rows(SQL.admins)).map((u) => String(u.id)));
    return { rotations, overrides, leaves, contacts, adminUserIds };
  }
}
