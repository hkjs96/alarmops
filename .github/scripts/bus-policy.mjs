// Policy helper of the manual bus-allowlist workflow (D-68, #327). Pure functions over the parsed bus resource policy
// plus a small CLI that the workflow calls. Only the statement `acct-<id>` is ever added, replaced or dropped; every other
// statement (also the old CloudFormation one) is carried over unchanged, and that is checked before anything is written.
//
//   MODE=upsert|remove|migrate|check-add|check-remove|check-migrate|check-unchanged POLICY_FILE=<policy text read by describe-event-bus; `None` = no policy, empty = failed read = error>
//   OUT_FILE=<where to write> BEFORE_FILE=<check-unchanged: the policy the change was computed from> WRITTEN_FILE=<check-*: the policy that was written>
//   ACCOUNT_ID=<id> PARTITION=<partition> BUS_ARN=<bus arn> OLD_LIST=<comma list, migrate only> node .github/scripts/bus-policy.mjs
//
// Example account values in docs and comments are written as <12 digits>; real ids never go into the repository.
import { readFileSync, writeFileSync } from 'node:fs';
import { isEntryStrict } from './entry-guard.mjs';
import { isDeepStrictEqual } from 'node:util';

export const SID_PREFIX = 'acct-';
export const LEGACY_SID = 'AllowListedCustomerAccounts';
const ID = /^[0-9]{12}$/;
const VERSION = '2012-10-17';

function assertId(id, what = 'account id') {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error(`${what} must be exactly 12 digits`);
}

const statementsOf = (policy) => (policy && Array.isArray(policy.Statement) ? policy.Statement : []);

/** The one-account statement. The principal is the account root of the partition (built from parts, no literal ARN prefix). */
export function canonicalStatement(accountId, ctx) {
  assertId(accountId);
  return {
    Sid: `${SID_PREFIX}${accountId}`,
    Effect: 'Allow',
    Principal: { AWS: ['arn', ctx.partition, 'iam', '', accountId, 'root'].join(':') },
    Action: 'events:PutEvents',
    Resource: ctx.busArn,
    Condition: {
      StringLike: { 'events:source': ['aws.*'] },
      StringEquals: { 'events:detail-type': ['CloudWatch Alarm State Change', 'AWS API Call via CloudTrail'] },
    },
  };
}

function build(policy, statements) {
  const base = policy && typeof policy === 'object' ? structuredClone(policy) : {};
  return { ...base, Version: base.Version ?? VERSION, Statement: statements };
}

/** Adds or replaces the statement of one account. @returns {{policy: object, changed: boolean}} */
export function upsert(policy, accountId, ctx) {
  const want = canonicalStatement(accountId, ctx);
  const cur = statementsOf(policy);
  const idx = cur.findIndex((s) => s.Sid === want.Sid);
  // EventBridge reads back the singleton source condition as a scalar.
  // Compare only these two exact forms. Keep the original policy intact.
  const stored = structuredClone(want);
  stored.Condition.StringLike['events:source'] = 'aws.*';
  if (idx >= 0 && (isDeepStrictEqual(cur[idx], want) || isDeepStrictEqual(cur[idx], stored)))
    return { policy: build(policy, structuredClone(cur)), changed: false };
  const next = structuredClone(cur);
  if (idx >= 0) next[idx] = want;
  else next.push(want);
  return { policy: build(policy, next), changed: true };
}

/** Drops the statement of one account. @returns {{policy: object, changed: boolean}} */
export function remove(policy, accountId) {
  assertId(accountId);
  const sid = `${SID_PREFIX}${accountId}`;
  const cur = statementsOf(policy);
  const next = structuredClone(cur.filter((s) => s.Sid !== sid));
  return { policy: build(policy, next), changed: next.length !== cur.length };
}

