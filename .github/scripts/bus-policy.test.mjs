// node --test .github/scripts/bus-policy.test.mjs
//
// Tests of .github/scripts/bus-policy.mjs, the policy helper of the manual bus-allowlist workflow (D-68, #327).
// Expected values come from the issue and from infra/test/fixtures/bus_statement_acct.json (the canonical statement, shared with
// the Python function test), not from the script's output.
//
// Interface fixed here (the script exports these; ctx = { partition, busArn }, policy = parsed object or null/undefined when the bus has no policy):
//   SID_PREFIX                                   'acct-'
//   canonicalStatement(accountId, ctx)           the one-account statement
//   upsert(policy, accountId, ctx)               -> { policy, changed }   only the statement acct-<id> is added or replaced
//   remove(policy, accountId)                    -> { policy, changed }   only the statement acct-<id> is dropped
//   migrate(policy, accountIds, ctx)             -> { policy, changed, added: string[], missing: string[] | number }
//                                                   one acct-<id> statement per old AllowedAccountIds account; others untouched
//   checkInputs({ action, accountId, confirm })  throws on bad input; add/remove need a 12-digit id equal to confirm,
//                                                migrate needs both empty
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as policy from './bus-policy.mjs';

const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../../infra/test/fixtures/bus_statement_acct.json', import.meta.url)), 'utf8'));
const ACCT = '111122223333';
const OTHER = '222233334444';
const THIRD = '333344445555';
const BUS = 'arn:aws:events:ap-northeast-2:999988887777:event-bus/alarmops-central';
const ctx = { partition: 'aws', busArn: BUS };
const root = (p, a) => `arn:${p}:iam::${a}:root`;

/** The expected statement of an account, derived from the fixture by changing only the account and the partition. */
function expected(account, partition = 'aws', busArn = BUS) {
  const st = structuredClone(fixture);
  st.Sid = `acct-${account}`;
  st.Principal = { AWS: root(partition, account) };
  st.Resource = busArn;
  return st;
}

const legacy = (...accounts) => ({
  Sid: 'AllowListedCustomerAccounts',
  Effect: 'Allow',
  Principal: { AWS: accounts.map((a) => root('aws', a)) },
  Action: 'events:PutEvents',
  Resource: BUS,
  Condition: structuredClone(fixture.Condition),
});
const wrap = (...statements) => ({ Version: '2012-10-17', Statement: statements });

test('the fixture itself is narrow: aws.* sources, two detail types, no wildcard principal', () => {
  assert.equal(fixture.Effect, 'Allow');
  assert.equal(fixture.Action, 'events:PutEvents');
  assert.deepEqual(fixture.Condition.StringLike['events:source'], ['aws.*']);
  assert.deepEqual(fixture.Condition.StringEquals['events:detail-type'], ['CloudWatch Alarm State Change', 'AWS API Call via CloudTrail']);
  assert.equal(JSON.stringify(fixture.Principal).includes('*'), false);
});

test('the canonical statement equals the fixture exactly', () => {
  assert.equal(policy.SID_PREFIX, 'acct-');
  assert.deepEqual(policy.canonicalStatement(ACCT, ctx), fixture);
});

test('the canonical statement keeps the narrow Condition and has no * in the Principal', () => {
  const st = policy.canonicalStatement(ACCT, ctx);
  assert.deepEqual(st.Condition, {
    StringLike: { 'events:source': ['aws.*'] },
    StringEquals: { 'events:detail-type': ['CloudWatch Alarm State Change', 'AWS API Call via CloudTrail'] },
  });
  assert.equal(JSON.stringify(st.Principal).includes('*'), false);
  assert.equal(st.Action, 'events:PutEvents');
  assert.equal(st.Effect, 'Allow');
});

test('the principal and the bus follow the partition', () => {
  const cn = { partition: 'aws-cn', busArn: BUS.replace('arn:aws:', 'arn:aws-cn:') };
  assert.deepEqual(policy.canonicalStatement(ACCT, cn), expected(ACCT, 'aws-cn', cn.busArn));
  assert.equal(policy.canonicalStatement(ACCT, cn).Principal.AWS, `arn:aws-cn:iam::${ACCT}:root`);
});

test('upsert into an empty bus policy creates the policy with that one statement', () => {
  for (const empty of [null, undefined]) {
    const r = policy.upsert(empty, ACCT, ctx);
    assert.equal(r.changed, true);
    assert.equal(r.policy.Version, '2012-10-17');
    assert.deepEqual(r.policy.Statement, [fixture]);
  }
});

