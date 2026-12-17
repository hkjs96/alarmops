// Schema and checker for config/<env>.json (D-69, issue #333, docs/CONFIG-VARIABLES.md). Library only; the CLI is check-config.mjs.
//
//   checkConfigText(fileName, text) -> { problems: [{ loc, code }], counts: { values, pending, off } | null }
//
// Output safety: a problem is a position (`values.KEY` for a name in the allow list, otherwise `values[3]`, `pending[2]`, `off[0]`,
// `top-level[1]`, `entry[i]`) and a reason code. No value, no unknown key, no pending/off item and no JSON error text is ever put
// into a problem. Only node built-ins are imported (none are needed here).

// ---- the 31 names (docs/CONFIG-VARIABLES.md). cls: a secret, b infrastructure output, c setting kept in config/, d bootstrap / trust input.
const list = (cls, names) => names.map((name) => [name, cls]);
export const CLASSES = Object.fromEntries([
  ...list('a', ['DATABASE_URL', 'SESSION_SECRET', 'TICK_SECRET', 'VERIFY_HASH_SECRET', 'GOOGLE_CLIENT_SECRET', 'SSO_ALLOWED_EMAILS']),
  ...list('b', ['ALARM_COMMANDS_QUEUE_URL', 'ALARM_COMMANDS_EXPECTED_ACCOUNT', 'AWS_ROLE_ARN', 'SLACK_BOT_TOKEN_SECRET_ARN', 'CENTRAL_ROLE_ARN',
    'CENTRAL_EVENT_BUS_ARN', 'REMEDIATOR_CALLER_ROLE_ARN']),
  ...list('c', ['CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'DATABASE_POOLER', 'GOOGLE_CLIENT_ID', 'SSO_ALLOWED_DOMAINS', 'BUS_ALLOWLIST_GUARD',
    'AWS_PARTITION', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'ALARM_TOPIC_ARN', 'CENTRAL_BUS_NAME', 'DLQ_OPS_ROLE_ARN', 'REMEDIATION_EXECUTION']),
  ...list('d', ['CENTRAL_DEPLOY_ROLE_ARN', 'VERCEL_OIDC_PROVIDER_ARN', 'SAM_ARTIFACT_BUCKET', 'VERCEL_TEAM_SLUG', 'VERCEL_PROJECT_NAME']),
]);
export const FORBIDDEN_KEYS = ['MOCK_API', 'E2E_ALLOW_MOCK'];
export const CONFIG_KEYS = Object.keys(CLASSES).filter((k) => CLASSES[k] === 'c');
export const REQUIRED_KEYS = ['CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'GOOGLE_CLIENT_ID', 'SSO_ALLOWED_DOMAINS'];
export const GITHUB_VARS = ['CENTRAL_DEPLOY_ROLE_ARN', 'VERCEL_OIDC_PROVIDER_ARN', 'VERCEL_TEAM_SLUG', 'VERCEL_PROJECT_NAME', 'SAM_ARTIFACT_BUCKET',
  'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'SSO_ALLOWED_DOMAINS', 'ALARM_TOPIC_ARN', 'CENTRAL_BUS_NAME', 'DLQ_OPS_ROLE_ARN', 'REMEDIATION_EXECUTION'];
// Keys a person types into GitHub / Vercel variables (12/17 user decision: company domains stay out of the public repository; D4: the
// DLQ ops role feeds a resource policy). They are `pending` in the file forever (or `off` when optional), never in `values`.
export const HUMAN_INPUT_KEYS = ['CONSOLE_ORIGIN', 'SSO_ALLOWED_DOMAINS', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'DLQ_OPS_ROLE_ARN'];
export const TOP_KEYS = ['version', 'env', 'values', 'pending', 'off'];
export const ROLE_LOCAL_PARTS = ['noreply', 'no-reply', 'alarmops', 'alerts', 'notifications', 'ops'];
export const PLACEHOLDER = '{CENTRAL_ACCOUNT_ID}';
const MAX_VALUE_LENGTH = 512;

// ---- formats -------------------------------------------------------------------------------------------------------
const LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
const DOMAIN = `${LABEL}(?:\\.${LABEL})+`;
const PART = '(aws|aws-cn|aws-us-gov)';
const REGION = '[a-z]{2}(?:-[a-z]+)+-[0-9]+';
const PH = '\\{CENTRAL_ACCOUNT_ID\\}';
// Exactly 12 digits (the project number): check-config.test.mjs requires an 11-digit variant to be refused, not exempted.
export const GOOGLE_CLIENT_ID_RE = /^[0-9]{12}-[a-z0-9]{32}\.apps\.googleusercontent\.com$/;
const ROLE = ROLE_LOCAL_PARTS.join('|');
// `acct` is the account part of the ARN keys: the placeholder in the file, 12 digits for a value a person typed (HUMAN_FORMATS).
// Both must keep the capture groups the same: group 1 = partition, SES_IDENTITY_ARN group 2 = identity domain, SES_FROM_ADDRESS group 1 = domain.
const makeFormats = (acct) => ({
  CONSOLE_ORIGIN: new RegExp(`^https://${DOMAIN}$`),
  TRUSTED_PROXY: /^1$/,
  DATABASE_POOLER: /^(transaction|direct)$/,
  GOOGLE_CLIENT_ID: GOOGLE_CLIENT_ID_RE,
  SSO_ALLOWED_DOMAINS: new RegExp(`^${DOMAIN}(?:,${DOMAIN})*$`),
  SES_IDENTITY_ARN: new RegExp(`^arn:${PART}:ses:${REGION}:${acct}:identity/(${DOMAIN})$`),
  SES_FROM_ADDRESS: new RegExp(`^(?:${ROLE})@(${DOMAIN})$`),
  ALARM_TOPIC_ARN: new RegExp(`^arn:${PART}:sns:${REGION}:${acct}:[A-Za-z0-9_-]{1,256}$`),
  CENTRAL_BUS_NAME: /^[A-Za-z0-9._-]{1,64}$/,
  DLQ_OPS_ROLE_ARN: new RegExp(`^arn:${PART}:iam::${acct}:role/(?:[A-Za-z0-9_+=,.-]+/)*[A-Za-z0-9_+=,.-]{1,64}$`),
  REMEDIATION_EXECUTION: /^(true|false)$/,
  BUS_ALLOWLIST_GUARD: /^true$/,
  AWS_PARTITION: /^(aws|aws-cn|aws-us-gov)$/,
});
export const FORMATS = makeFormats(PH);
export const HUMAN_FORMATS = makeFormats('(?:[0-9]{12})');
const ARN_KEYS = ['SES_IDENTITY_ARN', 'ALARM_TOPIC_ARN', 'DLQ_OPS_ROLE_ARN'];

// ---- forbidden content (applied to every value, key name and pending/off item) -----------------------------------------
const RULES = [
  ['aws-access-key', /(?:AKIA|ASIA)[0-9A-Z]{16}/],
  ['github-token', /gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{10,}/],
  ['slack-token', /xox[baprs]-[0-9A-Za-z]/],
  ['google-secret', /GOCSPX-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{20,}/],
  ['pem-block', /-----BEGIN/],
  ['jwt', /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+/],
  ['url-credentials', /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/\s@]*:[^/\s@]*@/],
  ['sso-address', /awsapps\.com|portal\.sso\.|identitycenter/i],
  ['externalid', /external[-_]?id/i],
  ['uuid', /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i],
];
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const ACCOUNT_ID_RE = /(?<![0-9])[0-9]{12}(?![0-9])/;
const DIGITS_LONG_RE = /[0-9]{32,}/;
const DIGITS_13_RE = /[0-9]{13,}/; // an account id is exactly 12 digits; a longer run can carry one (security recommendation 2 on #406)

function highEntropy(s) {
  for (const m of s.matchAll(/[A-Za-z0-9+/=]{32,}/g)) if (/[A-Za-z]/.test(m[0]) && /[0-9]/.test(m[0])) return true;
  return false;
}

/**
 * Reason codes of the forbidden-content rules for one string. `key` is set for a value (exemptions), absent for a key name or list item.
 * `human: true` is for a value a person typed into a variable (resolve-config.mjs): company domains and addresses are expected there, so the
 * email and account-id rules (and the split-digit check built on them) are left out; secret shapes, long digit runs and the rest stay.
 */
export function contentCodes(s, key, { human = false } = {}) {
  const codes = [];
  for (const [code, re] of RULES) if (re.test(s)) codes.push(code);
  const exempt = key === 'GOOGLE_CLIENT_ID' && GOOGLE_CLIENT_ID_RE.test(s); // the exact public format only: account-id and high-entropy
  if (!exempt && highEntropy(s)) codes.push('high-entropy');
  if (!human && EMAIL_RE.test(s)) {
    const roleAddress = key === 'SES_FROM_ADDRESS' && FORMATS.SES_FROM_ADDRESS.test(s);
    if (!roleAddress) codes.push('email');
  }
  if (!exempt && !human && ACCOUNT_ID_RE.test(s)) codes.push('account-id');
  // Split-up digits (1234-5678-9012, 1234,5678,9012, 1234+5678=9012): run the number rules once more on the string without any
  // non-alphanumeric character (security recommendation 1 on #406: `, + =` were missing from the old `[-_.\s]`).
  const flat = s.replace(/[^A-Za-z0-9]/g, '');
  if (!exempt && !human && flat !== s) {
    if (ACCOUNT_ID_RE.test(flat) && !codes.includes('account-id')) codes.push('account-id');
    if (DIGITS_LONG_RE.test(flat) && !codes.includes('high-entropy')) codes.push('high-entropy');
    if (DIGITS_13_RE.test(flat) && !DIGITS_LONG_RE.test(flat) && !codes.includes('long-digits')) codes.push('long-digits');
  }
  if (!exempt && DIGITS_LONG_RE.test(s) && !codes.includes('high-entropy')) codes.push('high-entropy');
  else if (!exempt && DIGITS_13_RE.test(s) && !DIGITS_LONG_RE.test(s) && !codes.includes('long-digits')) codes.push('long-digits');
  return codes;
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const known = (k) => Object.hasOwn(CLASSES, k) || FORBIDDEN_KEYS.includes(k);

/** line/column of a JSON.parse failure, from the error message's `position N` only (never any other part of the message). */
function jsonPosition(message, text) {
  const m = /in JSON at position ([0-9]+)(?: \(line [0-9]+ column [0-9]+\))?$/.exec(String(message)) ?? /after JSON at position ([0-9]+)(?: \(line [0-9]+ column [0-9]+\))?$/.exec(String(message));
  if (!m) return '';
  const n = Number(m[1]);
  if (!Number.isSafeInteger(n) || n < 0 || n > text.length) return '';
  const before = text.slice(0, n);
  const line = before.split('\n').length;
  const col = n - (before.lastIndexOf('\n') + 1) + 1;
  return ` line=${line} col=${col}`;
}

export function checkConfigText(fileName, text) {
  const problems = [];
  const add = (loc, code) => problems.push({ loc, code });
  const envName = String(fileName).replace(/\.json$/, '');

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    add('file', `invalid-json${jsonPosition(e?.message, text)}`);
    return { problems, counts: null };
  }
  if (JSON.stringify(parsed, null, 2) + '\n' !== text) add('file', 'not-canonical');
  if (!isPlainObject(parsed)) { add('top-level', 'not-object'); return { problems, counts: null }; }

  const top = Object.keys(parsed);
  top.forEach((k, i) => {
    if (TOP_KEYS.includes(k)) return;
    add(`top-level[${i}]`, 'unexpected-key');
    for (const c of contentCodes(k)) add(`top-level[${i}]`, c);
  });
  for (const k of TOP_KEYS) if (!Object.hasOwn(parsed, k)) add(k, 'missing-field');
  if (Object.hasOwn(parsed, 'version') && parsed.version !== 1) add('version', 'bad-version');
  if (Object.hasOwn(parsed, 'env') && parsed.env !== envName) add('env', 'env-mismatch');

  const seen = new Map(); // (c) key -> number of places it appears in
  const note = (k) => seen.set(k, (seen.get(k) ?? 0) + 1);
  const placed = { values: new Set(), pending: new Set(), off: new Set() };

  /** Checks a name that stands in a key / list position; returns true when it is a (c) key. */
  function checkName(name, loc, section) {
    for (const c of contentCodes(name)) add(loc, c);
    if (FORBIDDEN_KEYS.includes(name)) { add(loc, 'forbidden-key'); return false; }
    const cls = Object.hasOwn(CLASSES, name) ? CLASSES[name] : null;
    if (cls === null) { add(loc, 'unknown-key'); return false; }
    if (cls !== 'c') { add(loc, `not-config-key:${cls}`); return false; }
    note(name);
    placed[section].add(name);
    if (section === 'off' && REQUIRED_KEYS.includes(name)) add(loc, 'required-off');
    if (section === 'values' && HUMAN_INPUT_KEYS.includes(name)) add(loc, 'human-input-key');
    return true;
  }

  const counts = { values: 0, pending: 0, off: 0 };
  const values = parsed.values;
  const valuesOk = Object.hasOwn(parsed, 'values');
  const checked = {}; // (c) key -> string value that passed the shape checks (for the cross-key rules)
  if (valuesOk && !isPlainObject(values)) add('values', 'not-object');
  else if (valuesOk) {
    Object.keys(values).forEach((k, i) => {
      counts.values += 1;
      const loc = known(k) ? `values.${k}` : `values[${i}]`;
      const isC = checkName(k, loc, 'values');
      const v = values[k];
      if (typeof v !== 'string') { add(loc, 'not-string'); return; }
      let shapeOk = true;
      if (v.trim() === '') { add(loc, 'empty-value'); shapeOk = false; }
      else if (v !== v.trim()) { add(loc, 'untrimmed-value'); shapeOk = false; }
      if (/[\u0000-\u001f\u007f]/.test(v)) { add(loc, 'control-char'); shapeOk = false; }
      if (v.length > MAX_VALUE_LENGTH) { add(loc, 'too-long'); shapeOk = false; }
      for (const c of contentCodes(v, isC ? k : undefined)) add(loc, c);
      if (isC && v.trim() !== '') {
        if (!FORMATS[k].test(v)) { add(loc, 'bad-format'); shapeOk = false; }
        if (shapeOk) checked[k] = v;
      }
    });
  }
  for (const section of ['pending', 'off']) {
    if (!Object.hasOwn(parsed, section)) continue;
    const list = parsed[section];
    if (!Array.isArray(list)) { add(section, 'not-array'); continue; }
    list.forEach((item, i) => {
      counts[section] += 1;
      const loc = `${section}[${i}]`;
      if (typeof item !== 'string') { add(loc, 'not-string'); return; }
      checkName(item, loc, section);
    });
  }

  // every (c) key in exactly one place
  if (Object.hasOwn(parsed, 'values') && Object.hasOwn(parsed, 'pending') && Object.hasOwn(parsed, 'off')) {
    for (const k of CONFIG_KEYS) {
      const n = seen.get(k) ?? 0;
      if (n === 0) add(k, 'missing-key');
      else if (n > 1) add(k, 'duplicate-key');
    }
  }

  // rules between keys
  const hasVal = (k) => placed.values.has(k);
  if (hasVal('SES_IDENTITY_ARN') !== hasVal('SES_FROM_ADDRESS')) add('values', 'ses-pair');
  else if (checked.SES_IDENTITY_ARN && checked.SES_FROM_ADDRESS) {
    const id = FORMATS.SES_IDENTITY_ARN.exec(checked.SES_IDENTITY_ARN)[2];
    const dom = FORMATS.SES_FROM_ADDRESS.exec(checked.SES_FROM_ADDRESS)[1];
    if (dom !== id && !dom.endsWith(`.${id}`)) add('values.SES_FROM_ADDRESS', 'ses-domain-mismatch');
  }
  if (checked.AWS_PARTITION) {
    for (const k of ARN_KEYS) {
      if (!checked[k]) continue;
      const part = FORMATS[k].exec(checked[k])[1];
      if (part !== checked.AWS_PARTITION) add(`values.${k}`, 'partition-mismatch');
    }
  }

  return { problems, counts: valuesOk && Array.isArray(parsed.pending) && Array.isArray(parsed.off) && isPlainObject(values) ? counts : null };
}
