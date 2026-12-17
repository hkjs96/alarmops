/**
 * #332 on the SQL store: the write after a successful DM. A retry-safe database failure (40P01, 40001, 55P03, 57014) is 503 BUSY with
 * Retry-After and rolls back the Contact AND the audit row; a unique violation (23505) is NOT_LINKED already_linked (stage write) with the
 * Contact unchanged and one failure audit. Runs on PGlite and on Postgres. The fake Slack answers; nothing leaves the process.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi, type ApiDeps, type ApiResponse } from '../../api/src/index.js';
import { cworld } from '../../api/test/contract/apiContract.js';
import { FakeSlack, OK_EMAIL, SLACK_CLOCK0, SLACK_DOMAINS, SLACK_OK_CONTACT, slackSeed } from '../../api/test/contract/slackAutoLinkContract.js';
import { body } from '../../api/test/helpers.js';
import { SqlApiStore, type SqlClient, type SqlExecutor } from '../src/index.js';
import { openTestDb, type TestDb } from './db.js';
import { sqlFixture } from './sqlFixture.js';

let db: TestDb;
beforeAll(async () => { db = await openTestDb(); }, 120_000);
afterAll(async () => { await db?.close(); });

/** A client whose transactions fail with a Postgres error code at the first statement matching `when` (really rolled back). */
function failing(client: SqlClient, code: string, when: RegExp, constraint?: string): SqlClient {
  return {
    ...client,
    query: (t, p) => client.query(t, p),
    now: () => client.now(),
    transaction: (fn) => client.transaction((tx: SqlExecutor) => fn({
      query: (t, p) => { if (when.test(t)) throw Object.assign(new Error(`simulated ${code}`), { code, ...(constraint ? { constraint } : {}) }); return tx.query(t as never, p as never) as never; },
    })),
  } as SqlClient;
}
const header = (r: ApiResponse, name: string): string | undefined => Object.entries(r.headers).find(([k]) => k.toLowerCase() === name)?.[1] as string | undefined;
const WRITE = /UPDATE "Contact"/;
const ADMIN = { userId: 'usr_root', name: 'Root', kind: 'INTERNAL' as const, customerIds: '*' as const, role: 'ADMIN' as const };

async function attempt(code: string, constraint?: string) {
  const slack = new FakeSlack();
  const clock = SLACK_CLOCK0;
  const w = await cworld((seed) => sqlFixture(db, seed), slackSeed, { now: () => clock });
  try {
    const row = async () => JSON.stringify(await w.fx.contactRow!(SLACK_OK_CONTACT));
    const before = await row();
    const auditsBefore = (await w.fx.audits()).length;
    const deps: ApiDeps = { repo: new SqlApiStore(failing(db.client, code, WRITE, constraint)), now: () => clock, slackLookup: slack.port, staffEmailDomains: SLACK_DOMAINS } as unknown as ApiDeps;
    const r = await createApi(deps).handle({ method: 'POST', path: `/staff/${SLACK_OK_CONTACT}/slack-lookup`, auth: ADMIN, requestId: 'req_busy' });
    return { r, slack, unchanged: (await row()) === before, audits: await w.fx.audits(), auditsBefore };
  } finally { await w.fx.close(); }
}

describe('the write after the DM on the SQL store', () => {
  it.each(['40P01', '40001', '55P03', '57014'])('%s: 503 BUSY with Retry-After; the Contact and the audit are rolled back (no row at all)', async (code) => {
    const o = await attempt(code);
    expect([o.r.status, body(o.r).error.code]).toEqual([503, 'BUSY']);
    expect(Number(header(o.r, 'retry-after'))).toBeGreaterThanOrEqual(1);
    expect(o.unchanged).toBe(true);
    expect(o.audits).toHaveLength(o.auditsBefore);
    expect(o.slack.dms).toHaveLength(1);
    expect(JSON.stringify(o.r.body)).not.toContain(OK_EMAIL);
  });

  it('23505 from the database itself on the Slack id index: 200 NOT_LINKED already_linked (stage write); Contact unchanged; ONE failure audit', async () => {
    const o = await attempt('23505', 'Contact_slackUserId_key');
    expect([o.r.status, body(o.r)]).toEqual([200, { result: 'NOT_LINKED', reason: 'already_linked' }]);
    expect(o.unchanged).toBe(true);
    const failed = o.audits.filter((a) => a.action === 'contact.slack_link_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.after).toMatchObject({ stage: 'write', reason: 'already_linked' });
    expect(o.audits.filter((a) => a.action === 'contact.slack_linked')).toHaveLength(0);
  });

  it('a 22P02 is a 500, not BUSY and not NOT_LINKED (an unknown failure is not hidden)', async () => {
    const o = await attempt('22P02');
    expect(o.r.status).toBe(500);
    expect(o.unchanged).toBe(true);
  });
});