test('upsert changes nothing but the target statement and keeps the order of the others', () => {
  const before = wrap(legacy(OTHER), expected(OTHER), expected(THIRD));
  const snapshot = structuredClone(before);
  const r = policy.upsert(before, ACCT, ctx);
  assert.equal(r.changed, true);
  assert.deepEqual(before, snapshot, 'the input policy is not mutated');
  assert.equal(r.policy.Version, '2012-10-17');
  assert.deepEqual(r.policy.Statement.filter((s) => s.Sid !== `acct-${ACCT}`), before.Statement);
  assert.deepEqual(r.policy.Statement.filter((s) => s.Sid === `acct-${ACCT}`), [fixture]);
  assert.equal(r.policy.Statement.length, before.Statement.length + 1);
});

test('upsert of an identical statement is a no-op', () => {
  const before = wrap(legacy(OTHER), fixture);
  const r = policy.upsert(before, ACCT, ctx);
  assert.equal(r.changed, false);
  assert.deepEqual(r.policy, before);
});

test('upsert replaces a widened statement of the same Sid and nothing else', () => {
  const widened = { ...structuredClone(fixture), Principal: { AWS: '*' } };
  delete widened.Condition;
  const others = [legacy(OTHER), expected(THIRD)];
  const r = policy.upsert(wrap(widened, ...others), ACCT, ctx);
  assert.equal(r.changed, true);
  assert.deepEqual(r.policy.Statement.filter((s) => s.Sid === `acct-${ACCT}`), [fixture]);
  assert.deepEqual(r.policy.Statement.filter((s) => s.Sid !== `acct-${ACCT}`), others);
});

test('remove drops only the target statement', () => {
  const others = [legacy(OTHER), expected(OTHER), expected(THIRD)];
  const before = wrap(...others.slice(0, 2), expected(ACCT), others[2]);
  const snapshot = structuredClone(before);
  const r = policy.remove(before, ACCT);
  assert.equal(r.changed, true);
  assert.deepEqual(before, snapshot, 'the input policy is not mutated');
  assert.deepEqual(r.policy.Statement, others);
  assert.equal(r.policy.Version, '2012-10-17');
});

test('remove of an account that has no statement is a no-op (also on an empty policy)', () => {
  const before = wrap(legacy(ACCT), expected(OTHER));
  const r = policy.remove(before, ACCT);
  assert.equal(r.changed, false);
  assert.deepEqual(r.policy.Statement, before.Statement);
  for (const empty of [null, undefined]) {
    assert.equal(policy.remove(empty, ACCT).changed, false);
  }
});

test('remove does not touch the old CloudFormation statement even if it names the account', () => {
  const before = wrap(legacy(ACCT, OTHER), expected(ACCT));
  const r = policy.remove(before, ACCT);
  assert.deepEqual(r.policy.Statement, [legacy(ACCT, OTHER)]);
});

test('add then remove returns to the starting policy', () => {
  const start = wrap(legacy(OTHER), expected(THIRD));
  const added = policy.upsert(start, ACCT, ctx).policy;
  assert.deepEqual(policy.remove(added, ACCT).policy, start);
});

test('migration counters distinguish live missing, different and matching statements before any repair', () => {
  const wrong = policy.canonicalStatement(ACCT, ctx);
  wrong.Action = '*';
  const ids = [ACCT, OTHER, ACCT];
  const plan = policy.migrate(wrap(wrong), ids, ctx);
  assert.deepEqual(plan.observed, { migrated: 0, missing: 1, different: 1 });
  assert.deepEqual(policy.migrate(plan.policy, ids, ctx).observed, { migrated: 2, missing: 0, different: 0 });
});

test('EventBridge singleton source readback is unchanged for add and migrate, without relaxing other fields', () => {
  const st = policy.canonicalStatement(ACCT, ctx);
  st.Condition.StringLike['events:source'] = 'aws.*';
  const before = wrap(st);
  assert.equal(policy.upsert(before, ACCT, ctx).changed, false);
  const result = policy.migrate(before, [ACCT], ctx);
  assert.equal(result.changed, false);
  assert.deepEqual(result.policy, before);
  for (const value of ['*', ['aws.*', '*'], null]) {
    const changed = structuredClone(st);
    changed.Condition.StringLike['events:source'] = value;
    assert.equal(policy.upsert(wrap(changed), ACCT, ctx).changed, true);
  }
  st.Action = '*';
  assert.equal(policy.migrate(before, [ACCT], ctx).changed, true);
});

