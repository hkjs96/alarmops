// Resolves config/<env>.json and the human-entered variables into the central stack parameters (D-69, #391 PR-A, docs/CONFIG-VARIABLES.md),
// compares them with the change set (plan) and checks the change set before it is executed (apply).
//
//   node .github/scripts/resolve-config.mjs central --config <file> --out <params file>      (env: the human variables, CENTRAL_DEPLOY_ROLE_ARN)
//   node .github/scripts/resolve-config.mjs compare --expected <params file> --actual <change set Parameters json>
//   node .github/scripts/resolve-config.mjs verify  --config <file> --actual <change set Parameters json> --template-names <file>
//
// Output rule (one for every command): a value never reaches stdout or stderr, and nothing hash-like is printed (a hash of a domain or
// an account id can be guessed back). Success prints `::warning::resolve-config <KEY> <code>` lines (name and code only) and then exactly one
// line `resolve-config ok <command> names=N`. Failure prints `::error::resolve-config <where> <code>` lines and a last
// `::error::resolve-config FAIL problems=N`. Exit 0 ok, 1 failure, 2 usage. Values are written only to the `--out` file (mode 0600).
//
// Where each key comes from (plan391 v3, section 3):
//   - the config file `values` / `off` decide a key; a human variable with the same name is then a warning (same value) or an error
//     (different value); on an `off` key any non-empty human variable is an error (R3);
//   - `pending`: a key that is not a human-input key reads its human variable, otherwise the template default; a human-input key
//     (config-schema.mjs HUMAN_INPUT_KEYS) always reads its human variable;
//   - REMEDIATION_EXECUTION is closed: only the config file can open it, a human variable "true" is an error (D3);
//   - values a person typed are checked against HUMAN_FORMATS and the secret rules (R2); the account of every ARN must be the account of
//     CENTRAL_DEPLOY_ROLE_ARN.
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { checkConfigText, contentCodes, HUMAN_FORMATS, HUMAN_INPUT_KEYS, PLACEHOLDER } from './config-schema.mjs';
import { isEntryStrict } from './entry-guard.mjs';

/** The optional central stack parameters this resolver owns, in the order they are written. `def` is the template Default
 * (infra/test/test_deploy_config_wiring.py compares them with central.yaml). `arn`: the account part is checked. `closed`: see above. */
export const CENTRAL_PARAMS = [
  { key: 'SES_IDENTITY_ARN', param: 'SesIdentityArn', def: '', arn: true },
  { key: 'SES_FROM_ADDRESS', param: 'SesFromAddress', def: '' },
  { key: 'SSO_ALLOWED_DOMAINS', param: 'SsoAllowedDomains', def: '' },
  { key: 'ALARM_TOPIC_ARN', param: 'AlarmTopicArn', def: '', arn: true },
  { key: 'CENTRAL_BUS_NAME', param: 'CentralBusName', def: 'alarmops-central' },
  { key: 'DLQ_OPS_ROLE_ARN', param: 'DlqOpsRoleArn', def: '', arn: true },
  { key: 'REMEDIATION_EXECUTION', param: 'RemediationExecution', def: 'false', closed: true },
];

const DEPLOY_ROLE_RE = /^arn:(?:aws|aws-cn|aws-us-gov):iam::([0-9]{12}):role\/[A-Za-z0-9_+=,.@/-]+$/;
const ARN_ACCOUNT_RE = /^arn:[^:]*:[^:]*:[^:]*:([0-9]{12}):/;

/** The human variable of a key: '' when unset or blank. A value with surrounding space is kept as is (reported as untrimmed). */
const humanOf = (env, key) => {
  const v = env?.[key];
  return typeof v === 'string' && v.trim() !== '' ? v : '';
};

function accountOf(env, add) {
  const m = DEPLOY_ROLE_RE.exec(env?.CENTRAL_DEPLOY_ROLE_ARN ?? '');
  if (!m) { add('CENTRAL_DEPLOY_ROLE_ARN', 'bad-format'); return null; }
  return m[1];
}

/** Checks one value that a person typed (or that arrives in a change set): codes of the rules, format, account, trimmed. */
function checkHumanValue(spec, value, account, add, name = spec.key) {
  if (value === '') return;
  if (value !== value.trim()) add(name, 'untrimmed-value');
  for (const c of contentCodes(value, spec.key, { human: true })) add(name, c);
  if (!HUMAN_FORMATS[spec.key].test(value)) { add(name, 'bad-format'); return; }
  if (spec.arn && account) {
    const m = ARN_ACCOUNT_RE.exec(value);
    if (m && m[1] !== account) add(name, 'account-mismatch');
  }
}

