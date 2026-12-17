// Checks the environment config files (D-69, docs/CONFIG-VARIABLES.md). Entry file only: it has no "am I the main module" test,
// so running it always checks. Tests import config-schema.mjs and spawn this file.
//
//   node .github/scripts/check-config.mjs [--dir <config directory>]     (default: config/ of this repository)
//
// Output: `config-check ok <file> values=N pending=N off=N` or `::error::config-check <file|entry[i]> <position> <reason>`, and a last line
// `config-check ok files=N` or `::error::config-check FAIL problems=N`. Exit 0 only for the ok last line; 1 for a failure; 2 for a usage error.
// A value is never printed. Nothing is written to stderr. No network, no child processes.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkConfigText } from './config-schema.mjs';

const out = [];
let problems = 0;
const say = (line) => out.push(line);
const err = (where, code) => { problems += 1; say(`::error::config-check ${where} ${code}`); };

function finish(status) {
  say(problems === 0 ? `config-check ok files=${okFiles}` : `::error::config-check FAIL problems=${problems}`);
  process.stdout.write(out.join('\n') + '\n');
  process.exitCode = status ?? (problems === 0 ? 0 : 1);
}

let okFiles = 0;
try {
  const argv = process.argv.slice(2);
  let dir = fileURLToPath(new URL('../../config/', import.meta.url));
  let usage = false;
  if (argv.length === 0) { /* default directory */ }
  else if (argv.length === 2 && argv[0] === '--dir' && argv[1] !== '') dir = argv[1];
  else usage = true;

  if (usage) {
    err('usage', 'bad-arguments');
    finish(2);
  } else {
    let entries = null;
    try { entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); } catch { /* reported below */ }
    if (entries === null) err('config-dir', 'unreadable');
    else {
      const files = [];
      entries.forEach((e, i) => {
        if (/^(dev|prod)\.json$/.test(e.name) && e.isFile()) files.push(e.name);
        else err(`entry[${i}]`, 'unexpected-file');
      });
      if (files.length === 0) err('config-dir', 'no-config-files');
      for (const name of files) {
        let text;
        try { text = readFileSync(join(dir, name), 'utf8'); } catch { err(name, 'unreadable'); continue; }
        const r = checkConfigText(name, text);
        for (const p of r.problems) err(`${name} ${p.loc}`, p.code);
        if (r.problems.length === 0) {
          okFiles += 1;
          say(`config-check ok ${name} values=${r.counts.values} pending=${r.counts.pending} off=${r.counts.off}`);
        }
      }
    }
    finish();
  }
} catch {
  out.length = 0;
  problems = 0;
  err('internal', 'internal-error');
  finish(1);
}