test('with a scalar events:source, a different Principal or detail-type is still rewritten (add and migrate verification)', () => {
  const scalar = () => {
    const st = policy.canonicalStatement(ACCT, ctx);
    st.Condition.StringLike['events:source'] = 'aws.*';
    return st;
  };
  assert.equal(policy.upsert(wrap(scalar()), ACCT, ctx).changed, false, 'control: the scalar form alone is accepted');
  const variants = {
    'another account': (st) => { st.Principal = { AWS: root('aws', OTHER) }; },
    'wildcard principal': (st) => { st.Principal = { AWS: '*' }; },
    'narrower detail-type': (st) => { st.Condition.StringEquals['events:detail-type'] = ['CloudWatch Alarm State Change']; },
    'other detail-type': (st) => { st.Condition.StringEquals['events:detail-type'] = ['CloudWatch Alarm State Change', 'Other']; },
  };
  for (const [name, mutate] of Object.entries(variants)) {
    const st = scalar();
    mutate(st);
    const before = wrap(st);
    assert.equal(policy.upsert(before, ACCT, ctx).changed, true, `upsert: ${name}`);
    const m = policy.migrate(before, [ACCT], ctx);
    assert.equal(m.changed, true, `migrate (check-migrate fails on changed): ${name}`);
    assert.deepEqual(m.observed, { migrated: 0, missing: 0, different: 1 }, name);
  }
});

test('migrate turns every old AllowedAccountIds account into an acct-* statement and reports no missing account', () => {
  const old = [ACCT, OTHER, THIRD];
  const before = wrap(legacy(...old));
  const r = policy.migrate(before, old, ctx);
  assert.equal(r.changed, true);
  const missing = Array.isArray(r.missing) ? r.missing.length : r.missing;
  assert.equal(missing, 0);
  for (const a of old) {
    assert.deepEqual(r.policy.Statement.filter((s) => s.Sid === `acct-${a}`), [expected(a)], a);
  }
  assert.deepEqual([...r.added].sort(), [...old].sort());
  // the old statement stays: the stack update removes it later; migrate never edits it
  assert.deepEqual(r.policy.Statement.filter((s) => s.Sid === 'AllowListedCustomerAccounts'), [legacy(...old)]);
  assert.equal(r.policy.Statement.length, 1 + old.length);
});

test('migrate keeps other statements, skips accounts that already have the statement, and is idempotent', () => {
  const old = [ACCT, OTHER];
  const before = wrap(legacy(...old), expected(OTHER), expected(THIRD));
  const r = policy.migrate(before, old, ctx);
  assert.deepEqual([...r.added], [ACCT]);
  assert.deepEqual(r.policy.Statement.filter((s) => s.Sid === `acct-${THIRD}`), [expected(THIRD)]);
  const again = policy.migrate(r.policy, old, ctx);
  assert.equal(again.changed, false);
  assert.deepEqual(again.policy, r.policy);
  assert.equal(Array.isArray(again.missing) ? again.missing.length : again.missing, 0);
});

test('migrate with an empty old list changes nothing', () => {
  const before = wrap(expected(OTHER));
  const r = policy.migrate(before, [], ctx);
  assert.equal(r.changed, false);
  assert.deepEqual(r.policy, before);
});

test('migrate refuses an old list entry that is not a 12-digit account id', () => {
  for (const bad of ['1234', 'abcdefghijkl', '1111222233334', '']) {
    assert.throws(() => policy.migrate(wrap(), [ACCT, bad], ctx), undefined, bad);
  }
});

test('checkInputs: add and remove need a 12-digit account id that equals confirm', () => {
  for (const action of ['add', 'remove']) {
    assert.doesNotThrow(() => policy.checkInputs({ action, accountId: ACCT, confirm: ACCT }));
    for (const accountId of ['', '123', '1111222233334', 'abcdefghijkl', `${ACCT},${OTHER}`, `${ACCT}\n`]) {
      assert.throws(() => policy.checkInputs({ action, accountId, confirm: accountId }), undefined, `${action} ${accountId}`);
    }
    assert.throws(() => policy.checkInputs({ action, accountId: ACCT, confirm: OTHER }));
    assert.throws(() => policy.checkInputs({ action, accountId: ACCT, confirm: '' }));
    assert.throws(() => policy.checkInputs({ action, accountId: ACCT }));
  }
});

test('checkInputs: migrate runs only with an empty account id and an empty confirm', () => {
  assert.doesNotThrow(() => policy.checkInputs({ action: 'migrate', accountId: '', confirm: '' }));
  assert.doesNotThrow(() => policy.checkInputs({ action: 'migrate' }));
  assert.throws(() => policy.checkInputs({ action: 'migrate', accountId: ACCT, confirm: '' }));
  assert.throws(() => policy.checkInputs({ action: 'migrate', accountId: '', confirm: ACCT }));
  assert.throws(() => policy.checkInputs({ action: 'migrate', accountId: ACCT, confirm: ACCT }));
});

test('checkInputs: only remove, add and migrate are actions', () => {
  for (const action of ['update', 'sync', 'ADD', '', undefined, null]) {
    assert.throws(() => policy.checkInputs({ action, accountId: ACCT, confirm: ACCT }), undefined, String(action));
  }
});
