// preflight job `vars` (environment central): are the four GitHub variables of the central setup set and well-formed?
// Prints no value. Outputs for the aws job: topic_name (the SNS topic name only) and ses_identity_set ('true' or 'false' only; no hash or other value derived from the identity, a public unsalted hash of a company domain can be guessed).
// #424: SSO_ALLOWED_DOMAINS, SES_IDENTITY_ARN, SES_FROM_ADDRESS are environment secrets (env names unchanged, mapped from secrets.*).
// LEGACY_VAR_<KEY>=1 only says a same-name variable still exists (set by an `if:` step; its value never reaches this script).
// Tests: node --test .github/scripts/preflight-vars.test.mjs
import { appendFileSync } from 'node:fs';
import { isEntryStrict } from './entry-guard.mjs';

const REGION = 'ap-northeast-2';
// central.yaml SesIdentityArn pattern (any region), then the region is checked separately against GO-LIVE (Seoul).
const SES_RE = /^arn:aws[a-z-]*:ses:([a-z0-9-]+):[0-9]{12}:identity\/([A-Za-z0-9.@_-]+)$/;
const TOPIC_RE = /^arn:aws[a-z-]*:sns:([a-z0-9-]+):\d{12}:([A-Za-z0-9_-]{1,256})$/;
const FROM_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/;
const DOMAINS_RE = /^[A-Za-z0-9.-]+(,[A-Za-z0-9.-]+)*$/;

const MOVE = 'variable-must-move-to-secret: Variables에서 Secrets로 옮기고 Variables는 지움 → GO-LIVE 4-2';
const STILL = ' (variable-still-set: 같은 이름 Variables가 남아 있음, 지움)';
const blank = (v) => typeof v !== 'string' || v.trim() === '';

export function checkVars(env) {
  const items = [];
  const outputs = { topic_name: '', ses_identity_set: 'false' };
  const add = (id, okFlag, detail) => items.push({ id, ok: okFlag, detail });
  const legacy = (id) => env[`LEGACY_VAR_${id}`] === '1';
  const emptyDetail = (id, dflt) => (legacy(id) ? MOVE : dflt);
  const setDetail = (id) => `설정됨${legacy(id) ? STILL : ''}`;

  const sso = env.SSO_ALLOWED_DOMAINS;
  if (blank(sso)) add('SSO_ALLOWED_DOMAINS', false, emptyDetail('SSO_ALLOWED_DOMAINS', '비어 있음 → GO-LIVE 4-2'));
  else if (!DOMAINS_RE.test(sso.trim())) add('SSO_ALLOWED_DOMAINS', false, '형식 오류(쉼표로 구분한 도메인) → GO-LIVE 4-2');
  else add('SSO_ALLOWED_DOMAINS', true, setDetail('SSO_ALLOWED_DOMAINS'));

  const arn = env.SES_IDENTITY_ARN;
  const m = blank(arn) ? null : SES_RE.exec(arn.trim());
  if (blank(arn)) add('SES_IDENTITY_ARN', false, emptyDetail('SES_IDENTITY_ARN', '비어 있음 → GO-LIVE 4-2, 5-2의 8'));
  else if (!m) add('SES_IDENTITY_ARN', false, '형식 오류(arn:aws:ses:…:identity/…) → GO-LIVE 4-2, 5-2의 8');
  else if (m[1] !== REGION) add('SES_IDENTITY_ARN', false, '리전이 서울(ap-northeast-2)이 아님 → GO-LIVE 1-2');
  else {
    add('SES_IDENTITY_ARN', true, setDetail('SES_IDENTITY_ARN'));
    outputs.ses_identity_set = 'true';
  }

  const from = env.SES_FROM_ADDRESS;
  if (blank(from)) add('SES_FROM_ADDRESS', false, emptyDetail('SES_FROM_ADDRESS', '비어 있음 → GO-LIVE 4-2, 5-2의 8'));
  else if (!FROM_RE.test(from.trim())) add('SES_FROM_ADDRESS', false, '형식 오류(메일 주소) → GO-LIVE 4-2');
  else add('SES_FROM_ADDRESS', true, setDetail('SES_FROM_ADDRESS'));

  const topic = env.ALARM_TOPIC_ARN;
  const t = blank(topic) ? null : TOPIC_RE.exec(topic.trim());
  if (blank(topic)) add('ALARM_TOPIC_ARN', false, '비어 있음 → GO-LIVE 4-2, 5-2의 1');
  else if (!t) add('ALARM_TOPIC_ARN', false, '형식 오류(arn:aws:sns:리전:계정:이름) → GO-LIVE 4-2, 5-2의 1');
  else if (t[1] !== REGION) add('ALARM_TOPIC_ARN', false, '리전이 서울(ap-northeast-2)이 아님 → GO-LIVE 5-2의 1');
  else {
    add('ALARM_TOPIC_ARN', true, '설정됨');
    outputs.topic_name = t[2];
  }

  const lines = ['## preflight: 변수(central)', '', '| 항목 | 결과 | 조치·상세 |', '| --- | --- | --- |'];
  for (const i of items) lines.push(`| ${i.id} | ${i.ok ? 'OK' : 'NG'} | ${i.detail} |`);
  return { exitCode: items.every((i) => i.ok) ? 0 : 1, items, outputs, summary: lines.join('\n') + '\n' };
}

function main() {
  const r = checkVars(process.env);
  process.stdout.write(r.summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, r.summary);
  // Written even on NG so that the aws job can still run; an empty value there makes its item NG.
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `topic_name=${r.outputs.topic_name}\nses_identity_set=${r.outputs.ses_identity_set}\n`);
  }
  process.exitCode = r.exitCode;
}
if (isEntryStrict(import.meta.url, process.argv[1])) main();