/** Cross rules on the resolved values (by key): the SES pair. */
function crossChecks(byKey, add) {
  const id = byKey.SES_IDENTITY_ARN ?? '';
  const from = byKey.SES_FROM_ADDRESS ?? '';
  if ((id !== '') !== (from !== '')) { add('SES_IDENTITY_ARN', 'ses-pair'); return; }
  if (id && HUMAN_FORMATS.SES_IDENTITY_ARN.test(id) && HUMAN_FORMATS.SES_FROM_ADDRESS.test(from)) {
    const idDomain = id.slice(id.indexOf(':identity/') + ':identity/'.length);
    const dom = from.slice(from.indexOf('@') + 1);
    if (dom !== idDomain && !dom.endsWith(`.${idDomain}`)) add('SES_FROM_ADDRESS', 'ses-domain-mismatch');
  }
}

function parseConfig(fileName, configText, add) {
  const r = checkConfigText(fileName, configText);
  if (r.problems.length > 0) {
    for (const p of r.problems) add(`config ${p.loc}`, p.code);
    return null;
  }
  const c = JSON.parse(configText);
  const placement = {};
  for (const k of Object.keys(c.values)) placement[k] = 'values';
  for (const k of c.off) placement[k] = 'off';
  for (const k of c.pending) placement[k] = 'pending';
  return { values: c.values, placement };
}

/** @returns {{ params: [string, string][], problems: {where:string, code:string}[], warnings: {where:string, code:string}[] }} */
export function resolveCentral(fileName, configText, env) {
  const problems = [];
  const warnings = [];
  const add = (where, code) => problems.push({ where, code });
  const warn = (where, code) => warnings.push({ where, code });
  const account = accountOf(env, add);
  const cfg = parseConfig(fileName, configText, add);
  if (!cfg) return { params: [], problems, warnings };

  const params = [];
  const byKey = {};
  for (const spec of CENTRAL_PARAMS) {
    const { key } = spec;
    const place = cfg.placement[key];
    const human = humanOf(env, key);
    const isHumanKey = HUMAN_INPUT_KEYS.includes(key);
    let value = spec.def;
    let fromHuman = false;

    if (spec.closed) {
      // REMEDIATION_EXECUTION: the human variable is never a source
      if (human === 'true') add(key, 'human-var-opens');
      else if (place === 'off' && human) add(key, 'human-var-on-off-key');
      if (place === 'values') value = cfg.values[key];
    } else if (place === 'off') {
      if (human) add(key, 'human-var-on-off-key');
    } else if (place === 'values') {
      value = cfg.values[key].replaceAll(PLACEHOLDER, account ?? PLACEHOLDER);
      if (human) {
        if (human === value) warn(key, 'shadowed-by-human-var'); else add(key, 'human-var-differs');
      }
    } else if (isHumanKey || place === 'pending') {
      if (human) { value = human; fromHuman = true; }
    }
    if (fromHuman) checkHumanValue(spec, value, account, add, key);
    byKey[key] = value;
    params.push([spec.param, value]);
  }
  crossChecks(byKey, add);
  return { params, problems, warnings };
}

/** The Parameters of `describe-change-set` as a map name -> ParameterValue (ResolvedValue is for SSM parameters, not used here). */
function changeSetMap(actualText, add) {
  let list;
  try { list = JSON.parse(actualText); } catch { add('change-set-parameters', 'invalid-json'); return null; }
  if (!Array.isArray(list)) { add('change-set-parameters', 'not-array'); return null; }
  const map = new Map();
  for (const p of list) {
    if (p === null || typeof p !== 'object' || typeof p.ParameterKey !== 'string') { add('change-set-parameters', 'bad-entry'); return null; }
    map.set(p.ParameterKey, typeof p.ParameterValue === 'string' ? p.ParameterValue : '');
  }
  return map;
}

/** plan: every parameter the resolver wrote must be in the change set with the same value. Other parameters are not looked at. */
export function compareParams(expectedText, actualText) {
  const problems = [];
  const add = (where, code) => problems.push({ where, code });
  const actual = changeSetMap(actualText, add);
  const expected = [];
  for (const line of expectedText.split('\n')) {
    if (line === '') continue;
    const i = line.indexOf('=');
    if (i < 1) { add('expected-file', 'bad-line'); continue; }
    expected.push([line.slice(0, i), line.slice(i + 1)]);
  }
  if (actual) {
    for (const [name, value] of expected) {
      if (!actual.has(name)) add(name, 'param-missing');
      else if (actual.get(name) !== value) add(name, 'param-differs');
    }
  }
  return { problems, warnings: [], names: expected.length };
}

