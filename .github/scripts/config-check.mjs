// Checker of config/production.json (D-69, issue #333). Standard library only (the infra CI job has no `npm ci`).
//
//   node .github/scripts/config-check.mjs check [file] [--schema <schema.json>]
//   node .github/scripts/config-check.mjs get SSO_ALLOWED_DOMAINS [file] [--schema <schema.json>]
//   node .github/scripts/config-check.mjs summary <base-file|-> <head-file>
//
// check    schema (config/schema.json: closed objects, one pattern or enum per key) + a second, independent layer:
//          no character that could break a command line (newline, quote, backtick, $, backslash, space), no key or value that looks
//          like a secret, no personal mail domain. Everything is judged after Unicode NFKC normalisation. Exit 1 on any problem.
//          Output: file, key, reason, expected form and an example. NEVER the value.
// get      validates, then prints the value of SSO_ALLOWED_DOMAINS only (deploy-central passes it to the stack parameter). Any other key: exit 2.
// summary  markdown warnings for the CI job summary: SSO domains added compared with main, a changed console.centralOutputs.
//
// The schema is JSON Schema; validateSchema implements only the keywords the schema uses and throws on any other keyword (it must
// never silently skip a rule).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Names deploy-console takes from the file and gives the console: also the names that must not be left in the Vercel project (overlap check). */
export const CONSOLE_MANAGED = ['SSO_ALLOWED_DOMAINS', 'CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'GOOGLE_CLIENT_ID', 'DATABASE_POOLER', 'BUS_ALLOWLIST_GUARD', 'AWS_PARTITION'];
export const PLACEHOLDER = 'CHANGE_ME';

const KNOWN_KEYWORDS = new Set(['$schema', 'title', 'description', 'examples', 'type', 'properties', 'required', 'additionalProperties', 'pattern', 'enum', 'minLength', 'maxLength']);

/** @returns {{key: string, reason: string, kind?: string}[]} key is a dotted path ('' = the root). Throws on a schema keyword it does not implement. */
export function validateSchema(schema, data, path = '') {
  for (const k of Object.keys(schema)) if (!KNOWN_KEYWORDS.has(k)) throw new Error(`schema keyword not supported by the checker: ${k}`);
  const problems = [];
  const here = (reason, kind) => problems.push({ key: path, reason, ...(kind ? { kind } : {}) });
  if (schema.type === 'object') {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      here('객체여야 한다');
      return problems;
    }
    const props = schema.properties ?? {};
    for (const r of schema.required ?? []) if (!Object.hasOwn(data, r)) problems.push({ key: join2(path, r), reason: '필수 키가 없다', kind: 'missing' });
    for (const k of Object.keys(data)) {
      if (Object.hasOwn(props, k)) problems.push(...validateSchema(props[k], data[k], join2(path, k)));
      else if (schema.additionalProperties === false) problems.push({ key: join2(path, k), reason: '모르는 키다', kind: 'unknown' });
    }
    return problems;
  }
  if (schema.type === 'string') {
    if (typeof data !== 'string') {
      here('문자열이어야 한다');
      return problems;
    }
    if (schema.minLength !== undefined && data.length < schema.minLength) here('너무 짧다', 'format');
    if (schema.maxLength !== undefined && data.length > schema.maxLength) here('너무 길다', 'format');
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(data)) here('형식이 맞지 않는다', 'format');
    if (schema.enum && !schema.enum.includes(data)) here('허용된 값이 아니다', 'format');
    return problems;
  }
  if (schema.type !== undefined) throw new Error(`schema type not supported by the checker: ${schema.type}`);
  return problems;
}
const join2 = (a, b) => (a ? `${a}.${b}` : b);

// ---- second layer: characters, secrets, personal mail -------------------------------------------------------------

