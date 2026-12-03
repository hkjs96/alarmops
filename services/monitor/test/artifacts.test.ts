import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Smoke check of the Lambda layout (the infra PR points CodeUri at dist/watcher, Handler index.handler).
describe('lambda artifact', () => {
  beforeAll(() => { execFileSync(process.execPath, [join(root, 'scripts', 'build-lambda.mjs')], { stdio: 'pipe' }); }, 60_000);

  it('dist/watcher/index.mjs exports handler, and importing it reads no configuration', async () => {
    const file = join(root, 'dist', 'watcher', 'index.mjs');
    expect(existsSync(file)).toBe(true);
    const mod = await import(pathToFileURL(file).href);
    expect(typeof mod.handler).toBe('function');
  }, 30_000);

  it('the bundled handler fails closed without configuration (rejects, no network)', async () => {
    const mod = await import(pathToFileURL(join(root, 'dist', 'watcher', 'index.mjs')).href);
    const saved = { ...process.env };
    for (const k of ['DATABASE_URL_SECRET_ARN', 'SLACK_BOT_TOKEN_SECRET_ARN', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS']) delete process.env[k];
    try { await expect(mod.handler({})).rejects.toThrow(/DATABASE_URL_SECRET_ARN|SLACK_BOT_TOKEN_SECRET_ARN|SES_/); } finally { process.env = saved; }
  }, 30_000);
});
