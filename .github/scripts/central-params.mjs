// Resolves the ten central stack parameters for deploy-central (D-69, issue #391, docs/CONFIG-VARIABLES.md).
//
//   node .github/scripts/central-params.mjs --config config/dev.json --out "$RUNNER_TEMP/central-params.txt"
//
// Input : the config file, env VAR_<KEY> (the GitHub `central` environment variables), env SECRET_<KEY> and VARSET_<KEY> for the five
//         identifying keys (#422: SECRET_<KEY> = the `central` environment secret, VARSET_<KEY>=true when a variable of that name still
//         exists) and CENTRAL_DEPLOY_ROLE_ARN (the account for the {CENTRAL_ACCOUNT_ID} placeholder).
// Output: on success the --out file (written to a temporary file, then renamed): one `Name=value` per line, an empty value as
//         `Name=""`, the ten parameters always, in a fixed order. stdout: `central-params ok` and `<Name> source=config|variable|secret|default`.
//         When GITHUB_OUTPUT is set, `account=<12 digits>` is appended to it (the plan job compares it with the credentials' account).
//         On any problem: `::error::central-params <KEY> <reason>` and exit 1, and NO output file. A value is never printed.
// Reasons: unsafe-char, bad-format, config-var-only-key, secret-missing, deploy-role-arn-format, config-unreadable, schema-invalid.
// Warnings: config-overrides-variable, config-overrides-secret (SES keys), variable-still-set (a secret is used, the old variable remains).
// A value from a secret is written unchanged (no trimming), so the `Parameter overrides` line matches the secret and GitHub masks it.
// Only node built-ins and config-schema.mjs are imported (the plan job has no npm).
import { appendFileSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkConfigText, FORMATS, PLACEHOLDER } from './config-schema.mjs';

