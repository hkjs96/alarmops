import { defineConfig } from 'vitest/config';

// Tests against a throw-away Postgres (TEST_DATABASE_URL, localhost only), connecting AS alarmops_monitor.
export default defineConfig({ test: { include: ['test/pg/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 120_000, fileParallelism: false } });
