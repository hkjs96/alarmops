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

// ---- #424: the company-domain keys are secrets in the vars job ---------------------------------------------------------------
test('preflight.yml: no env or with line carries vars.SSO_ALLOWED_DOMAINS / SES_IDENTITY_ARN / SES_FROM_ADDRESS (public log header)', () => {
  for (const [i, l] of preflight.entries()) {
    if (/^\s*if:/.test(l)) continue; // an `if:` check is not printed in a step header
    assert.ok(!/vars\.(SSO_ALLOWED_DOMAINS|SES_IDENTITY_ARN|SES_FROM_ADDRESS)\b/.test(l), `line ${i + 1}: ${l.trim()}`);
  }
});

test('preflight.yml: the check step gets secrets.* for the three keys, ALARM_TOPIC_ARN stays vars, flags come from if: steps', () => {
  const text = preflight.join('\n');
  for (const k of ['SSO_ALLOWED_DOMAINS', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS']) {
    assert.ok(text.includes(`${k}: \${{ secrets.${k} }}`), k);
    assert.ok(new RegExp(`if: \\$\\{\\{ vars\\.${k} != '' \\}\\}`).test(text), `${k} flag step`);
    assert.ok(text.includes(`LEGACY_VAR_${k}=1`) && text.includes('GITHUB_ENV'), `${k} flag`);
  }
  assert.ok(text.includes('ALARM_TOPIC_ARN: ${{ vars.ALARM_TOPIC_ARN }}'));
});

test('preflight.yml: secrets.* names are exactly the three company-domain keys plus the existing DEV_DATABASE_URL / DEV_DIRECT_URL', () => {
  const names = [...new Set([...preflight.join('\n').matchAll(/secrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))].sort();
  assert.deepEqual(names, ['DEV_DATABASE_URL', 'DEV_DIRECT_URL', 'SES_FROM_ADDRESS', 'SES_IDENTITY_ARN', 'SSO_ALLOWED_DOMAINS']);
});

// ---- #424 security review: no hash of the SES identity in any output, and secrets.* only where intended ---------------------
const stepOf = (lines, i) => { for (let j = i; j >= 0; j--) { const m = lines[j].match(/^\s*-\s+name:\s*(.*)$/); if (m) return m[1].trim(); } return null; };
const secretsByStep = (lines) => {
  const out = {};
  lines.forEach((l, i) => { for (const m of l.matchAll(/secrets\.([A-Za-z0-9_]+)/g)) (out[stepOf(lines, i)] ??= []).push(m[1]); });
  return out;
};

test('preflight.yml: no job output or env carries a hash or any value derived from the SES identity (ses_identity_set is a boolean)', () => {
  const text = preflight.join('\n');
  assert.ok(!/ses_identity_sha256|SES_IDENTITY_SHA256/i.test(text), 'the hash output is gone');
  assert.ok(text.includes('ses_identity_set: ${{ steps.check.outputs.ses_identity_set }}'));
  assert.ok(text.includes('SES_IDENTITY_SET: ${{ needs.vars.outputs.ses_identity_set }}'));
});

test('preflight.yml: secrets.* appear only in the central-variables check step (the three keys) and the two db steps', () => {
  assert.deepEqual(secretsByStep(preflight), {
    'Check the central variables': ['SSO_ALLOWED_DOMAINS', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS'],
    'Check the connection strings and hide them in the log': ['DEV_DATABASE_URL', 'DEV_DIRECT_URL'],
    'Check the database (read only)': ['DEV_DATABASE_URL', 'DEV_DIRECT_URL'],
  });
});

test('deploy-central.yml: secrets.* appear only in the plan step "Resolve central parameters" env', () => {
  const lines = readFileSync(`${root}.github/workflows/deploy-central.yml`, 'utf8').split('\n');
  assert.deepEqual(secretsByStep(lines), { 'Resolve central parameters': ['SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'SSO_ALLOWED_DOMAINS'] });
});