// [config/env key, CloudFormation parameter, template default, kind]
const PARAMS = [
  ['VERCEL_OIDC_PROVIDER_ARN', 'VercelOidcProviderArn', null, 'vercel'],
  ['VERCEL_TEAM_SLUG', 'VercelTeamSlug', null, 'vercel'],
  ['VERCEL_PROJECT_NAME', 'VercelProjectName', null, 'vercel'],
  ['SES_IDENTITY_ARN', 'SesIdentityArn', '', 'config'],
  ['SES_FROM_ADDRESS', 'SesFromAddress', '', 'config'],
  ['SSO_ALLOWED_DOMAINS', 'SsoAllowedDomains', '', 'config'],
  ['ALARM_TOPIC_ARN', 'AlarmTopicArn', '', 'config'],
  ['CENTRAL_BUS_NAME', 'CentralBusName', 'alarmops-central', 'config'],
  ['DLQ_OPS_ROLE_ARN', 'DlqOpsRoleArn', '', 'config'],
  ['REMEDIATION_EXECUTION', 'RemediationExecution', 'false', 'config'],
];
// Never read from the config file (the value is a company domain; it is a `central` environment secret, #422).
export const VAR_ONLY_KEYS = ['SSO_ALLOWED_DOMAINS'];
// The five identifying values read from `central` environment secrets (SECRET_<KEY>); the old variable is only seen as VARSET_<KEY>.
const SECRET_KEYS = ['VERCEL_OIDC_PROVIDER_ARN', 'VERCEL_TEAM_SLUG', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'SSO_ALLOWED_DOMAINS'];
const ARN_KEYS = ['SES_IDENTITY_ARN', 'ALARM_TOPIC_ARN', 'DLQ_OPS_ROLE_ARN']; // the account sits in the value
// Same patterns as the template parameters (infra/aws/central.yaml).
const VERCEL_FORMATS = {
  VERCEL_OIDC_PROVIDER_ARN: /^arn:aws[a-z-]*:iam::[0-9]{12}:oidc-provider\/oidc\.vercel\.com(\/[a-z0-9][a-z0-9-]{0,62})?$/,
  VERCEL_TEAM_SLUG: /^[a-z0-9][a-z0-9-]{0,62}$/,
  VERCEL_PROJECT_NAME: /^[A-Za-z0-9._-]{1,100}$/,
};
// A GitHub variable (the pre-#391 way, docs/GO-LIVE.md 4-2) is checked against the template's own AllowedPattern, not the stricter
// config-file FORMATS: an e-mail identity, any From address, another account's topic and upper-case domains stay valid there.
// AlarmTopicArn has no template pattern; an SNS topic ARN is required.
const VAR_FORMATS = {
  SES_IDENTITY_ARN: /^arn:aws[a-z-]*:ses:[a-z0-9-]+:[0-9]{12}:identity\/[A-Za-z0-9.@_-]+$/,
  SES_FROM_ADDRESS: /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/,
  SSO_ALLOWED_DOMAINS: /^[A-Za-z0-9.-]+(,[A-Za-z0-9.-]+)*$/,
  ALARM_TOPIC_ARN: /^arn:aws[a-z-]*:sns:[a-z0-9-]+:[0-9]{12}:[A-Za-z0-9._-]{1,256}$/,
  CENTRAL_BUS_NAME: /^[A-Za-z0-9._-]{1,64}$/,
  DLQ_OPS_ROLE_ARN: /^arn:aws[a-z-]*:iam::[0-9]{12}:role\/[A-Za-z0-9+=,.@_/-]+$/,
  REMEDIATION_EXECUTION: /^(true|false)$/,
};
const UNSAFE_RE = /[\s"'\\=\u0000-\u001f\u007f]/;
const MAX_LENGTH = 512;
const ROLE_RE = /^arn:aws[a-z-]*:iam::([0-9]{12}):role\//;

const errors = [];
const fail = (key, reason) => { errors.push(`::error::central-params ${key} ${reason}`); };

function parseArgs(argv) {
  if (argv.length === 4 && argv[0] === '--config' && argv[2] === '--out' && argv[1] && argv[3]) return { config: argv[1], out: argv[3] };
  if (argv.length === 4 && argv[0] === '--out' && argv[2] === '--config' && argv[1] && argv[3]) return { config: argv[3], out: argv[1] };
  return null;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args === null) { fail('usage', 'bad-arguments'); return null; }

  const m = ROLE_RE.exec(process.env.CENTRAL_DEPLOY_ROLE_ARN ?? '');
  if (m === null) fail('CENTRAL_DEPLOY_ROLE_ARN', 'deploy-role-arn-format');
  const account = m === null ? null : m[1];

  let text = null;
  let parsed = null;
  try { text = readFileSync(args.config, 'utf8'); } catch { fail('config', 'config-unreadable'); }
  if (text !== null) { try { parsed = JSON.parse(text); } catch { parsed = null; } }
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const values = isObj(parsed) && isObj(parsed.values) ? parsed.values : {};
  const off = new Set(isObj(parsed) && Array.isArray(parsed.off) ? parsed.off.filter((x) => typeof x === 'string') : []);

  const picked = []; // { name, value, source }
  for (const [key, name, dflt, kind] of PARAMS) {
    const fromSecret = SECRET_KEYS.includes(key);
    const variable = process.env[`${fromSecret ? 'SECRET' : 'VAR'}_${key}`] ?? ''; // the environment value (secret or variable)
    const envSource = fromSecret ? 'secret' : 'variable';
    const oldVariableSet = fromSecret && process.env[`VARSET_${key}`] === 'true';
    const envUsed = kind === 'vercel' || !(Object.hasOwn(values, key) || off.has(key)); // the value comes from the environment
    if (oldVariableSet) {
      if (variable === '' && envUsed) { fail(key, 'secret-missing'); picked.push({ name, value: '', source: envSource }); continue; }
      if (variable !== '') process.stdout.write(`::warning::central-params ${key} variable-still-set\n`);
    }
    const check = (value, from) => { // returns the value to write, or null after reporting
      if (typeof value !== 'string') { fail(key, 'bad-format'); return null; }
      if (UNSAFE_RE.test(value)) { fail(key, 'unsafe-char'); return null; }
      if (value.length > MAX_LENGTH) { fail(key, 'bad-format'); return null; }
      if (kind === 'vercel') {
        if (!VERCEL_FORMATS[key].test(value)) { fail(key, 'bad-format'); return null; }
        return value;
      }
      if (from === 'variable') {
        if (!VAR_FORMATS[key].test(value)) { fail(key, 'bad-format'); return null; }
        return value;
      }
      let v = value;
      if (ARN_KEYS.includes(key)) {
        // The file always carries the placeholder, which becomes the account of CENTRAL_DEPLOY_ROLE_ARN.
        if (!FORMATS[key].test(v)) { fail(key, 'bad-format'); return null; }
        if (account === null) return null; // already reported
        return v.split(PLACEHOLDER).join(account);
      }
      if (!FORMATS[key].test(v)) { fail(key, 'bad-format'); return null; }
      return v;
    };

    if (kind === 'vercel') {
      const v = check(variable, 'variable');
      picked.push({ name, value: v ?? '', source: envSource });
      continue;
    }
    if (Object.hasOwn(values, key)) {
      if (VAR_ONLY_KEYS.includes(key)) { fail(key, 'config-var-only-key'); picked.push({ name, value: '', source: 'config' }); continue; }
      if (variable !== '') process.stdout.write(`::warning::central-params ${key} config-overrides-${envSource}\n`);
      const v = check(values[key], 'config');
      picked.push({ name, value: v ?? '', source: 'config' });
    } else if (off.has(key)) {
      picked.push({ name, value: dflt, source: 'default' });
    } else if (variable !== '') { // pending (a key placed nowhere is reported by the schema check below)
      const v = check(variable, 'variable');
      picked.push({ name, value: v ?? '', source: envSource });
    } else {
      picked.push({ name, value: dflt, source: 'default' });
    }
  }

  // The whole file must also pass check-config (forbidden content, shape, every key placed once). Only positions are printed.
  if (text !== null && errors.length === 0) {
    for (const p of checkConfigText(args.config.split(/[\\/]/).pop(), text).problems) fail(p.loc, 'schema-invalid');
  }
  if (errors.length > 0) return null;
  return { picked, account, args };
}

let status = 1;
try {
  const r = main();
  if (r === null) {
    process.stdout.write(errors.map((e) => `${e}\n`).join(''));
  } else {
    const body = r.picked.map((p) => `${p.name}=${p.value === '' ? '""' : p.value}\n`).join('');
    const tmp = join(dirname(r.args.out), `.central-params.${process.pid}.tmp`);
    try {
      writeFileSync(tmp, body, { mode: 0o600 });
      renameSync(tmp, r.args.out);
    } catch (e) {
      try { rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
      throw e;
    }
    process.stdout.write(`central-params ok\n${r.picked.map((p) => `${p.name} source=${p.source}\n`).join('')}`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `account=${r.account}\n`);
    status = 0;
  }
} catch {
  process.stdout.write('::error::central-params internal internal-error\n');
}
process.exitCode = status;
