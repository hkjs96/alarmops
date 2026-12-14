// node --test db/scripts/tick-cron-guards.test.mjs   (part of `npm test` in db/; needs no database)
// The start-up guards of db/scripts/test-tick-cron.mjs: it creates and drops a database and roles, so it must refuse
// anything but a throw-away local server, and it must fail (never skip) when the psql client is missing. In both cases it
// must stop BEFORE it connects to any database.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./test-tick-cron.mjs', import.meta.url));
const cwd = fileURLToPath(new URL('..', import.meta.url));

// Child without ROLES_TEST_ALLOW_HOST. PATH is given by the caller; node is started by its absolute path.
function run(env) {
  return spawnSync(process.execPath, [script], { cwd, encoding: 'utf8', env: { ...env } });
}

test('a non-local DATABASE_URL host (db.example.com) without ROLES_TEST_ALLOW_HOST: exit != 0, "refuses to run against host", no connection attempt', () => {
  const r = run({ PATH: process.env.PATH, DATABASE_URL: 'postgresql://postgres:x@db.example.com:5432/postgres' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /refuses to run against host "db\.example\.com"/);
  assert.ok(!/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|password authentication|connect/i.test(r.stderr.replace(/refuses to run against host[^\n]*/, '')), r.stderr);
});

test('localhost and no psql on PATH: exit != 0, "psql is required", and nothing connects to the server', async () => {
  const emptyBin = mkdtempSync(join(tmpdir(), 'no-psql-'));
  let connections = 0;
  const server = net.createServer((s) => { connections++; s.destroy(); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const child = await new Promise((resolve, reject) => {
      // async spawn: the listener above must keep answering while the child runs
      import('node:child_process').then(({ spawn }) => {
        const p = spawn(process.execPath, [script], { cwd, env: { PATH: emptyBin, DATABASE_URL: `postgresql://postgres:x@localhost:${port}/postgres` } });
        let stderr = '';
        p.stderr.on('data', (d) => { stderr += d; });
        p.on('error', reject);
        p.on('close', (status) => resolve({ status, stderr }));
      });
    });
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /psql is required/);
    assert.equal(connections, 0, 'the test connected to the database before checking for psql');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
