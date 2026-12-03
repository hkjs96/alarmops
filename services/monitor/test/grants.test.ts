import { describe, expect, it } from 'vitest';
import { SQL } from '../src/repo.js';
import { checkStatement, parseGrants } from './grantsCheck.js';

// Catches "permission denied for column ..." before production: every statement the watcher's repo module runs is parsed
// and every column it names must be granted to alarmops_monitor in db/sql/roles.sql (the real run is test/pg).
const grants = parseGrants('alarmops_monitor');

describe('db/sql/roles.sql parser', () => {
  it('finds the monitor grants (table level and column level)', () => {
    expect(grants.get('TickHeartbeat')?.select).toBe('all');
    expect(grants.get('MonitorAlertState')?.insert).toBe('all');
    expect([...(grants.get('MonitorAlertState')?.update as Set<string>)].sort()).toEqual(['lastSentAt', 'openedAt', 'state']);
    expect((grants.get('Contact')?.select as Set<string>).has('slackUserId')).toBe(true);
    expect((grants.get('Contact')?.select as Set<string>).has('phone')).toBe(false);
  });
});

describe('checkStatement (the checker itself)', () => {
  it('flags a column that is not granted', () => {
    expect(checkStatement('SELECT "id", "phone" FROM "Contact"', grants)).toEqual(['SELECT Contact.phone']);
    expect(checkStatement('SELECT "email" FROM "User"', grants)).toEqual(['SELECT User.email']);
  });
  it('flags a write outside the UPDATE / INSERT grants', () => {
    expect(checkStatement('UPDATE "MonitorAlertState" SET "name" = $1 WHERE "state" = \'OK\'', grants)).toEqual(['UPDATE MonitorAlertState.name']);
    expect(checkStatement('UPDATE "TickHeartbeat" SET "lastStatus" = \'OK\'', grants)).toEqual(['UPDATE TickHeartbeat.lastStatus']);
    expect(checkStatement('DELETE FROM "MonitorAlertState" WHERE "name" = $1', grants)).toEqual(['DELETE is never granted to alarmops_monitor']);
  });
  it('flags a table with no grant and a statement over two tables', () => {
    expect(checkStatement('SELECT "id" FROM "CloudAccount"', grants)).toEqual(['no grant at all on "CloudAccount"']);
    expect(checkStatement('SELECT a."id" FROM "Contact" a JOIN "User" u ON u."id" = a."userId"', grants)[0]).toMatch(/exactly one table/);
  });
  it('ignores output aliases and string literals', () => {
    expect(checkStatement('SELECT "id" AS "notAColumn" FROM "Contact" WHERE "kind" = \'"phone"\'', grants)).toEqual([]);
  });
  it('accepts INSERT of granted tables and a written column that is not read', () => {
    expect(checkStatement('INSERT INTO "MonitorAlertState"("name","state") VALUES ($1,\'OK\') ON CONFLICT ("name") DO NOTHING', grants)).toEqual([]);
  });
});

describe('every statement of services/monitor/src/repo.ts', () => {
  const entries = Object.entries(SQL);
  it('there are statements to check', () => { expect(entries.length).toBeGreaterThanOrEqual(10); });
  for (const [name, sql] of entries) {
    it(`${name}: all columns granted to alarmops_monitor`, () => {
      expect(checkStatement(sql, grants)).toEqual([]);
    });
  }
  it('never selects what the role is built to keep out: phone, verification via, User.email, googleSub, CloudAccount, tokens', () => {
    const all = Object.values(SQL).join('\n');
    for (const bad of ['"phone"', '"phoneVerifiedAt"', '"emailVerifiedVia"', '"googleSub"', '"CloudAccount"', '"externalId"', 'tokenHash', '"title"']) expect(all).not.toContain(bad);
    expect(/FROM "User"/.test(all) && /"email"/.test(/FROM "User"[^;]*/.exec(all)?.[0] ?? '')).toBe(false);
  });
});
