import { createHandler } from './runtime.js';

/** Lambda entry (infra: CodeUri dist/watcher, Handler index.handler). Nothing is read at import time. */
export const handler = createHandler();
