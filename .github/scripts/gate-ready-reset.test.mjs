// node --test .github/scripts/gate-ready-reset.test.mjs   (#394)
// .github/workflows/gate-ready-reset.yml: a new commit on a PR takes `gate:ready` off and puts `gate:needs-ci` on (D-60).
// Text checks need no YAML library. The run: block is also executed here with a fake `gh` so the decision logic is tested.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const text = readFileSync(`${root}.github/workflows/gate-ready-reset.yml`, 'utf8');
const lines = text.split('\n');
const code = lines.filter((l) => !/^\s*#/.test(l)).join('\n'); // comments may mention forbidden words

test('trigger is pull_request synchronize only (no pull_request_target, no other event)', () => {
  assert.match(code, /^on:\s*\n\s+pull_request:\s*\n\s+types:\s*\[\s*synchronize\s*\]\s*$/m);
  assert.doesNotMatch(code, /pull_request_target/);
  assert.doesNotMatch(code, /workflow_run|workflow_dispatch|issue_comment|\bpush:/);
  const onBlock = code.split(/^on:\s*$/m)[1].split(/^\S/m)[0];
  assert.deepEqual([...onBlock.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]), ['pull_request']);
});

test('no checkout and no other action: PR code is never fetched or run', () => {
  assert.doesNotMatch(code, /^\s*(?:-\s+)?uses:/m);
  assert.doesNotMatch(code, /actions\/checkout|github\.event\.pull_request\.head\.(?:ref|repo\.clone)|git (?:fetch|clone|checkout)|\bnpm\b|\bnode\b/);
});

test('permissions: top level empty, the job has only pull-requests: write and issues: write', () => {
  assert.match(code, /^permissions:\s*\{\}\s*$/m);
  const job = code.split(/^jobs:\s*$/m)[1];
  const perm = job.match(/^ {4}permissions:\s*\n((?: {6}\S.*\n)+)/m);
  assert.ok(perm, 'job-level permissions block');
  const entries = perm[1].trim().split('\n').map((l) => l.trim());
  assert.deepEqual(entries.sort(), ['issues: write', 'pull-requests: write']);
  assert.equal((code.match(/^\s*permissions:/gm) || []).length, 2, 'exactly the top-level and the one job block');
});