/** Account ids named by the old CloudFormation statement (principal as arn, as bare id, string or list). */
export function legacyAccounts(policy) {
  const out = new Set();
  for (const st of statementsOf(policy)) {
    if (st.Sid !== LEGACY_SID) continue;
    const p = st.Principal;
    const raw = typeof p === 'string' ? [p] : [].concat(p?.AWS ?? []);
    for (const v of raw) {
      const id = ID.test(v) ? v : String(v).split(':')[4];
      if (id && ID.test(id)) out.add(id);
    }
  }
  return [...out];
}

/** One acct-<id> statement per old account; the old statement itself is left for the stack update to remove. */
export function migrate(policy, accountIds, ctx) {
  for (const id of accountIds) assertId(id, 'old allow list entry');
  let cur = policy;
  const added = [];
  for (const id of [...new Set(accountIds)]) {
    const r = upsert(cur, id, ctx);
    if (r.changed) added.push(id);
    cur = r.policy;
  }
  const have = new Set(statementsOf(cur).map((s) => s.Sid));
  const missing = accountIds.filter((id) => !have.has(`${SID_PREFIX}${id}`));
  // The proposed policy can be complete even when the live policy is not.
  const present = new Set(statementsOf(policy).map(s => s.Sid));
  const absent = added.filter(id => !present.has(SID_PREFIX + id)).length;
  const observed = { migrated: new Set(accountIds).size - added.length, missing: absent, different: added.length - absent };
  return { policy: build(policy, statementsOf(cur)), changed: added.length > 0, added, missing, observed };
}

/** Statements other than the target ones must be identical before and after (the write must not touch them). */
export function othersUnchanged(before, after, sids) {
  const skip = new Set(sids);
  const pick = (p) => statementsOf(p).filter((s) => !skip.has(s.Sid));
  return isDeepStrictEqual(pick(before), pick(after));
}

export function checkInputs({ action, accountId, confirm }) {
  if (action === 'migrate') {
    if (accountId || confirm) throw new Error('migrate takes no account id and no confirmation: leave both empty');
    return;
  }
  if (action !== 'add' && action !== 'remove') throw new Error('action must be add, remove or migrate');
  assertId(accountId ?? '', 'account_id');
  if (accountId !== confirm) throw new Error('the confirmation does not match the account id');
}

/**
 * Reads the policy file the workflow filled with `describe-event-bus --query Policy --output text`.
 * Only the text `None` (the CLI's output when the bus has no policy) means "no policy". An empty or missing file means the
 * read failed or produced nothing, and is an error: treating it as an empty bus would make the next write drop every other
 * statement of the bus.
 */
export function parsePolicyText(text) {
  const t = (text ?? '').trim();
  if (!t) throw new Error('the bus policy read returned nothing (a failed describe-event-bus): nothing was written, start a new run (Run workflow, not Re-run)');
  if (t === 'None') return null;
  return JSON.parse(t);
}

function readPolicy(file) {
  if (!file) throw new Error('POLICY_FILE is not set');
  return parsePolicyText(readFileSync(file, 'utf8'));
}

/** Every statement of `written` outside the target ones is still in `now`, unchanged (statements added meanwhile are allowed). */
export function writtenPreserved(written, now, sids) {
  const skip = new Set(sids);
  const have = statementsOf(now);
  return statementsOf(written).filter((s) => !skip.has(s.Sid)).every((s) => have.some((h) => isDeepStrictEqual(h, s)));
}

/** The policy must be the same as the one the run computed its change from (checked right before the write). */
export function sameStatements(a, b) {
  return isDeepStrictEqual(statementsOf(a), statementsOf(b));
}

const acctCount = (p) => statementsOf(p).filter((s) => String(s.Sid).startsWith(SID_PREFIX)).length;

