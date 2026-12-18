// node --test .github/scripts/config-schema-digits.test.mjs
// Digit-run rules of config-schema.mjs (D-69, issue #391): a 12-digit account id must not get through by splitting it with
// ordinary punctuation, and a long pure digit run is refused. Written from the acceptance criteria. check-config.test.mjs stays unchanged
// (it fixes the shapes that must keep passing or failing: GOOGLE_CLIENT_ID exemption, 11 digits, `bus-<12 digits>`).
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkConfigText, CONFIG_KEYS } from './config-schema.mjs';

const canon = (cfg) => JSON.stringify(cfg, null, 2) + '\n';
function codesFor(key, value) {
  const cfg = { version: 1, env: 'dev', values: { [key]: value }, pending: CONFIG_KEYS.filter((k) => k !== key), off: [] };
  const { problems } = checkConfigText('dev.json', canon(cfg));
  return problems.filter((p) => p.loc === `values.${key}`).map((p) => p.code);
}

const KEY = 'CENTRAL_BUS_NAME';
const SPLIT = ['1234+5678=9012', '1234,5678,9012', '1234;5678;9012', '1234:5678:9012', '1234/5678/9012', '1234|5678|9012', '12345678+9012'];
for (const v of SPLIT) {
  test(`split account id ${JSON.stringify(v)} is refused as account-id`, () => {
    assert.ok(codesFor(KEY, v).includes('account-id'), JSON.stringify(codesFor(KEY, v)));
  });
}

for (const v of ['1234567890123', '12345678901234567890', `bus-${'9'.repeat(13)}`]) {
  test(`pure digit run of 13 or more (${v.length} characters) is refused`, () => {
    const codes = codesFor(KEY, v);
    assert.ok(codes.includes('account-id') || codes.includes('high-entropy'), JSON.stringify(codes));
  });
}

test('digit runs that are not account ids stay allowed: 11 digits, short groups', () => {
  for (const v of ['12345678901', '123+456=789', 'bus-42', 'a1b2']) {
    const codes = codesFor(KEY, v);
    assert.ok(!codes.includes('account-id') && !codes.includes('high-entropy'), `${v}: ${JSON.stringify(codes)}`);
  }
});
