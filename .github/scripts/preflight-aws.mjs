// preflight job `aws` (role AlarmOpsPreflight-Read, read only): watcher alarm, DB secret, SNS subscription, SES identity.
// Prints no account number, ARN, endpoint or mail address (SES_IDENTITY_ARN comes from this job's `preflight` environment secret, masked). An AWS error is judged by its text but never printed.
// Tests: node --test .github/scripts/preflight-aws.test.mjs
import { execFile } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { isEntryStrict } from './entry-guard.mjs';

const REGION = 'ap-northeast-2';
const ALARM_NAME = 'alarmops-monitor-watcher-errors';
const SECRET_NAME = 'alarmops/central/monitor-database-url';
const ALLOWED = new Set(['sts get-caller-identity', 'cloudwatch describe-alarms', 'secretsmanager describe-secret', 'sns list-subscriptions-by-topic', 'sesv2 list-email-identities']);
const TOPIC_NAME_RE = /^[A-Za-z0-9_-]{1,256}$/;
// central.yaml SesIdentityArn pattern; the region is checked separately (Seoul). #426: read here from this job's own secret, no hash crosses jobs.
const SES_RE = /^arn:aws[a-z-]*:ses:([a-z0-9-]+):([0-9]{12}):identity\/([A-Za-z0-9.@_-]+)$/;
const IDS = ['sts', 'alarms', 'secret', 'sns', 'ses'];
const TOPIC_HINT = 'AlarmTopicName을 ALARM_TOPIC_ARN의 이름으로(4-7)';

// Production runner: the AWS CLI without a shell. Only the five allowed sub commands.
export function cliRunner(service, command, args = []) {
  const key = `${service} ${command}`;
  if (!ALLOWED.has(key)) return Promise.reject(new Error(`not allowed: ${key}`));
  return new Promise((resolve, reject) => {
    execFile('aws', [service, command, ...args, '--region', REGION, '--output', 'json'], { timeout: 30000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message)));
      try { resolve(JSON.parse(stdout || '{}')); } catch { reject(new Error('unparsable AWS CLI output')); }
    });
  });
}

const denied = (e) => /AccessDenied|AuthorizationError|NotFound|UnauthorizedOperation/i.test(String(e && e.message));