function main(env) {
  const ctx = { partition: env.PARTITION, busArn: env.BUS_ARN };
  const before = readPolicy(env.POLICY_FILE);
  const mode = env.MODE;
  if (mode === 'check-unchanged') {
    // run right before the write: a function call or another run that changed the policy since the read makes the write unsafe
    if (!sameStatements(before, readPolicy(env.BEFORE_FILE))) {
      throw new Error('the bus policy changed since it was read (the allow list function or another run wrote it): nothing was written, start a new run (Run workflow, not Re-run)');
    }
    return;
  }
  const written = ['check-add', 'check-remove', 'check-migrate'].includes(mode) && env.WRITTEN_FILE ? readPolicy(env.WRITTEN_FILE) : undefined;
  const checkWritten = (sids) => {
    // the write replaces the whole policy: what the run wrote besides its targets must still be there
    if (written !== undefined && !writtenPreserved(written, before, sids)) {
      throw new Error('a statement that the write kept is missing from the bus policy now: another writer changed it during the run; compare with CloudTrail, then start a new run (Run workflow, not Re-run)');
    }
  };
  if (mode === 'check-add') {
    // the bus policy as it is now must already hold exactly the canonical statement of the account
    if (upsert(before, env.ACCOUNT_ID, ctx).changed) throw new Error('the statement of the account is missing or differs from the canonical one');
    checkWritten([`${SID_PREFIX}${env.ACCOUNT_ID}`]);
    console.error(`bus policy: acct-${env.ACCOUNT_ID} is present, ${acctCount(before)} account statement(s)`);
    return;
  }
  if (mode === 'check-remove') {
    if (statementsOf(before).some((s) => s.Sid === `${SID_PREFIX}${env.ACCOUNT_ID}`)) throw new Error('the statement of the account is still in the bus policy');
    if (legacyAccounts(before).includes(env.ACCOUNT_ID)) {
      throw new Error('the account is still named by the old CloudFormation statement AllowListedCustomerAccounts: finish H3 and H4 of the migration first (docs/GO-LIVE.md 7-4)');
    }
    checkWritten([`${SID_PREFIX}${env.ACCOUNT_ID}`]);
    console.error(`bus policy: account removed, ${acctCount(before)} account statement(s) left`);
    return;
  }
  let r;
  let sids;
  if (mode === 'upsert') {
    r = upsert(before, env.ACCOUNT_ID, ctx);
    sids = [`${SID_PREFIX}${env.ACCOUNT_ID}`];
  } else if (mode === 'remove') {
    r = remove(before, env.ACCOUNT_ID);
    sids = [`${SID_PREFIX}${env.ACCOUNT_ID}`];
  } else if (mode === 'migrate' || mode === 'check-migrate') {
    const old = [...new Set([...(env.OLD_LIST ?? '').split(',').map((x) => x.trim()).filter(Boolean), ...legacyAccounts(before)])];
    r = migrate(before, old, ctx);
    sids = old.map((id) => `${SID_PREFIX}${id}`);
    const { migrated, missing, different } = r.observed;
    const phase = mode === 'check-migrate' ? 'verified' : 'before write';
    console.error(`${phase}: legacy ${old.length} / migrated ${migrated} / missing ${missing} / different ${different}`);
    if (mode === 'check-migrate') {
      if (r.changed || r.missing.length) throw new Error('account statement verification failed (see missing and different counts)');
      checkWritten(sids);
      return;
    }
    if (r.missing.length) throw new Error('some old accounts have no acct-* statement after the migration');
  } else {
    throw new Error('MODE must be upsert, remove, migrate, check-add, check-remove, check-migrate or check-unchanged');
  }
  if (!othersUnchanged(before, r.policy, sids)) throw new Error('a statement other than the target ones would change');
  if (env.OUT_FILE) writeFileSync(env.OUT_FILE, JSON.stringify(r.policy));
  console.error(`bus policy: ${r.changed ? 'changed' : 'unchanged'}, ${statementsOf(r.policy).length} statement(s) after`);
  process.stdout.write(r.changed ? 'changed' : 'unchanged');
}

if (isEntryStrict(import.meta.url, process.argv[1])) {
  try {
    main(process.env);
  } catch (e) {
    console.error(`::error::${e.message}`);
    process.exit(1);
  }
}
