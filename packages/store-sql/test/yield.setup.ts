/**
 * Gives the event loop one turn after every test (setupFiles of vitest.config.ts, #476).
 * PGlite answers in-process through microtasks only, so a long file (contract.api.test.ts) can run for more than a minute
 * without the worker ever reading its IPC channel. Vitest 3 reports progress in the middle of the run and gives each report
 * 60 s to be answered: the run then ends with `Timeout calling "onTaskUpdate"` although every test passed.
 */
import { afterEach } from 'vitest';

const turn = setImmediate; // the real one: a test may have fake timers on
afterEach(() => new Promise<void>((resolve) => { turn(resolve); }));
