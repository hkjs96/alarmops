// Last job of rehearsal-e2e.yml (#334, D-70): merges the result files of all jobs into the job summary.
//   node .github/scripts/rehearsal/summary.mjs
// Environment: RESULTS_DIR (the downloaded result files), R_<JOB> (needs.<job>.result of the eight jobs), INCIDENT_ID (the one job output),
// GITHUB_STEP_SUMMARY. This job holds no secret and no role. The text is made by lib.summarize, which reads whitelisted fields only.
// Tests: node --test .github/scripts/rehearsal/summary.test.mjs
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isEntryStrict } from '../entry-guard.mjs';
import { isSafeId, summarize } from './lib.mjs';

export const JOBS = ['precheck-db', 'aws-setup', 'aws-hold', 'db-read', 'db-tick', 'cleanup-aws', 'cleanup-db'];
const RESULT_VALUES = new Set(['success', 'failure', 'cancelled', 'skipped']);

export function jobResultsFromEnv(env) {
  const out = {};
  for (const j of JOBS) {
    const v = env[`R_${j.toUpperCase().replace(/-/g, '_')}`];
    if (RESULT_VALUES.has(v)) out[j] = v;
  }
  return out;
}

export function loadResults(dir) {
  if (!dir || !existsSync(dir)) return [];
  const results = [];
  for (const name of readdirSync(dir).filter((n) => /^[A-Za-z0-9._-]+\.json$/.test(n)).sort()) {
    try { results.push(JSON.parse(readFileSync(join(dir, name), 'utf8'))); } catch { /* an unreadable file counts as no result */ }
  }
  return results;
}

function main() {
  const incidentId = isSafeId(process.env.INCIDENT_ID) ? process.env.INCIDENT_ID : undefined;
  const { text, failed } = summarize({ results: loadResults(process.env.RESULTS_DIR), jobResults: jobResultsFromEnv(process.env), incidentId });
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  process.exitCode = failed ? 1 : 0;
}
if (isEntryStrict(import.meta.url, process.argv[1])) main();
