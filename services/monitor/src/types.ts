import type { Contact, Leave, Override, Rotation } from '@alarmops/core';

/** One TickHeartbeat row with its ages computed by the database (`now()`), so no Lambda clock is involved. */
export interface HeartbeatRow {
  name: string;
  lastStatus: 'OK' | 'ERROR' | 'DEGRADED' | null;
  consecutiveFailures: number;
  /** now() - lastFinishedAt in ms; null = never finished. */
  finishedAgeMs: number | null;
  /** now() - lastStartedAt in ms; null = never started. */
  startedAgeMs: number | null;
}

export interface Problem {
  /** The MonitorAlertState name: a heartbeat name, or `holiday-data`. */
  name: string;
  /** Short fixed text for the message. Never customer data. */
  reason: string;
}

export type ClaimKind = 'open' | 'repeat' | 'recover';

/**
 * A won claim: the right (and the duty) to send one notice. `prev` is what the row held before, for the rollback.
 * `sentAt` is the lastSentAt the claim wrote (unchanged for `recover`); the rollback only applies while the row still
 * shows `openedAt` and `sentAt` (compare-and-set), so a rollback can never overwrite a newer decision.
 */
export interface Claim {
  kind: ClaimKind;
  name: string;
  openedAt: Date;
  repeat: number;
  sentAt: Date;
  prev: { state: 'OK' | 'PROBLEM'; openedAt: Date | null; lastSentAt: Date | null };
}

/** An INTERNAL (MSP staff) contact as the watcher reads it: no phone, no verification via, no name. */
export interface StaffContact extends Contact {
  userId: string | null;
}

/** What the recipient decision needs, read in one go at DB now(). */
export interface StaffWorld {
  /** MSP-scope rotations only. */
  rotations: Rotation[];
  overrides: Override[];
  leaves: Leave[];
  /** INTERNAL, customerId NULL, active. */
  contacts: StaffContact[];
  /** `User.id` of ACTIVE ADMIN users that belong to the MSP (customerId NULL). */
  adminUserIds: Set<string>;
}

/** The watcher's only door to the database (implemented by PgMonitorStore; the tests also have an in-memory one). */
export interface MonitorStore {
  dbNow(): Promise<Date>;
  heartbeats(): Promise<HeartbeatRow[]>;
  /** Names whose state is PROBLEM. */
  problemNames(): Promise<string[]>;
  ensureState(name: string): Promise<void>;
  /** OK -> PROBLEM in one statement; null when somebody else already did it. */
  claimOpen(name: string): Promise<Claim | null>;
  /** PROBLEM and lastSentAt <= now() - interval -> lastSentAt = now(), in one statement; null when not due or lost. */
  claimRepeat(name: string, repeatMinutes: number): Promise<Claim | null>;
  /** PROBLEM -> OK in one statement (the recovery notice is sent by the winner). */
  claimRecover(name: string): Promise<Claim | null>;
  /** Undo a claim whose send reached nobody. false = the row had moved on (nothing changed). */
  rollback(claim: Claim): Promise<boolean>;
  staffWorld(): Promise<StaffWorld>;
  /** Optional: release the connections (the runtime drops a store whose connection or login failed, so a corrected secret is read next time). */
  close?(): Promise<void>;
}

export interface Target {
  channel: 'SLACK_DM' | 'EMAIL';
  to: string;
  /** Contact.id */
  targetId: string;
}
