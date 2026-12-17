// deploy-console's use of config/production.json (D-69, issue #333 PR A).
//
//   node .github/scripts/console-config.mjs overlap <pulled-env-file>             # right after `vercel pull`, before any deploy step
//   node .github/scripts/console-config.mjs final-check <pulled-env-file> [config]  # check-console-deploy-env on pull + config values
//   node .github/scripts/console-config.mjs write-env <env-file> [config]           # CONSOLE_ORIGIN and TRUSTED_PROXY for build, smoke, rollback
//   VERCEL_BIN=... node .github/scripts/console-config.mjs deploy [config]          # vercel deploy --prebuilt --prod --env NAME ...
//
// The config values reach Vercel only as the CHILD PROCESS ENVIRONMENT of `vercel deploy --env NAME` (Node execFile: an argv array,
// no shell). The command line carries names, never values, and nothing here echoes a value: logs and the summary hold names only.
// Every command validates the config first (config-check.mjs) and stops on a problem. A value in the Vercel deployment metadata is
// visible to anyone who can read the deployment, so only non-secret values belong in the config (the schema and the secret scan enforce it).
import { execFile } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkConsoleDeployEnv, parseEnvFile } from './check-console-deploy-env.mjs';
import { CONSOLE_MANAGED, DEFAULT_CONFIG, consoleEnv, loadChecked, schemaFor } from './config-check.mjs';

/** Names of the pulled file that the config owns (`[SENSITIVE]` values included: the name decides). VERCEL_* system variables are ignored, case matters. */
export function findOverlap(pulledText) {
  const names = new Set();
  for (const raw of pulledText.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*[=:]/.exec(raw);
    if (m && !m[1].startsWith('VERCEL_')) names.add(m[1]);
  }
  return CONSOLE_MANAGED.filter((n) => names.has(n));
}

export function overlapMessage(names) {
  return [
    `Vercel 프로젝트(Production)에 config/production.json이 관리하는 변수가 남아 있어 배포를 멈췄다: ${names.join(', ')}`,
    '이것은 PR A(설정을 코드로, D-69) 병합 뒤 처음 나오면 정상이다. 운영 중인 콘솔은 바뀌지 않았다.',
    '이제 이 이름들의 값은 config/production.json의 값이 쓰인다(배포마다 넣는다). 같은 이름이 Vercel에도 있으면 어느 값이 쓰였는지 알 수 없어 일부러 멈춘다.',
    `1. 지우기: Vercel → 프로젝트 → Settings → Environment Variables → Production에서 위 이름(${names.join(', ')})을 지운다. Preview·Development는 그대로 둔다.`,
    '2. 다시 배포: GitHub → Actions → deploy-console → Run workflow. Vercel의 Redeploy 버튼은 쓸 수 없다(미리 빌드한 배포라 다시 배포가 되지 않는다).',
    '한 변수를 여러 환경(Production·Preview·Development)에 체크해 만들었다면 삭제하지 말고 변수 오른쪽 Edit에서 Production 체크만 해제한다(다른 환경 값은 그대로 남는다).',
    '지우기 전에 값이 config/production.json과 같은지 본다(다르면 그 파일 값이 쓰인다). Sensitive 변수는 값을 볼 수 없으므로 이름만 지운다.',
  ].join('\n');
}

/** check-console-deploy-env on the final set: pulled values plus config values (config wins; the overlap check already made them disjoint). */
export function finalEnvProblems(pulledText, configEnv) {
  const merged = { ...parseEnvFile(pulledText) };
  for (const [k, v] of Object.entries(configEnv)) if (v !== undefined) merged[k] = v;
  return checkConsoleDeployEnv(merged);
}

const FILE_NAMES = ['CONSOLE_ORIGIN', 'TRUSTED_PROXY'];