export async function runAwsPreflight({ env, runner }) {
  const items = [];
  const add = (id, ok, detail) => items.push({ id, ok, detail });
  const call = async (service, command, args) => {
    if (!ALLOWED.has(`${service} ${command}`)) throw new Error('not allowed');
    return runner(service, command, args);
  };

  if (env.CREDS_OUTCOME !== 'success') {
    for (const id of IDS) add(id, false, 'AWS 자격 얻기 실패(역할 가정) → GO-LIVE 4-7 준비');
  } else {
    let account = null;
    try {
      const who = await call('sts', 'get-caller-identity', []);
      if (typeof who.Account === 'string' && /^\d{12}$/.test(who.Account)) { account = who.Account; add('sts', true, '역할 가정 성공'); }
      else add('sts', false, '계정 확인 실패 → GO-LIVE 4-7');
    } catch { add('sts', false, '역할 가정은 됐으나 sts 호출 실패 → GO-LIVE 4-7'); }

    try {
      const r = await call('cloudwatch', 'describe-alarms', ['--alarm-names', ALARM_NAME]);
      const list = r.MetricAlarms ?? [];
      const bad = list.find((x) => x.StateValue !== 'OK');
      if (list.length === 0) add('alarms', false, '감시자 경보 없음(중앙 스택 미배포 또는 ResourcePrefix가 alarmops가 아님) → GO-LIVE 4-3');
      else if (bad) add('alarms', false, `감시자 경보 상태 ${String(bad.StateValue)} → GO-LIVE 4-3`);
      else add('alarms', true, '감시자 경보 OK');
    } catch (e) { add('alarms', false, denied(e) ? '경보 조회 권한·이름 확인 → GO-LIVE 4-3' : '경보 조회 실패 → GO-LIVE 4-3'); }

    try {
      const r = await call('secretsmanager', 'describe-secret', ['--secret-id', SECRET_NAME]);
      if (r.DeletedDate) add('secret', false, '비밀이 삭제 예약 상태 → GO-LIVE 4-4');
      else if (!r.VersionIdsToStages || !Object.values(r.VersionIdsToStages).some((s) => Array.isArray(s) && s.includes('AWSCURRENT'))) add('secret', false, 'AWSCURRENT 버전 없음(값 미입력) → GO-LIVE 4-4');
      else add('secret', true, '비밀 있음(값은 읽지 않음)');
    } catch (e) { add('secret', false, /ResourceNotFound/i.test(String(e && e.message)) ? '비밀 없음 → GO-LIVE 4-4' : '비밀 조회 실패 → GO-LIVE 4-4'); }

    const topic = env.TOPIC_NAME;
    if (!account || typeof topic !== 'string' || !TOPIC_NAME_RE.test(topic)) {
      add('sns', false, `주제 이름 또는 계정을 알 수 없음 → ${TOPIC_HINT}`);
    } else {
      try {
        const r = await call('sns', 'list-subscriptions-by-topic', ['--topic-arn', `arn:aws:sns:${REGION}:${account}:${topic}`]);
        const subs = r.Subscriptions ?? [];
        if (!subs.some((x) => x.Protocol === 'email' && typeof x.SubscriptionArn === 'string' && x.SubscriptionArn !== 'PendingConfirmation' && x.SubscriptionArn !== 'Deleted')) add('sns', false, '확인된 이메일 구독 없음(없거나 Confirm 전) → GO-LIVE 5-2의 1');
        else add('sns', true, '확인된 이메일 구독 있음');
      } catch (e) { add('sns', false, denied(e) ? `주제 조회 거부/없음 → ${TOPIC_HINT}` : `SNS 조회 실패 → ${TOPIC_HINT}`); }
    }

    try {
      const arn = env.SES_IDENTITY_ARN;
      const r = await call('sesv2', 'list-email-identities', []);
      const m = typeof arn === 'string' ? SES_RE.exec(arn.trim()) : null;
      if (arn === undefined || String(arn).trim() === '') add('ses', false, '신원 비밀(preflight 환경의 SES_IDENTITY_ARN)이 비어 있음 → GO-LIVE 4-7');
      else if (!m) add('ses', false, '신원 비밀 형식 오류 → GO-LIVE 5-2의 8');
      else if (m[1] !== REGION) add('ses', false, '신원 비밀의 리전이 서울(ap-northeast-2)이 아님 → GO-LIVE 1-2');
      else if (account === null || m[2] !== account) add('ses', false, '신원 비밀의 계정이 이 역할의 계정과 다름(또는 계정을 알 수 없음) → GO-LIVE 4-7');
      else {
        const hit = (r.EmailIdentities ?? []).find((i) => typeof i.IdentityName === 'string' && i.IdentityName === m[3]);
        if (!hit) add('ses', false, 'SES 신원이 서울 리전에 없음 → GO-LIVE 1-2, 5-2의 8');
        else if (hit.VerificationStatus !== 'SUCCESS' || hit.SendingEnabled !== true) add('ses', false, `SES 신원 검증 ${String(hit.VerificationStatus)}, 발송 ${hit.SendingEnabled === true ? '켜짐' : '꺼짐'} → GO-LIVE 1-2, 5-2의 8`);
        else add('ses', true, 'SES 신원 검증됨, 발송 켜짐');
      }
    } catch { add('ses', false, 'SES 조회 실패 → GO-LIVE 1-2, 5-2의 8'); }
  }

  const lines = ['## preflight: AWS(읽기 전용)', '', '| 항목 | 결과 | 조치·상세 |', '| --- | --- | --- |'];
  for (const i of items) lines.push(`| ${i.id} | ${i.ok ? 'OK' : 'NG'} | ${i.detail} |`);
  if (items.some((i) => !i.ok)) lines.push('', '조치 절은 docs/GO-LIVE.md 4-7을 먼저 보세요.');
  const summary = lines.join('\n') + '\n';
  return { exitCode: items.every((i) => i.ok) ? 0 : 1, items, summary };
}

async function main() {
  const res = await runAwsPreflight({
    env: { CREDS_OUTCOME: process.env.CREDS_OUTCOME, TOPIC_NAME: process.env.TOPIC_NAME, SES_IDENTITY_ARN: process.env.SES_IDENTITY_ARN },
    runner: cliRunner,
  });
  process.stdout.write(res.summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, res.summary);
  process.exitCode = res.exitCode;
}
if (isEntryStrict(import.meta.url, process.argv[1])) {
  main().catch(() => { console.log('preflight-aws: unexpected error'); process.exit(1); });
}
