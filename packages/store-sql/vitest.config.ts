import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { testTimeout: 60_000, hookTimeout: 120_000, pool: 'forks', globalSetup: ['./test/globalSetup.ts'], setupFiles: ['./test/yield.setup.ts'] },
});
