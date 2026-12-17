// node --test .github/scripts/config-hardening.test.mjs
// Review follow-ups of #333 PR A (security 권고 1·2, docs-auditor 4·5, qa-ux 12).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkConfig, formatProblem } from './config-check.mjs';
import { checkConsoleDeployEnv } from './check-console-deploy-env.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const schema = JSON.parse(readFileSync(join(root, 'config/schema.json'), 'utf8'));
const read = (p) => readFileSync(join(root, p), 'utf8');

test('a key with a newline or non-ASCII characters cannot start a second workflow command', () => {
  const evil = { SSO_ALLOWED_DOMAINS: 'example.com', console: {}, ['x\n::set-output name=a::b']: '1', ['키\r::error::z']: '1' };
  const lines = checkConfig(evil, schema).map((p) => formatProblem('config/production.json', p));
  assert.ok(lines.length >= 2);
  for (const l of lines) {
    assert.ok(!/[\r\n]/.test(l), JSON.stringify(l));
    assert.ok(!l.slice('::error file='.length).includes('::set-output'), l);
    assert.equal(l.split('::').length, 3, `only the one command separator pair: ${l}`);
  }
});

test('the file path is sanitised too', () => {
  const l = formatProblem('a\n::warning::x', { key: 'k', reason: 'r' });
  assert.ok(!/\n/.test(l));
  assert.equal(l.split('::').length, 3);
});

test('a JSON syntax error says what to check and how to run it locally, without the content', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'cfg-')), 'production.json');
  writeFileSync(f, '{ "SSO_ALLOWED_DOMAINS": "sentinelQ1", }');
  const r = spawnSync(process.execPath, [join(root, '.github/scripts/config-check.mjs'), 'check', f, '--schema', join(root, 'config/schema.json')], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /쉼표/);
  assert.match(r.stdout, /따옴표/);
  assert.match(r.stdout, /BOM/);
  assert.match(r.stdout, /node \.github\/scripts\/config-check\.mjs check config\/production\.json/);
  assert.ok(!r.stdout.includes('sentinelQ1'));
});

test('the scripts that run in the step holding the Vercel token import only node:* and ./ modules', () => {
  for (const f of ['console-config.mjs', 'config-check.mjs', 'check-console-deploy-env.mjs']) {
    const src = read(`.github/scripts/${f}`);
    const specs = [...src.matchAll(/(?:^|\n)\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    specs.push(...[...src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]), ...[...src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]));
    assert.ok(specs.length > 0, f);
    for (const s of specs) assert.ok(s.startsWith('node:') || s.startsWith('./'), `${f} imports ${s}`);
    assert.ok(!/\bimport\s*\(\s*[^'"\s]/.test(src) && !/require\(\s*[^'"\s]/.test(src), `${f}: no dynamic import/require of a variable`);
  }
});

test('preflight reads SSO_ALLOWED_DOMAINS from the config file, not from a variable', () => {
  const wf = read('.github/workflows/preflight.yml');
  assert.ok(!/vars\.SSO_ALLOWED_DOMAINS/.test(wf));
  assert.match(wf, /config-check\.mjs get SSO_ALLOWED_DOMAINS config\/production\.json/);
  assert.ok(!/GO-LIVE 4-2/.test(read('.github/scripts/preflight-vars.mjs').split('\n').filter((l) => l.includes("'SSO_ALLOWED_DOMAINS'")).join('\n')));
});

test('the empty-SSO message points to the config file, not to a Plain Vercel variable', () => {
  const p = checkConsoleDeployEnv({ CONSOLE_ORIGIN: 'https://a.example.com', TRUSTED_PROXY: '1', GOOGLE_CLIENT_ID: 'x' }).find((m) => m.startsWith('SSO_ALLOWED_DOMAINS'));
  assert.match(p, /config\/production\.json/);
  assert.ok(!/Plain/.test(p));
});

test('overlap message tells how to un-check Production instead of deleting a multi-environment variable', async () => {
  const { overlapMessage } = await import('./console-config.mjs');
  assert.match(overlapMessage(['CONSOLE_ORIGIN']), /Edit.*Production 체크만 해제/s);
  assert.match(read('docs/SETUP-VERCEL.md'), /Edit에서 \*\*Production 체크만 해제\*\*/);
});

test('docs: GO-LIVE 4-2 names the three kinds of VERCEL_ names and the two-place SES values', () => {
  const g = read('docs/GO-LIVE.md');
  assert.match(g, /`VERCEL_`로 시작하는 이름은 세 종류/);
  assert.match(g, /#333 PR B 전까지는 `central` 변수와 Vercel 변수 두 곳/);
  assert.match(g, /PoC 동안 main 브랜치 보호는 보류 중/);
  assert.match(g, /처음 설치용/);
  assert.match(g, /Vercel 비밀 변수\(8-3의 Secret 행\)를 다 넣은 뒤에/);
});