/**
 * apply: the change set that is about to run. The name set must be exactly the template's Parameters (the processed template of the same
 * change set); parameters this resolver does not own are checked by name only; the owned ones by format, rules and account, and the ones
 * the config file decides must equal the file. Human variables are not read.
 */
export function verifyChangeSet(fileName, configText, actualText, templateNamesText, env) {
  const problems = [];
  const add = (where, code) => problems.push({ where, code });
  const account = accountOf(env, add);
  const cfg = parseConfig(fileName, configText, add);
  const actual = changeSetMap(actualText, add);
  if (!cfg || !actual) return { problems, warnings: [], names: 0 };

  const names = new Set(templateNamesText.split('\n').map((l) => l.trim()).filter(Boolean));
  for (const n of names) if (!actual.has(n)) add(n, 'param-missing');
  for (const n of actual.keys()) if (!names.has(n)) add(n, 'param-unexpected');

  const byKey = {};
  for (const spec of CENTRAL_PARAMS) {
    if (!actual.has(spec.param)) continue;
    const value = actual.get(spec.param);
    const place = cfg.placement[spec.key];
    byKey[spec.key] = value;
    if (place === 'values') {
      const want = cfg.values[spec.key].replaceAll(PLACEHOLDER, account ?? PLACEHOLDER);
      if (value !== want) add(spec.param, 'config-value-differs');
    } else if (place === 'off' || spec.closed) {
      if (value !== spec.def) add(spec.param, 'config-value-differs'); // off and pending REMEDIATION_EXECUTION: only the default
    }
    if (place !== 'values' && !spec.closed) checkHumanValue(spec, value, account, add, spec.param);
    if (spec.closed && value !== 'true' && value !== 'false') add(spec.param, 'bad-format');
  }
  crossChecks(byKey, add);
  return { problems, warnings: [], names: actual.size };
}

// ---- command line --------------------------------------------------------------------------------------------------------
function parseArgs(argv, allowed) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    if (!allowed.includes(flag) || argv[i + 1] === undefined || argv[i + 1] === '') return null;
    out[flag.slice(2)] = argv[i + 1];
  }
  return allowed.every((f) => out[f.slice(2)] !== undefined) ? out : null;
}

function main(argv, env) {
  const lines = [];
  const finish = (code) => { process.stdout.write(lines.join('\n') + '\n'); process.exitCode = code; };
  const fail = (problems) => {
    for (const p of problems) lines.push(`::error::resolve-config ${p.where} ${p.code}`);
    lines.push(`::error::resolve-config FAIL problems=${problems.length}`);
    finish(1);
  };
  try {
    const [cmd, ...rest] = argv;
    const spec = { central: ['--config', '--out'], compare: ['--expected', '--actual'], verify: ['--config', '--actual', '--template-names'] }[cmd];
    const args = spec ? parseArgs(rest, spec) : null;
    if (!args) { lines.push('::error::resolve-config usage bad-arguments'); finish(2); return; }
    const read = (p) => readFileSync(p, 'utf8');
    const base = (p) => p.split(/[\\/]/).pop();
    let r;
    if (cmd === 'central') {
      r = resolveCentral(base(args.config), read(args.config), env);
      if (r.problems.length === 0) {
        writeFileSync(args.out, r.params.map(([k, v]) => `${k}=${v}\n`).join(''), { mode: 0o600 });
        chmodSync(args.out, 0o600);
        r.names = r.params.length;
      }
    } else if (cmd === 'compare') r = compareParams(read(args.expected), read(args.actual));
    else r = verifyChangeSet(base(args.config), read(args.config), read(args.actual), read(args['template-names']), env);
    if (r.problems.length > 0) { fail(r.problems); return; }
    for (const w of r.warnings) lines.push(`::warning::resolve-config ${w.where} ${w.code}`);
    lines.push(`resolve-config ok ${cmd} names=${r.names}`);
    finish(0);
  } catch {
    lines.length = 0;
    fail([{ where: 'internal', code: 'internal-error' }]);
  }
}

if (isEntryStrict(import.meta.url, process.argv[1])) main(process.argv.slice(2), process.env);