/** Appends the two values the build, the smoke check and the rollback read from the env file (the strip removed everything else). Throws when a value is missing. */
export function writeConfigEnv(file, configEnv) {
  for (const k of FILE_NAMES) {
    if (typeof configEnv[k] !== 'string' || !configEnv[k]) throw new Error(`${k}: config/production.json has no value; the build, the smoke check and the rollback need it in ${file}`);
  }
  const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const kept = existing.split(/\r?\n/).filter((l) => l && !FILE_NAMES.some((k) => new RegExp(`^\\s*(?:export\\s+)?${k}\\s*[=:]`).test(l)));
  writeFileSync(file, [...kept, ...FILE_NAMES.map((k) => `${k}=${configEnv[k]}`)].join('\n') + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
}

/** argv for `vercel`: names only after --env (the CLI reads the value from its own environment and fails when it is missing). */
export function buildDeployArgs(names) {
  for (const n of names) if (!CONSOLE_MANAGED.includes(n)) throw new Error(`name not allowed on the deploy command line: ${n}`);
  return ['deploy', '--prebuilt', '--prod', ...names.flatMap((n) => ['--env', n])];
}

// Values shorter than 4 characters (TRUSTED_PROXY=1) are not masked: masking them would garble the output and hides nothing.
const mask = (text, values) => {
  let t = String(text ?? '');
  for (const v of [...values].filter((x) => x && x.length >= 4).sort((a, b) => b.length - a.length)) t = t.split(v).join('***');
  return t;
};

/** The child (the pinned Vercel CLI) gets only what it needs, not the whole job environment: the Vercel credentials, the telemetry switches and the usual process basics. */
export const CHILD_ENV_KEEP = ['PATH', 'HOME', 'USER', 'TMPDIR', 'LANG', 'LC_ALL', 'CI', 'TERM', 'VERCEL_TOKEN', 'VERCEL_ORG_ID', 'VERCEL_PROJECT_ID', 'VERCEL_TELEMETRY_DISABLED', 'NEXT_TELEMETRY_DISABLED'];

/** @returns {Promise<{stdout: string, stderr: string}>} stderr already masked. Rejects with an error that carries no config value. */
export function runDeploy({ bin, configEnv, env = process.env, execFileImpl = execFile }) {
  const names = Object.keys(configEnv).filter((k) => typeof configEnv[k] === 'string' && configEnv[k] !== '');
  const args = buildDeployArgs(names);
  const values = names.map((k) => configEnv[k]);
  const childEnv = Object.fromEntries(CHILD_ENV_KEEP.filter((k) => env[k] !== undefined).map((k) => [k, env[k]]));
  for (const k of names) childEnv[k] = configEnv[k];
  return new Promise((resolve, reject) => {
    execFileImpl(bin, args, { env: childEnv, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(`vercel deploy failed (${err.code ?? err.signal ?? 'error'}); --env names: ${names.join(', ')}`);
        e.stderr = mask(stderr, values);
        e.stdout = mask(stdout, values);
        reject(e);
        return;
      }
      resolve({ stdout: String(stdout), stderr: mask(stderr, values) });
    });
  });
}

function appendSummary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text.endsWith('\n') ? text : text + '\n');
}

function loadConfig(file) {
  const { config, lines } = loadChecked(file, schemaFor(file));
  if (lines.length) {
    for (const l of lines) console.error(l);
    return null;
  }
  return config;
}

async function main(argv) {
  const [cmd, a, b] = argv;
  if (cmd === 'overlap') {
    let text;
    try {
      text = readFileSync(a, 'utf8');
    } catch {
      console.error(`::error::overlap check: cannot read ${a}`);
      return 1;
    }
    const names = findOverlap(text);
    if (names.length) {
      const m = overlapMessage(names);
      console.error(`::error::${m.split('\n')[0]}`);
      console.error(m.split('\n').slice(1).join('\n'));
      appendSummary(`### deploy-console: Vercel에 남은 변수 때문에 배포 전에 멈춤\n\n${m}\n`);
      return 1;
    }
    console.log('no console-managed variable is left in the Vercel project (Production)');
    return 0;
  }
  if (cmd === 'final-check') {
    const config = loadConfig(b ?? DEFAULT_CONFIG);
    if (!config) return 1;
    let text;
    try {
      text = readFileSync(a, 'utf8');
    } catch {
      console.error(`::error::final check: cannot read ${a}`);
      return 1;
    }
    const problems = finalEnvProblems(text, consoleEnv(config));
    if (problems.length) {
      for (const p of problems) console.error(`::error::console deploy environment (pull + config/production.json): ${p}`);
      return 1;
    }
    console.log('console deploy environment ok (pulled variables + config/production.json)');
    return 0;
  }
  if (cmd === 'write-env') {
    const config = loadConfig(b ?? DEFAULT_CONFIG);
    if (!config) return 1;
    try {
      writeConfigEnv(a, consoleEnv(config));
    } catch (e) {
      console.error(`::error::${e.message}`);
      return 1;
    }
    console.log(`wrote ${FILE_NAMES.join(', ')} from config/production.json to the env file`);
    return 0;
  }
  if (cmd === 'deploy') {
    const config = loadConfig(a ?? DEFAULT_CONFIG);
    if (!config) return 1;
    const mode = config.console.centralOutputs;
    if (mode === 'required') {
      console.error('::error::console.centralOutputs is "required", but this version of deploy-console cannot read the central stack outputs yet. Set it to "skip" in config/production.json.');
      return 1;
    }
    const msg = 'console.centralOutputs=skip: deploy-console does not read the central stack outputs; the infrastructure variables stay as set in the Vercel project. After step 4 of docs/GO-LIVE.md a one-line PR changes this value to required.';
    console.error(msg);
    appendSummary(`- ${msg}`);
    const bin = process.env.VERCEL_BIN;
    if (!bin) {
      console.error('::error::VERCEL_BIN is not set');
      return 2;
    }
    const configEnv = consoleEnv(config);
    const names = Object.keys(configEnv);
    console.error(`vercel deploy --prebuilt --prod, runtime variables by name: ${names.join(', ')}`);
    appendSummary(`- Runtime variables passed by name from config/production.json: ${names.join(', ')}`);
    try {
      const r = await runDeploy({ bin, configEnv });
      if (r.stderr) process.stderr.write(r.stderr);
      process.stdout.write(r.stdout);
      return 0;
    } catch (e) {
      console.error(`::error::${e.message}`);
      if (e.stderr) process.stderr.write(e.stderr);
      return 1;
    }
  }
  console.error('usage: console-config.mjs overlap|final-check|write-env|deploy ...');
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
