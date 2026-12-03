import { defineConfig } from 'vitest/config';

// `npm test`: everything except the real-Postgres tests (`npm run test:sql`, test/pg).
export default defineConfig({ test: { include: ['test/**/*.test.ts'], exclude: ['test/pg/**', 'node_modules/**'] } });
