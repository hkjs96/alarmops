// node --test .github/scripts/console-config.test.mjs
// deploy-console's use of config/production.json (D-69, issue #333 PR A): overlap check, final env check, the file the build reads,
// and the `vercel deploy --prebuilt --env NAME` call. No real Vercel call: a fake CLI script stands in.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync, copyFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildDeployArgs, findOverlap, finalEnvProblems, overlapMessage, runDeploy, writeConfigEnv } from './console-config.mjs';
import { parseEnvFile } from './check-console-deploy-env.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = fileURLToPath(new URL('./console-config.mjs', import.meta.url));
const schemaSrc = join(root, 'config', 'schema.json');

const CONFIG = () => ({
  SSO_ALLOWED_DOMAINS: 'example.com',
  console: {
    CONSOLE_ORIGIN: 'https://console.example.com',
    TRUSTED_PROXY: '1',
    GOOGLE_CLIENT_ID: '1234567890-abcdefg.apps.googleusercontent.com',
    DATABASE_POOLER: 'transaction',
    centralOutputs: 'skip',
  },
});
const ENVV = {
  SSO_ALLOWED_DOMAINS: 'example.com',
  CONSOLE_ORIGIN: 'https://console.example.com',
  TRUSTED_PROXY: '1',
  GOOGLE_CLIENT_ID: '1234567890-abcdefg.apps.googleusercontent.com',
  DATABASE_POOLER: 'transaction',
};
function dir() {
  const d = mkdtempSync(join(tmpdir(), 'cc-'));
  copyFileSync(schemaSrc, join(d, 'schema.json'));
  return d;
}
function cfgFile(cfg = CONFIG()) {
  const d = dir();
  const f = join(d, 'production.json');
  writeFileSync(f, JSON.stringify(cfg));
  return f;
}
function cli(args, env = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  return { status: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
}

// ---- overlap -----------------------------------------------------------------------------------------------------

const VALUE = 'sentinel-value-93';
const pull = (lines) => ['# Created by Vercel CLI', ...lines, ''].join('\n');

test('overlap: console-managed names found in the pulled file, [SENSITIVE] included, in a fixed order', () => {
  const text = pull([`TRUSTED_PROXY="${VALUE}"`, 'SSO_ALLOWED_DOMAINS="[SENSITIVE]"', `CONSOLE_ORIGIN="${VALUE}"`, 'DATABASE_URL="x"', 'SESSION_SECRET=""']);
  assert.deepEqual(findOverlap(text), ['SSO_ALLOWED_DOMAINS', 'CONSOLE_ORIGIN', 'TRUSTED_PROXY']);
});

test('overlap: VERCEL_ system variables are ignored, names are compared case-sensitively, other names pass', () => {
  const text = pull(['VERCEL_URL="x"', 'VERCEL_ENV="production"', 'VERCEL_OIDC_TOKEN="x"', 'console_origin="x"', 'Trusted_Proxy="1"', 'DATABASE_URL="x"', 'NEXT_PUBLIC_A="1"']);
  assert.deepEqual(findOverlap(text), []);
  assert.deepEqual(findOverlap(pull(['export GOOGLE_CLIENT_ID=abc'])), ['GOOGLE_CLIENT_ID']);
  assert.deepEqual(findOverlap(pull(['AWS_PARTITION: aws'])), ['AWS_PARTITION']);
});

test('overlap: the message says it is expected the first time, names the overlap, where to delete and what to do next; no value', () => {
  const m = overlapMessage(['SSO_ALLOWED_DOMAINS', 'CONSOLE_ORIGIN']);
  assert.match(m, /처음 나오면 정상/);
  assert.match(m, /PR A/);
  assert.ok(m.includes('SSO_ALLOWED_DOMAINS') && m.includes('CONSOLE_ORIGIN'));
  assert.match(m, /Vercel.*프로젝트.*Settings.*Environment Variables.*Production/s);
  assert.match(m, /Actions.*deploy-console.*Run workflow/s);
  assert.match(m, /Redeploy/);
  assert.match(m, /config\/production\.json/);
  assert.ok(!m.includes(VALUE));
});

test('overlap cli: exit 1 with the message and a job summary; exit 0 and quiet when there is none; the value never appears', () => {
  const d = dir();
  const f = join(d, 'pulled');
  const sum = join(d, 'summary.md');
  writeFileSync(f, pull([`CONSOLE_ORIGIN="${VALUE}"`, 'SSO_ALLOWED_DOMAINS="[SENSITIVE]"']));
  const bad = cli(['overlap', f], { GITHUB_STEP_SUMMARY: sum });
  assert.equal(bad.status, 1);
  assert.match(bad.all, /처음 나오면 정상/);
  assert.ok(!bad.all.includes(VALUE));
  const summary = readFileSync(sum, 'utf8');
  assert.match(summary, /CONSOLE_ORIGIN/);
  assert.ok(!summary.includes(VALUE));
  writeFileSync(f, pull(['DATABASE_URL="x"', 'VERCEL_URL="y"']));
  const ok = cli(['overlap', f]);
  assert.equal(ok.status, 0, ok.all);
  assert.equal(cli(['overlap', f + '.missing']).status, 1);
});

// ---- final check -------------------------------------------------------------------------------------------------

test('final env check runs on pulled values + config values together', () => {
  assert.deepEqual(finalEnvProblems(pull(['DATABASE_URL="[SENSITIVE]"']), ENVV), []);
  // the config supplies what the pull no longer has
  assert.equal(finalEnvProblems(pull([]), { ...ENVV, TRUSTED_PROXY: '2' }).length, 1);
  // a mock flag left in Vercel is still caught on the merged set
  assert.ok(finalEnvProblems(pull(['MOCK_API="1"']), ENVV).some((p) => /MOCK_API/.test(p)));
  assert.ok(finalEnvProblems(pull(['E2E_ALLOW_MOCK=""']), ENVV).some((p) => /E2E_ALLOW_MOCK/.test(p)));
  // Plain SSO_ALLOWED_EMAILS left in Vercel is validated too
  assert.ok(finalEnvProblems(pull(['SSO_ALLOWED_EMAILS="not-an-address"']), ENVV).some((p) => /SSO_ALLOWED_EMAILS/.test(p)));
  // nothing from the config -> the existing checks fail
  assert.ok(finalEnvProblems(pull([]), {}).length >= 3);
});

test('final-check cli: ok, and a failing merged set exits 1 without values', () => {
  const d = dir();
  const f = join(d, 'pulled');
  writeFileSync(f, pull(['DATABASE_URL="x"']));
  const c = cfgFile();
  const ok = cli(['final-check', f, c]);
  assert.equal(ok.status, 0, ok.all);
  writeFileSync(f, pull([`MOCK_API="${VALUE}"`]));
  const bad = cli(['final-check', f, c]);
  assert.equal(bad.status, 1);
  assert.match(bad.all, /MOCK_API/);
  assert.ok(!bad.all.includes(VALUE));
  // an invalid config (placeholder) stops here too
  const ph = cfgFile({ ...CONFIG(), console: { ...CONFIG().console, CONSOLE_ORIGIN: 'CHANGE_ME' } });
  assert.equal(cli(['final-check', f, ph]).status, 1);
});

// ---- the env file the build, the smoke check and the rollback read ----------------------------------------------

test('write-env: CONSOLE_ORIGIN and TRUSTED_PROXY from the config are written after the strip, mode 600', () => {
  const d = dir();
  const f = join(d, '.env.production.local');
  writeFileSync(f, 'NEXT_PUBLIC_A="1"\n');
  writeConfigEnv(f, ENVV);
  const parsed = parseEnvFile(readFileSync(f, 'utf8'));
  assert.equal(parsed.CONSOLE_ORIGIN, 'https://console.example.com');
  assert.equal(parsed.TRUSTED_PROXY, '1');
  assert.equal(parsed.NEXT_PUBLIC_A, '1');
  assert.ok(!('SSO_ALLOWED_DOMAINS' in parsed) && !('GOOGLE_CLIENT_ID' in parsed), 'only the two the build and the smoke check read');
  assert.equal(statSync(f).mode & 0o777, 0o600);
});

test('write-env: fails when the config has no value for either name; creates the file when it is gone', () => {
  const f = join(dir(), '.env.production.local');
  assert.throws(() => writeConfigEnv(f, { ...ENVV, CONSOLE_ORIGIN: undefined }), /CONSOLE_ORIGIN/);
  assert.throws(() => writeConfigEnv(f, { ...ENVV, TRUSTED_PROXY: '' }), /TRUSTED_PROXY/);
  assert.throws(() => writeConfigEnv(f, {}), /CONSOLE_ORIGIN/);
  writeConfigEnv(f, ENVV);
  assert.ok(existsSync(f));
});

test('write-env cli: valid config writes, a placeholder config exits 1 and writes nothing', () => {
  const d = dir();
  const f = join(d, 'env');
  writeFileSync(f, '');
  assert.equal(cli(['write-env', f, cfgFile()]).status, 0);
  assert.equal(parseEnvFile(readFileSync(f, 'utf8')).TRUSTED_PROXY, '1');
  const g = join(d, 'env2');
  writeFileSync(g, '');
  const bad = cli(['write-env', g, cfgFile({ ...CONFIG(), console: { ...CONFIG().console, TRUSTED_PROXY: 'CHANGE_ME' } })]);
  assert.equal(bad.status, 1);
  assert.equal(readFileSync(g, 'utf8'), '');
});

// ---- deploy: names on the command line, values in the child's environment -----------------------------------------

test('buildDeployArgs: --env NAME only, never NAME=value; no -e', () => {
  const args = buildDeployArgs(Object.keys(ENVV));
  assert.deepEqual(args.slice(0, 3), ['deploy', '--prebuilt', '--prod']);
  const envFlags = args.flatMap((a, i) => (a === '--env' ? [args[i + 1]] : []));
  assert.deepEqual(envFlags, Object.keys(ENVV));
  assert.ok(!args.includes('-e'));
  assert.ok(args.every((a) => !a.includes('=')));
  for (const v of Object.values(ENVV)) assert.ok(!args.includes(v));
});

test('buildDeployArgs refuses a name outside the allowlist', () => {
  assert.throws(() => buildDeployArgs(['CONSOLE_ORIGIN', 'DATABASE_URL']), /DATABASE_URL/);
  assert.throws(() => buildDeployArgs(['MOCK_API']), /MOCK_API/);
  assert.throws(() => buildDeployArgs(['--token']), /token/);
});

test('runDeploy: execFile (no shell), values only in the child environment, URL from stdout', async () => {
  const calls = [];
  const exec = (file, args, opts, cb) => {
    calls.push({ file, args, opts });
    cb(null, 'https://alarmops-abc.vercel.app\n', 'progress\n');
  };
  const r = await runDeploy({ bin: '/bin/vercel', configEnv: ENVV, env: { VERCEL_TOKEN: 'tok', PATH: '/bin' }, execFileImpl: exec });
  assert.equal(r.stdout.trim(), 'https://alarmops-abc.vercel.app');
  assert.equal(calls.length, 1);
  const { file, args, opts } = calls[0];
  assert.equal(file, '/bin/vercel');
  assert.ok(!opts.shell, 'no shell');
  for (const [k, v] of Object.entries(ENVV)) {
    assert.equal(opts.env[k], v, `${k} reaches the child environment`);
    assert.ok(!args.some((a) => a.includes(v)), `${k} value is not on the command line`);
  }
  assert.equal(opts.env.VERCEL_TOKEN, 'tok');
  assert.ok(Array.isArray(args));
});

test('runDeploy: an error never prints a config value (masked) and carries the names only', async () => {
  const exec = (file, args, opts, cb) => {
    const e = new Error(`Command failed: ${file} ${args.join(' ')}\nboom ${ENVV.CONSOLE_ORIGIN}`);
    cb(e, '', `error with ${ENVV.CONSOLE_ORIGIN} and ${ENVV.SSO_ALLOWED_DOMAINS}`);
  };
  await assert.rejects(runDeploy({ bin: 'v', configEnv: ENVV, env: {}, execFileImpl: exec }), (e) => {
    assert.ok(!e.message.includes(ENVV.CONSOLE_ORIGIN) && !String(e.stderr).includes(ENVV.CONSOLE_ORIGIN), 'masked');
    assert.ok(!String(e.stderr).includes('example.com'));
    return true;
  });
});

function fakeCli() {
  const d = mkdtempSync(join(tmpdir(), 'fakecli-'));
  const bin = join(d, 'vercel');
  writeFileSync(
    bin,
    `#!/bin/sh
printf '%s\\n' "$@" > "${d}/args.txt"
for n in CONSOLE_ORIGIN TRUSTED_PROXY SSO_ALLOWED_DOMAINS GOOGLE_CLIENT_ID DATABASE_POOLER BUS_ALLOWLIST_GUARD AWS_PARTITION; do
  eval "v=\\$$n"
  if [ -n "$v" ]; then echo "$n=$v" >> "${d}/childenv.txt"; fi
done
echo "https://alarmops-fake.vercel.app"
`,
  );
  chmodSync(bin, 0o755);
  return { d, bin };
}

test('deploy cli with a fake Vercel: --env flags carry names, the child gets values, stdout is the URL', () => {
  const { d, bin } = fakeCli();
  const r = cli(['deploy', cfgFile()], { VERCEL_BIN: bin, VERCEL_TOKEN: 'tok' });
  assert.equal(r.status, 0, r.all);
  assert.equal(r.out.trim(), 'https://alarmops-fake.vercel.app');
  const args = readFileSync(join(d, 'args.txt'), 'utf8').trim().split('\n');
  assert.deepEqual(args.slice(0, 3), ['deploy', '--prebuilt', '--prod']);
  const names = args.flatMap((a, i) => (a === '--env' ? [args[i + 1]] : []));
  assert.deepEqual(names.sort(), Object.keys(ENVV).sort());
  for (const v of Object.values(ENVV)) assert.ok(!args.includes(v), 'no value in argv');
  assert.ok(args.every((a) => !a.includes('=')));
  const child = readFileSync(join(d, 'childenv.txt'), 'utf8');
  for (const [k, v] of Object.entries(ENVV)) assert.ok(child.includes(`${k}=${v}`), `${k} in the child environment`);
  assert.ok(!r.all.includes('console.example.com'), 'values are not printed');
});

test('deploy cli: an invalid config (placeholder) never starts the CLI', () => {
  const { d, bin } = fakeCli();
  const r = cli(['deploy', cfgFile({ ...CONFIG(), SSO_ALLOWED_DOMAINS: 'CHANGE_ME' })], { VERCEL_BIN: bin });
  assert.equal(r.status, 1);
  assert.ok(!existsSync(join(d, 'args.txt')));
});

test('deploy cli: centralOutputs "required" is not implemented in PR A and fails closed; "skip" is announced by name', () => {
  const { d, bin } = fakeCli();
  const bad = cli(['deploy', cfgFile({ ...CONFIG(), console: { ...CONFIG().console, centralOutputs: 'required' } })], { VERCEL_BIN: bin });
  assert.equal(bad.status, 1);
  assert.match(bad.all, /centralOutputs/);
  assert.ok(!existsSync(join(d, 'args.txt')));
  const ok = cli(['deploy', cfgFile()], { VERCEL_BIN: bin });
  assert.match(ok.err, /centralOutputs/);
  assert.match(ok.err, /skip/);
});

test('deploy cli: a failing CLI exits non-zero, prints no values', () => {
  const d = mkdtempSync(join(tmpdir(), 'fakecli-'));
  const bin = join(d, 'vercel');
  writeFileSync(bin, '#!/bin/sh\necho "failed for $CONSOLE_ORIGIN" >&2\nexit 3\n');
  chmodSync(bin, 0o755);
  const r = cli(['deploy', cfgFile()], { VERCEL_BIN: bin });
  assert.notEqual(r.status, 0);
  assert.ok(!r.all.includes('console.example.com'));
});

test('deploy cli: the optional keys left out of the config are left out of --env', () => {
  const { d, bin } = fakeCli();
  const cfg = CONFIG();
  delete cfg.console.DATABASE_POOLER;
  const r = cli(['deploy', cfgFile(cfg)], { VERCEL_BIN: bin });
  assert.equal(r.status, 0, r.all);
  const args = readFileSync(join(d, 'args.txt'), 'utf8');
  assert.ok(!args.includes('DATABASE_POOLER'));
});

test('runDeploy: the child gets the Vercel credentials and the config values, not the rest of the job environment', async () => {
  let seen;
  const exec = (file, args, opts, cb) => {
    seen = opts.env;
    cb(null, 'https://x.vercel.app\n', '');
  };
  await runDeploy({
    bin: 'v',
    configEnv: ENVV,
    env: { PATH: '/bin', VERCEL_TOKEN: 't', VERCEL_ORG_ID: 'o', VERCEL_PROJECT_ID: 'p', GITHUB_TOKEN: 'ghs_x', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'x', SOME_SECRET: 's' },
    execFileImpl: exec,
  });
  assert.equal(seen.VERCEL_TOKEN, 't');
  assert.equal(seen.VERCEL_ORG_ID, 'o');
  assert.equal(seen.VERCEL_PROJECT_ID, 'p');
  assert.equal(seen.PATH, '/bin');
  for (const k of ['GITHUB_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'SOME_SECRET']) assert.ok(!(k in seen), k);
});
