// node --test .github/scripts/smoke-config.test.mjs
// Smoke check safety net for config/production.json (D-69, issue #333 PR A): the deployed console must show that its
// sign-in configuration arrived (SSO_ALLOWED_DOMAINS, GOOGLE_CLIENT_ID and the secret together), otherwise the
// deploy job's automatic rollback runs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SSO_NOT_SET_MARKER, checkSsoReady, smoke } from './smoke-console.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('checkSsoReady: the "not set up" notice on /login is a problem; its absence is fine', () => {
  assert.equal(checkSsoReady('<p>Google sign-in is not set up in this environment. </p>').length, 1);
  assert.deepEqual(checkSsoReady('<a data-testid="sign-in-google">Sign in with Google</a>'), []);
});

test('the marker is the text the console login page really renders (drift check against apps/console, read only)', () => {
  const page = readFileSync(join(root, 'apps/console/src/app/login/page.tsx'), 'utf8');
  assert.ok(page.includes(SSO_NOT_SET_MARKER), 'apps/console login page no longer contains the marker: update SSO_NOT_SET_MARKER and the smoke check');
  assert.ok(page.includes('ssoConfig().ok'), 'the notice is shown when ssoConfig() is not ok');
});

function stubFetch(loginBody) {
  const real = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith('/login')) {
      return new Response(loginBody, { status: 200, headers: { 'content-security-policy': `script-src 'nonce-${'abcdefghijklmnop' + n++}' 'strict-dynamic'` } });
    }
    return new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED' } }), { status: 401 });
  };
  return () => (globalThis.fetch = real);
}

test('smoke with expectConfig: a login page that says sign-in is not set up fails; without the option it does not', async () => {
  const restore = stubFetch('<p>Google sign-in is not set up in this environment.</p>');
  try {
    const withCfg = await smoke('https://x.example.com', { expectConfig: true });
    assert.ok(withCfg.some((p) => /sign-in/i.test(p)), withCfg.join('|'));
    const without = await smoke('https://x.example.com');
    assert.deepEqual(without, []);
  } finally {
    restore();
  }
});

test('smoke with expectConfig: a configured login page passes', async () => {
  const restore = stubFetch('<a data-testid="sign-in-google">Sign in with Google</a>');
  try {
    assert.deepEqual(await smoke('https://x.example.com', { expectConfig: true }), []);
  } finally {
    restore();
  }
});
