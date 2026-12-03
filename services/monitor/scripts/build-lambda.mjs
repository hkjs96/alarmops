// Bundles the watcher Lambda into dist/watcher/index.mjs (ESM, node22, handler = index.handler). Everything is bundled,
// including the AWS SDK (pinned in package.json) and pg; pg-native is optional and not shipped. Same recipe as services/ingest.
import { build } from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
rmSync(join(root, 'dist'), { recursive: true, force: true });
mkdirSync(join(root, 'dist', 'watcher'), { recursive: true });
await build({
  entryPoints: [join(root, 'src', 'lambda', 'watcher.ts')],
  outfile: join(root, 'dist', 'watcher', 'index.mjs'),
  bundle: true, platform: 'node', target: 'node22', format: 'esm', minify: false, sourcemap: false, legalComments: 'none',
  external: ['pg-native'],
  // pg and parts of the SDK are CommonJS and call require(); give the ESM bundle a require.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
console.log('monitor lambda bundle written to services/monitor/dist/watcher/index.mjs');
