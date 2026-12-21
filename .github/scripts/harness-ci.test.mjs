// node --test .github/scripts/harness-ci.test.mjs   (#394)
// The harness hook tests (tools/claude-next/test) must run in CI, and the new workflow tests must be listed in the infra job.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ci = readFileSync(`${root}.github/workflows/ci.yml`, 'utf8').split(/\r?\n/);
const jobBlock = (name) => {
  const i = ci.findIndex((l) => l === `  ${name}:`);
  assert.ok(i >= 0, `job ${name}`);
  let j = i + 1;
  while (j < ci.length && !/^ {2}[a-z_0-9-]+:\s*$/.test(ci[j])) j++;
  return ci.slice(i, j).join('\n');
};

test('infra job runs every tools/claude-next hook test', () => {
  const infra = jobBlock('infra');
  assert.match(infra, /^\s+run: node --test tools\/claude-next\/test\/\*\.test\.mjs\s*$/m);
});

test('the infra job is not skipped by a path filter for harness-only changes (tools/claude-next, .claude/hooks)', () => {
  assert.match(jobBlock('infra'), /needs\.changes\.outputs\.infra != 'false'/);
});

test('every test file in tools/claude-next/test matches the CI glob', () => {
  const files = readdirSync(`${root}tools/claude-next/test`);
  assert.ok(files.length >= 3);
  for (const f of files) assert.match(f, /\.test\.mjs$/, `${f} would not be run by the glob`);
});

test('the infra job lists the #394 workflow script tests', () => {
  const infra = jobBlock('infra');
  assert.match(infra, /\.github\/scripts\/gate-ready-reset\.test\.mjs/);
  assert.match(infra, /\.github\/scripts\/harness-ci\.test\.mjs/);
});
