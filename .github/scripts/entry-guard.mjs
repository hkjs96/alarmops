// Shared by every script that runs when started directly and does nothing when imported (#370, #380).
// Fail closed: if node started a file with this script's own name but the real paths do not match, a plain "not the entry"
// would make the script exit 0 without doing anything and the workflow step would be green. That case stops with exit 1.
import { realpathSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

/** True when the module at `metaUrl` is the script node was started with. Real paths are compared, so a symlink to the script works. */
export function isEntry(metaUrl, argv1) {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}

/** 'run' (this is the entry), 'import' (another file started node, e.g. a test), 'fail' (argv[1] has this file's name but is not it). */
export function entryDecision(metaUrl, argv1) {
  if (!argv1) return 'import';
  if (isEntry(metaUrl, argv1)) return 'run';
  return basename(argv1) === basename(fileURLToPath(metaUrl)) ? 'fail' : 'import';
}

/** isEntry that exits 1 on 'fail'. The message has no path and no value. `exit` is an argument for tests only. */
export function isEntryStrict(metaUrl, argv1, exit = (c) => process.exit(c)) {
  const d = entryDecision(metaUrl, argv1);
  if (d === 'fail') {
    console.error('::error::entry check failed');
    exit(1);
    return false;
  }
  return d === 'run';
}
