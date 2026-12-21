// #380: the entry check fails closed. A script that was started by node (argv[1] has the script's own file name) but whose
// real path cannot be matched must stop with exit 1, never exit 0 without doing anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = fileURLToPath(new URL('./', import.meta.url));
const guard = pathToFileURL(join(here, 'entry-guard.mjs')).href;
const SCRIPTS = ['dev-roles.mjs', 'register-tick.mjs', 'check-migration-drift.mjs', 'preflight-aws.mjs', 'preflight-db.mjs', 'preflight-vars.mjs',
  'bus-allowlist.mjs', 'bus-policy.mjs', 'check-console-deploy-env.mjs', 'rollback-console.mjs', 'smoke-console.mjs', 'strip-deploy-env.mjs'];

const probe = (metaFile, argv1) =>
  spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { entryDecision, isEntryStrict } from ${JSON.stringify(guard)};
     const meta = ${JSON.stringify(pathToFileURL(metaFile).href)}; const a = ${JSON.stringify(argv1)};
     console.log(entryDecision(meta, a)); console.log(isEntryStrict(meta, a)); console.log('reached');`], { encoding: 'utf8' });

test('#380 entryDecision: run / import / fail', async () => {
  const { entryDecision } = await import(guard);
  const self = join(here, 'dev-roles.mjs');
  assert.equal(entryDecision(pathToFileURL(self).href, self), 'run');
  assert.equal(entryDecision(pathToFileURL(self).href, join(here, 'dev-roles.test.mjs')), 'import');
  assert.equal(entryDecision(pathToFileURL(self).href, undefined), 'import');
  assert.equal(entryDecision(pathToFileURL(self).href, '/nonexistent-dir/dev-roles.mjs'), 'fail');
  assert.equal(entryDecision(pathToFileURL(self).href, join(here, 'sub', 'dev-roles.mjs')), 'fail');
});

test('#380 isEntryStrict: same file name but no real-path match exits 1 with ::error::entry check failed and no path', () => {
  const r = probe(join(here, 'dev-roles.mjs'), '/secret-dir/dev-roles.mjs');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /::error::entry check failed/);
  assert.doesNotMatch(r.stdout, /entry check failed/); // stdout is captured into $GITHUB_OUTPUT / $(...) by the workflows
  assert.doesNotMatch(r.stdout + r.stderr, /secret-dir/);
  assert.doesNotMatch(r.stdout, /reached/);
});

test('#380 isEntryStrict: imported by a test (other file name) or no argv[1] is not an error', () => {
  for (const a of [join(here, 'dev-roles.test.mjs'), '']) {
    const r = probe(join(here, 'dev-roles.mjs'), a);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /import\nfalse\nreached/);
  }
});

test('#380 isEntryStrict: a symlink to the script still counts as the entry', () => {
  const d = mkdtempSync(join(tmpdir(), 'entry-'));
  try {
    const link = join(d, 'dev-roles.mjs');
    symlinkSync(join(here, 'dev-roles.mjs'), link);
    const r = probe(join(here, 'dev-roles.mjs'), link);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /run\ntrue\nreached/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('#380 static: every direct-run script uses the shared entry check, none compares import.meta.url by string', async () => {
  const { readFileSync } = await import('node:fs');
  for (const f of SCRIPTS) {
    const t = readFileSync(join(here, f), 'utf8');
    assert.match(t, /isEntryStrict\(import\.meta\.url, process\.argv\[1\]\)/, f);
    assert.doesNotMatch(t, /import\.meta\.url === pathToFileURL/, f);
    assert.doesNotMatch(t, /argv\[1\]\s*===\s*fileURLToPath/, f);
  }
  for (const f of [...SCRIPTS, 'pg-guard.mjs']) {
    const t = readFileSync(join(here, f), 'utf8');
    assert.doesNotMatch(t, /\bisEntry\(/, `${f}: calls the fail-open isEntry directly`);
  }
});

test('#380 each script, started as `node script` from a symlink, still runs (not a silent exit 0)', () => {
  const d = mkdtempSync(join(tmpdir(), 'entry-'));
  try {
    const link = join(d, 'preflight-vars.mjs');
    symlinkSync(join(here, 'preflight-vars.mjs'), link);
    const r = spawnSync(process.execPath, [link], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.doesNotMatch(r.stdout + r.stderr, /entry check failed/);
    // With an empty environment preflight-vars really runs: fixed heading, exit 1. A silent exit 0 fails both.
    assert.match(r.stdout, /## preflight: 변수\(central\)/);
    assert.equal(r.status, 1);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// #383: the deploy-console.yml and bus-allowlist.yml scripts. Started through a symlink with an empty environment, each one
// really runs and prints its fixed message / exit code. A silent exit 0 with no output (the old string comparison) fails all of them.
const DEPLOY = [
  ['bus-allowlist.mjs', 1, /ACTION must be add or remove/],
  ['bus-policy.mjs', 1, /POLICY_FILE is not set/],
  ['check-console-deploy-env.mjs', 1, /console deploy environment: CONSOLE_ORIGIN is not set/],
  ['rollback-console.mjs', 2, /usage: rollback-console\.mjs/],
  ['smoke-console.mjs', 2, /smoke: need an https origin/],
  ['strip-deploy-env.mjs', 2, /usage: strip-deploy-env\.mjs/],
  ['console-config.mjs', 1, /console-config \S+ missing-setting/],
];
for (const [name, code, msg] of DEPLOY) {
  test(`#383 ${name}, started from a symlink with an empty environment, runs (not a silent exit 0)`, () => {
    const d = mkdtempSync(join(tmpdir(), 'entry-'));
    try {
      const link = join(d, name);
      symlinkSync(join(here, name), link);
      const r = spawnSync(process.execPath, [link], { encoding: 'utf8', env: { PATH: process.env.PATH } });
      assert.doesNotMatch(r.stdout + r.stderr, /entry check failed/);
      assert.match(r.stdout + r.stderr, msg);
      assert.equal(r.status, code);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
}
