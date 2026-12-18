// preflight job `vars` (environment central): are the three `central` environment SECRETS (SSO_ALLOWED_DOMAINS, SES_IDENTITY_ARN,
// SES_FROM_ADDRESS, #422) and the variable ALARM_TOPIC_ARN set and well-formed? VARSET_<KEY>=true says a variable of the secret's name still
// exists (an NG row: delete it, GO-LIVE 4-5). Prints no value. Outputs for the aws job: topic_name (the SNS topic name only) and ses_identity_sha256 (hash of the SES identity name).
// Tests: node --test .github/scripts/preflight-vars.test.mjs
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { isEntryStrict } from './entry-guard.mjs';

const REGION = 'ap-northeast-2';
// central.yaml SesIdentityArn pattern (any region), then the region is checked separately against GO-LIVE (Seoul).
const SES_RE = /^arn:aws[a-z-]*:ses:([a-z0-9-]+):[0-9]{12}:identity\/([A-Za-z0-9.@_-]+)$/;
const TOPIC_RE = /^arn:aws[a-z-]*:sns:([a-z0-9-]+):\d{12}:([A-Za-z0-9_-]{1,256})$/;
const FROM_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/;
const DOMAINS_RE = /^[A-Za-z0-9.-]+(,[A-Za-z0-9.-]+)*$/;

const blank = (v) => typeof v !== 'string' || v.trim() === '';

export function checkVars(env) {
  const items = [];
  const outputs = { topic_name: '', ses_identity_sha256: '' };
  const add = (id, okFlag, detail) => items.push({ id, ok: okFlag, detail });

  const sso = env.SSO_ALLOWED_DOMAINS;
  if (blank(sso)) add('SSO_ALLOWED_DOMAINS', false, '비밀이 비어 있음 → GO-LIVE 4-2');
  else if (!DOMAINS_RE.test(sso.trim())) add('SSO_ALLOWED_DOMAINS', false, '비밀 형식 오류(쉼표로 구분한 도메인) → GO-LIVE 4-2');
  else add('SSO_ALLOWED_DOMAINS', true, '설정됨');

  const arn = env.SES_IDENTITY_ARN;
  const m = blank(arn) ? null : SES_RE.exec(arn.trim());
  if (blank(arn)) add('SES_IDENTITY_ARN', false, '비밀이 비어 있음 → GO-LIVE 4-2, 5-2의 8');
  else if (!m) add('SES_IDENTITY_ARN', false, '비밀 형식 오류(arn:aws:ses:…:identity/…) → GO-LIVE 4-2, 5-2의 8');
  else if (m[1] !== REGION) add('SES_IDENTITY_ARN', false, '비밀의 리전이 서울(ap-northeast-2)이 아님 → GO-LIVE 1-2');
  else {
    add('SES_IDENTITY_ARN', true, '설정됨');
    outputs.ses_identity_sha256 = createHash('sha256').update(m[2]).digest('hex');
  }

  const from = env.SES_FROM_ADDRESS;
  if (blank(from)) add('SES_FROM_ADDRESS', false, '비밀이 비어 있음 → GO-LIVE 4-2, 5-2의 8');
  else if (!FROM_RE.test(from.trim())) add('SES_FROM_ADDRESS', false, '비밀 형식 오류(메일 주소) → GO-LIVE 4-2');
  else add('SES_FROM_ADDRESS', true, '설정됨');

  const topic = env.ALARM_TOPIC_ARN;
  const t = blank(topic) ? null : TOPIC_RE.exec(topic.trim());
  if (blank(topic)) add('ALARM_TOPIC_ARN', false, '비어 있음 → GO-LIVE 4-2, 5-2의 1');
  else if (!t) add('ALARM_TOPIC_ARN', false, '형식 오류(arn:aws:sns:리전:계정:이름) → GO-LIVE 4-2, 5-2의 1');
  else if (t[1] !== REGION) add('ALARM_TOPIC_ARN', false, '리전이 서울(ap-northeast-2)이 아님 → GO-LIVE 5-2의 1');
  else {
    add('ALARM_TOPIC_ARN', true, '설정됨');
    outputs.topic_name = t[2];
  }

  // #422: the old variable of the same name must be gone (a variable is not masked in logs). Only the name is printed.
  for (const key of ['SSO_ALLOWED_DOMAINS', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS']) {
    if (env[`VARSET_${key}`] === 'true') add(`${key} (옛 변수)`, false, `변수 남음: GitHub 변수 ${key}가 남아 있음 → 지운다(GO-LIVE 4-5)`);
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
    appendFileSync(process.env.GITHUB_OUTPUT, `topic_name=${r.outputs.topic_name}\nses_identity_sha256=${r.outputs.ses_identity_sha256}\n`);
  }
  process.exitCode = r.exitCode;
}
if (isEntryStrict(import.meta.url, process.argv[1])) main();