test('no ${{ }} expression inside the run: block (values reach the script through env:)', () => {
  assert.doesNotMatch(runBlock(), /\$\{\{/);
});

test('label names, one comment, and the new head sha are in the script', () => {
  const r = runBlock();
  assert.match(r, /gate:ready|gate%3Aready/);
  assert.match(r, /gate:needs-ci/);
  assert.match(r, /issues\/\$\{?PR_NUMBER\}?\/comments/);
  assert.match(code, /HEAD_SHA:\s*\$\{\{\s*github\.event\.pull_request\.head\.sha\s*\}\}/);
  assert.match(code, /concurrency:/);
});

function runBlock() {
  const i = lines.findIndex((l) => /^\s+run:\s*\|\s*$/.test(l));
  assert.ok(i >= 0, 'a run: | block');
  const indent = lines[i].search(/\S/);
  const body = [];
  for (let j = i + 1; j < lines.length; j++) {
    if (lines[j].trim() !== '' && lines[j].search(/\S/) <= indent) break;
    body.push(lines[j]);
  }
  const strip = body.find((l) => l.trim() !== '').search(/\S/);
  return body.map((l) => l.slice(strip)).join('\n');
}

// Fake gh: logs every call; GET labels answers FAKE_LABELS (newline separated); FAKE_FAIL=<call-kind>:<message> makes that kind fail.
function fakeGh() {
  const dir = mkdtempSync(join(tmpdir(), 'fake-gh-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), `#!/bin/bash
echo "$*" >> "$FAKE_LOG"
kind=other
case "$*" in
  *"-X POST"*"/labels"*) kind=add ;;
  *"-X DELETE"*"/labels/"*) kind=remove ;;
  *"-X POST"*"/comments"*) kind=comment ;;
  *"/labels"*) kind=list ;;
esac
if [ "$kind" = "list" ]; then printf '%s\\n' "$FAKE_LABELS"; exit 0; fi
if [ -n "\${FAKE_FAIL:-}" ] && [ "\${FAKE_FAIL%%:*}" = "$kind" ]; then echo "\${FAKE_FAIL#*:}" >&2; exit 1; fi
exit 0
`, { mode: 0o755 });
  return { dir, bin, log: join(dir, 'calls.log') };
}
function exec(env) {
  const g = fakeGh();
  const script = join(g.dir, 'run.sh');
  writeFileSync(script, runBlock());
  const r = spawnSync('bash', ['-eo', 'pipefail', script], {
    encoding: 'utf8',
    env: {
      PATH: `${g.bin}:${process.env.PATH}`, FAKE_LOG: g.log, GH_TOKEN: 'x', REPO: 'o/r', HEAD_REPO: 'o/r', PR_NUMBER: '7',
      HEAD_SHA: 'b'.repeat(40), FAKE_LABELS: '', ...env,
    },
  });
  const calls = existsSync(g.log) ? readFileSync(g.log, 'utf8').trim().split('\n').filter(Boolean) : [];
  return { code: r.status, out: r.stdout, err: r.stderr, calls };
}

test('behaviour: gate:ready present -> needs-ci added, ready removed, one comment with the head sha', () => {
  const r = exec({ FAKE_LABELS: 'gate:ready\nrisk:low' });
  assert.equal(r.code, 0, r.err);
  const w = r.calls.filter((c) => /-X (POST|DELETE)/.test(c));
  assert.equal(w.length, 3, r.calls.join('\n'));
  assert.ok(w.some((c) => /-X POST .*issues\/7\/labels/.test(c) && c.includes('gate:needs-ci')));
  assert.ok(w.some((c) => /-X DELETE .*issues\/7\/labels\/gate%3Aready/.test(c)));
  const comments = w.filter((c) => /issues\/7\/comments/.test(c));
  assert.equal(comments.length, 1);
  assert.ok(comments[0].includes('b'.repeat(40)));
  assert.ok(w.findIndex((c) => c.includes('gate:needs-ci')) < w.findIndex((c) => c.includes('gate%3Aready')), 'needs-ci first so the PR is never without a gate label');
});

test('behaviour: no gate:ready -> nothing is written, no comment', () => {
  for (const labels of ['', 'gate:needs-ci', 'gate:blocked\ngate:in-progress', 'gate:ready-not\nxgate:ready']) {
    const r = exec({ FAKE_LABELS: labels });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.calls.filter((c) => /-X (POST|DELETE)/.test(c)), [], labels);
  }
});

test('behaviour: fork PR -> skipped with a notice, no gh call, success', () => {
  const r = exec({ FAKE_LABELS: 'gate:ready', HEAD_REPO: 'someone/fork' });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.calls, []);
  assert.match(r.out, /::notice::/);
});

test('behaviour: read-only token (403) on a write -> warning, job still succeeds', () => {
  for (const kind of ['add', 'remove', 'comment']) {
    const r = exec({ FAKE_LABELS: 'gate:ready', FAKE_FAIL: `${kind}:gh: Resource not accessible by integration (HTTP 403)` });
    assert.equal(r.code, 0, `${kind}: ${r.err}`);
    assert.match(r.out, /::warning::/, kind);
  }
});

test('behaviour: any other write failure fails the job (a stale ready label must not go unnoticed)', () => {
  for (const kind of ['add', 'comment']) {
    const r = exec({ FAKE_LABELS: 'gate:ready', FAKE_FAIL: `${kind}:gh: Server Error (HTTP 500)` });
    assert.notEqual(r.code, 0, kind);
  }
});

test('behaviour: ready already removed by someone else (404 on remove) is not an error', () => {
  const r = exec({ FAKE_LABELS: 'gate:ready', FAKE_FAIL: 'remove:gh: Label does not exist (HTTP 404)' });
  assert.equal(r.code, 0, r.err);
});

test('behaviour: malformed PR number or sha is rejected before any write', () => {
  for (const env of [{ PR_NUMBER: '7; rm -rf x' }, { HEAD_SHA: 'zzz' }, { PR_NUMBER: '' }]) {
    const r = exec({ FAKE_LABELS: 'gate:ready', ...env });
    assert.notEqual(r.code, 0, JSON.stringify(env));
    assert.deepEqual(r.calls.filter((c) => /-X (POST|DELETE)/.test(c)), []);
  }
});
