// Guards of the manual bus-allowlist workflow against losing statements (D-68, #327):
//  - a failed/empty read of the bus policy is an error, only the CLI text `None` means "no policy"
//  - the policy is re-read right before the write and the run stops if it changed
//  - after the write, every statement the run kept must still be there
// Example account ids here are made-up test values.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as policy from './bus-policy.mjs';

const SCRIPT = fileURLToPath(new URL('./bus-policy.mjs', import.meta.url));
const A = '111122223333';
const B = '444455556666';
const C = '777788889999';
const ctx = { partition: 'aws', busArn: 'arn:aws:events:xx:1:event-bus/b' };
const st = (id) => policy.canonicalStatement(id, ctx);
const wrap = (...s) => ({ Version: '2012-10-17', Statement: s });
const dir = mkdtempSync(join(tmpdir(), 'busp-'));

function put(name, text) {
  const f = join(dir, name);
  writeFileSync(f, typeof text === 'string' ? text : JSON.stringify(text));
  return f;
}
function run(env) {
  const r = spawnSync(process.execPath, [SCRIPT], { env: { PATH: process.env.PATH, PARTITION: ctx.partition, BUS_ARN: ctx.busArn, ...env }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('parsePolicyText: only None means no policy; empty text is an error', () => {
  assert.equal(policy.parsePolicyText('None\n'), null);
  assert.deepEqual(policy.parsePolicyText(JSON.stringify(wrap())), wrap());
  for (const bad of ['', '  \n', undefined, null]) assert.throws(() => policy.parsePolicyText(bad), undefined, String(bad));
  assert.throws(() => policy.parsePolicyText('not json'));
});

test('an empty policy file stops every mode instead of being read as an empty bus', () => {
  const empty = put('empty.json', '');
  for (const MODE of ['upsert', 'remove', 'migrate', 'check-add', 'check-remove', 'check-migrate']) {
    const r = run({ MODE, POLICY_FILE: empty, ACCOUNT_ID: A, OUT_FILE: join(dir, 'out.json') });
    assert.notEqual(r.code, 0, MODE);
  }
});

test('None still means an empty bus: add writes the one statement', () => {
  const none = put('none.json', 'None\n');
  const out = join(dir, 'after-none.json');
  const r = run({ MODE: 'upsert', POLICY_FILE: none, ACCOUNT_ID: A, OUT_FILE: out });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, 'changed');
});

test('check-unchanged passes for the same policy and stops when the policy changed since the read', () => {
  const before = put('b1.json', wrap(st(A)));
  const same = put('s1.json', wrap(st(A)));
  const changed = put('c1.json', wrap(st(A), st(B)));
  assert.equal(run({ MODE: 'check-unchanged', POLICY_FILE: same, BEFORE_FILE: before }).code, 0);
  const r = run({ MODE: 'check-unchanged', POLICY_FILE: changed, BEFORE_FILE: before });
  assert.notEqual(r.code, 0);
  assert.match(r.err, /changed since it was read/);
  // an empty re-read is not "unchanged" either
  assert.notEqual(run({ MODE: 'check-unchanged', POLICY_FILE: put('e1.json', ''), BEFORE_FILE: before }).code, 0);
});

test('check-add stops when a statement the run kept is gone after the write, and allows statements added meanwhile', () => {
  const written = put('w.json', wrap(st(B), st(A)));
  const lost = put('lost.json', wrap(st(A)));
  const extra = put('extra.json', wrap(st(B), st(A), st(C)));
  const r = run({ MODE: 'check-add', POLICY_FILE: lost, WRITTEN_FILE: written, ACCOUNT_ID: A });
  assert.notEqual(r.code, 0);
  assert.match(r.err, /missing from the bus policy now/);
  assert.equal(run({ MODE: 'check-add', POLICY_FILE: extra, WRITTEN_FILE: written, ACCOUNT_ID: A }).code, 0);
});

test('check-remove with a failed (empty) read is an error, not a false success', () => {
  const written = put('w2.json', wrap(st(B)));
  assert.notEqual(run({ MODE: 'check-remove', POLICY_FILE: put('e2.json', ''), WRITTEN_FILE: written, ACCOUNT_ID: A }).code, 0);
  assert.equal(run({ MODE: 'check-remove', POLICY_FILE: put('ok2.json', wrap(st(B))), WRITTEN_FILE: written, ACCOUNT_ID: A }).code, 0);
  assert.notEqual(run({ MODE: 'check-remove', POLICY_FILE: put('gone.json', wrap()), WRITTEN_FILE: written, ACCOUNT_ID: A }).code, 0);
});

test('check-remove fails when the old CloudFormation statement still names the account', () => {
  const written = put('w3.json', wrap(st(B)));
  const old = (...ids) => ({ Sid: 'AllowListedCustomerAccounts', Effect: 'Allow', Principal: { AWS: ids.map((i) => `arn:aws:iam::${i}:root`) }, Action: 'events:PutEvents', Resource: ctx.busArn });
  const r = run({ MODE: 'check-remove', POLICY_FILE: put('legacy-left.json', wrap(old(A), st(B))), WRITTEN_FILE: written, ACCOUNT_ID: A });
  assert.notEqual(r.code, 0);
  assert.match(r.err, /AllowListedCustomerAccounts/);
  // the old statement without the account does not block
  assert.equal(run({ MODE: 'check-remove', POLICY_FILE: put('legacy-other.json', wrap(old(C), st(B))), WRITTEN_FILE: written, ACCOUNT_ID: A }).code, 0);
});

test('writtenPreserved and sameStatements', () => {
  assert.equal(policy.writtenPreserved(wrap(st(A), st(B)), wrap(st(B)), [`acct-${A}`]), true);
  assert.equal(policy.writtenPreserved(wrap(st(A), st(B)), wrap(st(A)), [`acct-${A}`]), false);
  assert.equal(policy.sameStatements(null, wrap()), true);
  assert.equal(policy.sameStatements(wrap(st(A)), wrap(st(B))), false);
});

test('check-migrate (main path): different 1 exits 1 with the counts and the message, and prints no account id', () => {
  const bad = st(A);
  bad.Action = '*';
  const r = run({ MODE: 'check-migrate', POLICY_FILE: put('cm-diff.json', wrap(bad)), OLD_LIST: A });
  assert.equal(r.code, 1);
  assert.ok(r.err.includes('verified: legacy 1 / migrated 0 / missing 0 / different 1'), r.err);
  assert.ok(r.err.includes('account statement verification failed (see missing and different counts)'), r.err);
  assert.equal((r.err + r.out).includes(A), false, 'no account id in the output');
});

test('check-migrate (main path): missing 1 exits 1 with missing 1 / different 0', () => {
  const r = run({ MODE: 'check-migrate', POLICY_FILE: put('cm-miss.json', wrap(st(B))), OLD_LIST: A });
  assert.equal(r.code, 1);
  assert.ok(r.err.includes('verified: legacy 1 / migrated 0 / missing 1 / different 0'), r.err);
  assert.ok(r.err.includes('account statement verification failed (see missing and different counts)'), r.err);
  assert.equal((r.err + r.out).includes(A), false, 'no account id in the output');
});

test('check-migrate (main path): a scalar-source-only statement passes with exit 0 and missing 0 / different 0', () => {
  const scalar = st(A);
  scalar.Condition.StringLike['events:source'] = 'aws.*';
  const r = run({ MODE: 'check-migrate', POLICY_FILE: put('cm-ok.json', wrap(scalar)), OLD_LIST: A });
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes('verified: legacy 1 / migrated 1 / missing 0 / different 0'), r.err);
});

// #470: a re-run of bus-allowlist is refused (#467), so the three errors must point at a new run.
test('#470 the three "start over" errors say: start a new run with Run workflow', () => {
  const written = put('r-w.json', wrap(st(B), st(A)));
  const cases = [
    ['empty read', 'the bus policy read returned nothing', { MODE: 'upsert', POLICY_FILE: put('r-empty.json', ''), ACCOUNT_ID: A, OUT_FILE: join(dir, 'r-out.json') }],
    ['check-unchanged', 'the bus policy changed since it was read',
      { MODE: 'check-unchanged', POLICY_FILE: put('r-changed.json', wrap(st(A), st(B))), BEFORE_FILE: put('r-before.json', wrap(st(A))) }],
    ['statement lost', 'a statement that the write kept is missing', { MODE: 'check-add', POLICY_FILE: put('r-lost.json', wrap(st(A))), WRITTEN_FILE: written, ACCOUNT_ID: A }],
  ];
  for (const [label, prefix, env] of cases) {
    const r = run(env);
    assert.equal(r.code, 1, `${label}: ${r.err}`);
    assert.ok(r.err.includes(`::error::${prefix}`), `${label}: ${r.err}`);
    assert.match(r.err, /Run workflow/, `${label}: ${r.err}`);
    assert.match(r.err, /\bnew\b/i, `${label}: ${r.err}`);
    assert.doesNotMatch(r.err + r.out, /run it again/i, label);
  }
});
