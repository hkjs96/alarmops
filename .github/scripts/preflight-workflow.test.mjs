// node --test .github/scripts/preflight-workflow.test.mjs   (text checks only; needs no YAML library)
// .github/workflows/preflight.yml: pinned actions, no persisted checkout credentials, no expressions inside run: blocks.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const preflight = readFileSync(`${root}.github/workflows/preflight.yml`, 'utf8').split('\n');
const deploy = readFileSync(`${root}.github/workflows/deploy-central.yml`, 'utf8').split('\n');

const usesOf = (lines) => lines.flatMap((l, i) => {
  const m = l.match(/^\s*(?:-\s+)?uses:\s*([^\s@]+)@(\S+)/);
  return m ? [{ i, action: m[1], ref: m[2] }] : [];
});

test('every uses: of preflight.yml is a 40-hex SHA and equals the value in deploy-central.yml', () => {
  const mine = usesOf(preflight);
  assert.ok(mine.length >= 1, 'preflight.yml uses at least actions/checkout');
  const theirs = new Map(usesOf(deploy).map((u) => [u.action, u.ref]));
  for (const u of mine) {
    assert.match(u.ref, /^[0-9a-f]{40}$/, `${u.action}@${u.ref}`);
    assert.ok(theirs.has(u.action), `${u.action} is not used by deploy-central.yml`);
    assert.equal(u.ref, theirs.get(u.action), u.action);
  }
});

test('every actions/checkout step sets persist-credentials: false', () => {
  const checkouts = usesOf(preflight).filter((u) => u.action === 'actions/checkout');
  assert.ok(checkouts.length >= 1);
  for (const c of checkouts) {
    let start = c.i;
    while (start > 0 && !/^\s*-\s/.test(preflight[start])) start--;
    const indent = preflight[start].search(/\S/);
    let end = c.i + 1;
    while (end < preflight.length && !(preflight[end].trim() !== '' && preflight[end].search(/\S/) <= indent)) end++;
    const block = preflight.slice(start, end);
    assert.ok(block.some((l) => /^\s*persist-credentials:\s*false\s*$/.test(l)), `checkout at line ${c.i + 1}`);
  }
});

test('no run: block contains ${{ (values reach scripts through env:)', () => {
  let runs = 0;
  for (let i = 0; i < preflight.length; i++) {
    const m = preflight[i].match(/^(\s*)(?:-\s+)?run:\s*(.*)$/);
    if (!m) continue;
    runs++;
    const keyIndent = preflight[i].indexOf('run:');
    const body = [m[2]];
    if (/^[|>][+-]?\s*$/.test(m[2])) {
      body.length = 0;
      for (let j = i + 1; j < preflight.length; j++) {
        const l = preflight[j];
        if (l.trim() !== '' && l.search(/\S/) <= keyIndent) break;
        body.push(l);
      }
    }
    assert.ok(!body.join('\n').includes('${{'), `run: at line ${i + 1}`);
  }
  assert.ok(runs >= 1, 'preflight.yml has run: steps');
});

// ---- #426 ----
const jobBlock = (name) => {
  const start = preflight.findIndex((l) => l === `  ${name}:`);
  assert.ok(start >= 0, `job ${name}`);
  let end = start + 1;
  while (end < preflight.length && !/^ {2}\S/.test(preflight[end])) end++;
  return preflight.slice(start, end).join('\n');
};

test('#426: the vars step gets a VARSET flag for each of the five identifying keys', () => {
  const block = jobBlock('vars');
  for (const k of ['SSO_ALLOWED_DOMAINS', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'VERCEL_TEAM_SLUG', 'VERCEL_OIDC_PROVIDER_ARN']) {
    assert.ok(block.includes(`VARSET_${k}: \${{ vars.${k} != '' }}`), k);
  }
});

test('#426: no identifying-derived value (a hash of the SES identity) crosses jobs or sits in a step env', () => {
  const text = preflight.join('\n');
  assert.ok(!/ses_identity_sha256/i.test(text), 'ses_identity_sha256 output must be gone');
  assert.ok(!/needs\.vars\.outputs\.(?!topic_name\b)/.test(text), 'only topic_name may cross from vars to aws');
  const aws = jobBlock('aws');
  assert.ok(aws.includes('SES_IDENTITY_ARN: ${{ secrets.SES_IDENTITY_ARN }}'), 'aws reads the secret directly (masked in the step header)');
  assert.ok(!/SES_IDENTITY_SHA256/.test(aws));
});
