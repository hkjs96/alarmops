import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

/** PEM CERTIFICATE blocks in a bundle (string literals may hold them with escaped newlines). */
function certFingerprints(file: string): string[] {
  const text = readFileSync(file, 'utf8').replace(/\\r\\n|\\n/g, '\n');
  const out: string[] = [];
  for (const m of text.matchAll(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g)) {
    try { out.push(new X509Certificate(m[0]).fingerprint256); } catch { /* not a certificate */ }
  }
  return out;
}
const SUPABASE_FP = '80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Smoke check of the SAM CodeUri layout (infra/aws/central.yaml): build, then import each bundle and see `handler`.
describe('lambda artifacts', () => {
  beforeAll(() => { execFileSync(process.execPath, [join(root, 'scripts', 'build-lambda.mjs')], { stdio: 'pipe' }); }, 60_000);

  for (const name of ['webhook', 'eventbridge', 'consumer']) {
    it(`dist/${name}/index.mjs exports handler`, async () => {
      const file = join(root, 'dist', name, 'index.mjs');
      expect(existsSync(file)).toBe(true);
      const mod = await import(pathToFileURL(file).href);
      expect(typeof mod.handler).toBe('function');
    }, 30_000);
  }

  for (const name of ['webhook', 'eventbridge', 'consumer']) {
    it(`dist/${name}/index.mjs bundles the Supabase Root 2021 CA`, () => {
      expect(certFingerprints(join(root, 'dist', name, 'index.mjs'))).toContain(SUPABASE_FP);
    });
  }
});