const BAD_CHARS = /[\s"'`$\\\u0000-\u001f\u007f]/u;
const SECRET_KEY_RE = /SECRET|TOKEN|PASSWORD|PASSWD|KEY|CREDENTIAL|AUTH|PRIVATE/;
const SECRET_VALUE_RES = [
  [/A[KS]IA[A-Z0-9]{8,}/, 'AWS 액세스 키 모양'],
  [/-----BEGIN/, '인증서·개인 키 모양'],
  [/eyJ[A-Za-z0-9_-]{5,}/, 'JWT 모양'],
  [/gh[pousr]_[A-Za-z0-9]{6,}|github_pat_[A-Za-z0-9_]{6,}/, 'GitHub 토큰 모양'],
  [/xox[abp]-/, 'Slack 토큰 모양'],
  [/xapp-/, 'Slack 앱 토큰 모양'],
  [/(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}/, 'API 키(sk-) 모양'],
  [/:\/\/[^/\s:@]+:[^/\s@]*@/, '사용자:비밀번호@ 가 든 주소 모양'],
];
const PERSONAL_MAIL = ['gmail.com', 'googlemail.com', 'naver.com', 'daum.net', 'hanmail.net', 'kakao.com', 'nate.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'yahoo.co.kr', 'icloud.com', 'me.com', 'mac.com', 'proton.me', 'protonmail.com', 'aol.com', 'qq.com', '163.com'];
const PERSONAL_MAIL_RE = new RegExp(`(?<![a-z0-9-])(?:${PERSONAL_MAIL.map((d) => d.replace(/\./g, '\\.')).join('|')})(?![a-z0-9-])`);
const nfkc = (s) => s.normalize('NFKC');

/** Keys and string values of any depth. @returns {{key: string, reason: string}[]}; never carries a value. */
export function scanSecrets(obj, path = '') {
  const problems = [];
  if (obj === null || typeof obj !== 'object') return problems;
  for (const [k, v] of Object.entries(obj)) {
    const key = join2(path, k);
    if (SECRET_KEY_RE.test(nfkc(k).toUpperCase())) problems.push({ key, reason: '비밀처럼 보이는 키 이름이다(SECRET·TOKEN·PASSWORD·PASSWD·KEY·CREDENTIAL·AUTH·PRIVATE). 비밀은 이 파일에 쓰지 않는다' });
    if (typeof v === 'string') {
      const n = nfkc(v);
      for (const [re, what] of SECRET_VALUE_RES) {
        if (re.test(n)) {
          problems.push({ key, reason: `값이 비밀처럼 보인다(${what}). 비밀은 이 파일에 쓰지 않는다` });
          break;
        }
      }
      if (PERSONAL_MAIL_RE.test(n.toLowerCase())) problems.push({ key, reason: '개인 메일 도메인이 들어 있다. 회사 도메인만 쓴다' });
    } else if (v !== null && typeof v === 'object') problems.push(...scanSecrets(v, key));
  }
  return problems;
}

// ---- names that belong elsewhere ------------------------------------------------------------------------------------

const D_KEYS = ['VERCEL_PROJECT_NAME', 'VERCEL_TEAM_SLUG', 'REMEDIATION_EXECUTION', 'CENTRAL_BUS_NAME', 'ALARM_TOPIC_ARN', 'CENTRAL_DEPLOY_ROLE_ARN', 'DLQ_OPS_ROLE_ARN', 'VERCEL_OIDC_PROVIDER_ARN', 'SAM_ARTIFACT_BUCKET', 'CONSOLE_READ_ROLE_ARN'];
const B_KEYS = ['ALARM_COMMANDS_QUEUE_URL', 'ALARM_COMMANDS_EXPECTED_ACCOUNT', 'AWS_ROLE_ARN', 'SLACK_BOT_TOKEN_SECRET_ARN', 'CENTRAL_ROLE_ARN', 'CENTRAL_EVENT_BUS_ARN', 'REMEDIATOR_CALLER_ROLE_ARN'];
const A_KEYS = ['DATABASE_URL', 'SESSION_SECRET', 'TICK_SECRET', 'VERIFY_HASH_SECRET', 'GOOGLE_CLIENT_SECRET', 'VERCEL_TOKEN', 'VERCEL_ORG_ID', 'VERCEL_PROJECT_ID'];

function misplacedHint(name) {
  if (name === 'MOCK_API' || name === 'E2E_ALLOW_MOCK') return '목(mock) 모드 플래그다. 운영 배포에는 어디에도 두지 않는다';
  if (name === 'SSO_ALLOWED_EMAILS') return '개별 주소 목록은 Vercel의 Sensitive 변수로 둔다(이 파일에는 쓰지 않는다)';
  if (name.startsWith('SES_')) return 'SES 값은 GitHub central 환경 변수(중앙 스택 파라미터)에서 바꾼다. 이 파일에 쓰지 않는다';
  if (D_KEYS.includes(name)) return '신뢰·권한·리소스 이름 값(D-69 (d))이다. GitHub 환경 변수(central 또는 production)에서 바꾼다. 이 파일에 쓰지 않는다';
  if (B_KEYS.includes(name)) return '중앙 스택 출력(D-69 (b))이다. 사람이 값을 넣지 않는다. 이 파일에 쓰지 않는다';
  if (A_KEYS.includes(name)) return '비밀(D-69 (a))이다. Vercel Sensitive 변수나 GitHub 비밀로만 둔다. 이 파일에 쓰지 않는다';
  return null;
}

function levenshtein(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

function schemaAt(schema, key) {
  let node = schema;
  for (const part of key.split('.').filter(Boolean)) {
    node = node?.properties?.[part];
    if (!node) return null;
  }
  return node;
}
const firstSentence = (s) => (s ?? '').split(/(?<=\.)\s/)[0].slice(0, 260);

/**
 * All problems of a parsed config: schema, then characters, then secrets. Each: {key, reason, expected?, example?}. No value is ever put in a problem.
 * @param {unknown} config @param {object} schema
 */
export function checkConfig(config, schema) {
  const out = [];
  const seen = new Set();
  const add = (p) => {
    const id = `${p.key}\u0000${p.reason}`;
    if (!seen.has(id)) {
      seen.add(id);
      out.push(p);
    }
  };
  for (const p of validateSchema(schema, config)) {
    const def = schemaAt(schema, p.key);
    const name = p.key.split('.').pop();
    const parentDef = schemaAt(schema, p.key.split('.').slice(0, -1).join('.'));
    const e = { ...p };
    if (p.kind === 'unknown') {
      const hint = misplacedHint(name);
      const siblings = Object.keys(parentDef?.properties ?? {});
      const near = siblings.find((s) => levenshtein(s.toLowerCase(), name.toLowerCase()) <= Math.max(2, Math.floor(s.length * 0.2)));
      e.reason = hint ? `이 파일에 둘 수 없는 이름이다: ${hint}` : near ? `모르는 키다. 오타가 아닌지 본다: ${near}` : `모르는 키다. 쓸 수 있는 키: ${siblings.join(', ')}`;
      e.expected = `쓸 수 있는 키: ${siblings.join(', ')}`;
      e.example = siblings[0] ? `"${siblings[0]}"` : undefined;
    } else if (def) {
      e.expected = firstSentence(def.description);
      if (def.examples?.length) e.example = JSON.stringify(def.examples[0]);
    }
    if (p.kind === 'format') {
      const v = getAt(config, p.key);
      if (v === PLACEHOLDER) e.reason = `자리표시자(${PLACEHOLDER})다. 사람이 PR에서 실제 값으로 바꾼다`;
    }
    add(e);
  }
  const walk = (node, path) => {
    if (node === null || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      const key = join2(path, k);
      if (typeof v === 'string') {
        if (BAD_CHARS.test(nfkc(v)) || BAD_CHARS.test(v)) {
          const def = schemaAt(schema, key);
          add({ key, reason: '값에 개행·따옴표·백틱·$·백슬래시·공백·제어 문자가 있다(명령줄 주입 방지)', expected: firstSentence(def?.description), example: def?.examples?.length ? JSON.stringify(def.examples[0]) : undefined });
        }
      } else walk(v, key);
    }
  };
  walk(config, '');
  for (const p of scanSecrets(config)) add({ ...p, expected: '비밀·개인 메일이 없는 설정 값', example: undefined });
  return out;
}

function getAt(obj, key) {
  let n = obj;
  for (const part of key.split('.').filter(Boolean)) n = n?.[part];
  return n;
}

/** Keys come from the file: control and non-ASCII characters (a newline would start a second workflow command) are replaced before printing. */
export const printable = (s) => String(s ?? '').replace(/[^\x20-\x7e]/g, '?').replace(/::/g, ':_');

/** One annotation line per problem. The file path, the key, the reason, the expected form and an example; never a value. */
export function formatProblem(file, p) {
  const tail = [p.expected ? `기대 형식: ${p.expected}` : null, p.example ? `예: ${p.example}` : null].filter(Boolean).join(' / ');
  return `::error file=${printable(file)}::${printable(p.key) || '(루트)'}: ${p.reason}${tail ? ` (${tail})` : ''}`;
}

/** Environment the console gets: SSO_ALLOWED_DOMAINS plus the console keys that are present. centralOutputs is not a console variable. */
export function consoleEnv(config) {
  const out = {};
  if (typeof config.SSO_ALLOWED_DOMAINS === 'string') out.SSO_ALLOWED_DOMAINS = config.SSO_ALLOWED_DOMAINS;
  for (const k of CONSOLE_MANAGED) if (k !== 'SSO_ALLOWED_DOMAINS' && typeof config.console?.[k] === 'string') out[k] = config.console[k];
  return out;
}

const domainsOf = (c) => (typeof c?.SSO_ALLOWED_DOMAINS === 'string' ? c.SSO_ALLOWED_DOMAINS.split(',').filter(Boolean) : []);
const SAFE_DOMAIN = /^[a-z0-9.-]{1,253}$/;

/** Warnings for the CI summary. base = the file on main (null when there is none). Narrowing is not a warning. */
export function diffWarnings(base, head) {
  const w = [];
  const had = new Set(domainsOf(base));
  const added = domainsOf(head).filter((d) => !had.has(d));
  if (added.length) w.push(`SSO_ALLOWED_DOMAINS에 도메인 ${added.length}개가 늘었다: ${added.map((d) => (SAFE_DOMAIN.test(d) ? d : '(형식 오류 항목)')).join(', ')}. 이 도메인의 주소로 콘솔에 로그인할 수 있게 되고 요약 이메일 사본을 받는다. 소유자가 승인한다`);
  const b = base?.console?.centralOutputs;
  const h = head?.console?.centralOutputs;
  if (base && h !== undefined && b !== h) w.push(`console.centralOutputs가 ${b ?? '(없음)'} → ${h}로 바뀐다. skip은 중앙 스택 출력을 읽지 않고 배포하고, required는 읽지 못하면 배포를 멈춘다`);
  return w;
}

// ---- file access ---------------------------------------------------------------------------------------------------

/** Reads and checks a config file. @returns {{config: object|null, lines: string[]}} lines = annotation lines, empty when everything is fine. */
export function loadChecked(file, schemaFile) {
  const lines = [];
  let config = null;
  let schema = null;
  try {
    schema = JSON.parse(readFileSync(schemaFile, 'utf8'));
  } catch {
    return { config: null, lines: [`::error file=${schemaFile}::스키마 파일을 읽을 수 없거나 JSON이 아니다`] };
  }
  try {
    config = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    const why = e?.code === 'ENOENT' ? '파일이 없다' : 'JSON으로 읽을 수 없다. 쉼표(마지막 항목 뒤 쉼표 금지)·따옴표·중괄호·BOM(파일 맨 앞의 보이지 않는 문자)을 확인한다. 로컬에서 `node .github/scripts/config-check.mjs check config/production.json`으로 다시 본다(값은 출력하지 않는다)';
    return { config: null, lines: [`::error file=${printable(file)}::${why}`] };
  }
  try {
    for (const p of checkConfig(config, schema)) lines.push(formatProblem(file, p));
  } catch (e) {
    lines.push(`::error file=${schemaFile}::${e.message}`);
  }
  return { config: lines.length ? null : config, lines };
}

export const DEFAULT_CONFIG = 'config/production.json';
export const schemaFor = (file) => join(dirname(file), 'schema.json');

function parseArgs(argv) {
  const pos = [];
  let schema = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--schema') schema = argv[++i];
    else pos.push(argv[i]);
  }
  return { pos, schema };
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const { pos, schema } = parseArgs(rest);
  if (cmd === 'check' || cmd === 'get') {
    if (cmd === 'get' && pos[0] !== 'SSO_ALLOWED_DOMAINS') {
      console.error('usage: config-check.mjs get SSO_ALLOWED_DOMAINS [file] (no other key can be read)');
      return 2;
    }
    const file = (cmd === 'get' ? pos[1] : pos[0]) ?? DEFAULT_CONFIG;
    const { config, lines } = loadChecked(file, schema ?? schemaFor(file));
    if (lines.length) {
      for (const l of lines) console.log(l);
      return 1;
    }
    if (cmd === 'get') console.log(config.SSO_ALLOWED_DOMAINS);
    else console.log(`${file}: 스키마·비밀 차단 검사 통과(이름 ${Object.keys(consoleEnv(config)).length}개)`);
    return 0;
  }
  if (cmd === 'summary') {
    const [baseFile, headFile] = pos;
    if (!baseFile || !headFile) {
      console.error('usage: config-check.mjs summary <base-file|-> <head-file>');
      return 2;
    }
    const read = (f) => {
      try {
        return JSON.parse(readFileSync(f, 'utf8'));
      } catch {
        return undefined;
      }
    };
    const base = baseFile === '-' ? null : read(baseFile);
    const head = read(headFile);
    if (head === undefined || base === undefined) {
      console.log('- 설정 파일을 읽지 못해 main과의 비교를 건너뛴다(검사 단계가 실패로 알린다)');
      return 0;
    }
    for (const w of diffWarnings(base, head)) console.log(`- :warning: ${w}`);
    return 0;
  }
  console.error('usage: config-check.mjs check|get|summary ...');
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
