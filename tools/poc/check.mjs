import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify, parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { upsert } from '../../.github/scripts/bus-policy.mjs';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const repo = 'hkjs96/alarmops';
export const read = file => readFileSync(resolve(root, file), 'utf8');
export const accounts = () => JSON.parse(read('infra/scripts/rehearsal/accounts.local.json'));
export const gh = async path => JSON.parse((await promisify(execFile)('gh',
  ['api', 'repos/' + repo + path], { timeout: 20000 })).stdout);
export async function aws(profile, ...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('AWS_')) delete env[key];
  const result = await promisify(execFile)('aws', [...args, '--profile', profile,
    '--region', 'ap-northeast-2', '--output', 'json', '--no-cli-pager'], { env, timeout: 30000 });
  return JSON.parse(result.stdout);
}

export function dbProject(env) {
  const projects = ['DATABASE_URL', 'DIRECT_URL'].map((key, i) => {
    const url = new URL(env[key]);
    const user = decodeURIComponent(url.username);
    const ref = user.match(/^postgres\.([a-z0-9]{20})$/)?.[1];
    if (!ref || !/^postgres(ql)?:$/.test(url.protocol) || !url.password ||
        !/^aws-\d+-ap-northeast-2\.pooler\.supabase\.com$/.test(url.hostname) ||
        url.port !== ['6543', '5432'][i] || url.pathname !== '/postgres' ||
        [...url.searchParams.keys()].some(k => !['pgbouncer','connection_limit','sslmode','pool_timeout'].includes(k)))
      throw Error('DB target');
    return ref;
  });
  if (projects[0] !== projects[1]) throw Error('DB mismatch');
  return projects[0];
}

export function mainOnly(policies) {
  return policies.length === 1 && policies[0].type === 'branch' && policies[0].name === 'main';
}
export function busState(policy, account, arn) {
  const statements = policy.Statement ?? [];
  // Support the array-only policy helper on checkouts predating #444.
  const comparable = structuredClone(policy);
  const source = comparable.Statement?.find(s => s.Sid === 'acct-' + account)?.Condition?.StringLike;
  if (source?.['events:source'] === 'aws.*') source['events:source'] = ['aws.*'];
  const principal = 'arn:aws:iam::' + account + ':root';
  const allows = s => s.Effect === 'Allow' && s.Resource === arn &&
    s.Action === 'events:PutEvents' && [s.Principal?.AWS].flat().includes(principal);
  return {
    legacy: statements.some(s => s.Sid === 'AllowListedCustomerAccounts' && allows(s)),
    individual: !upsert(comparable, account, { partition: 'aws', busArn: arn }).changed
  };
}

async function main() {
  const cfg = accounts();
  const a = cfg.centralAccountId, c = cfg.profiles['rehearsal-c'];
  if (![a,c].every(id => /^\d{12}$/.test(id)) || a !== cfg.devAccountId ||
      a === c || cfg.denyAccounts.includes(c) ||
      cfg.centralEventBusArn !== 'arn:aws:events:ap-northeast-2:' + a + ':event-bus/alarmops-central')
    throw Error('account map');
  let failed = 0;
  const report = (label, ok) => {
    console.log(ok ? 'OK  ' : 'FAIL', label);
    if (!ok) failed++;
  };
  async function check(label, fn) {
    try { report(label, await fn()); } catch { report(label + ' (조회 또는 검증 실패)', false); }
  }
  await check('로컬 DB 서울 풀러 및 프로젝트 일치', () => dbProject(parseEnv(read('.env'))) === cfg.devProjectRef);
  async function environment(name, vars, secrets) {
    const path = '/environments/' + name;
    const [rules, v, s] = await Promise.all(['deployment-branch-policies','variables','secrets']
      .map(key => gh(path + '/' + key + '?per_page=100')));
    report(name + ' main 제한', mainOnly(rules.branch_policies));
    for (const key of vars) report(name + ' ' + key, v.variables.some(x => x.name === key && x.value));
    for (const key of secrets) report(name + ' ' + key, s.secrets.some(x => x.name === key));
    if (name === 'central') report('central 중복 변수 없음',
      !v.variables.some(x => s.secrets.some(y => y.name === x.name)));
    return true;
  }
  async function account(profile, id) {
    if ((await aws(profile, 'sts','get-caller-identity')).Account !== id) return false;
    if (profile === 'dev') {
      const bus = await aws(profile, 'events','describe-event-bus','--name','alarmops-central');
      const state = busState(JSON.parse(bus.Policy || '{}'), c, cfg.centralEventBusArn);
      report('C 계정별 버스 정책', state.individual);
      report('C 구형 공통 정책 전환 완료', !state.legacy);
    } else {
      const role = (await aws(profile,'iam','get-role','--role-name','AlarmOps-Reader')).Role;
      report('C Reader 중앙 허용 목록 역할 신뢰', role.AssumeRolePolicyDocument.Statement.some(s =>
        s.Effect === 'Allow' && [s.Action].flat().includes('sts:AssumeRole') &&
        [s.Principal?.AWS].flat().includes('arn:aws:iam::' + a + ':role/AlarmOpsBusAllowlist')));
      for (const rule of ['AlarmOps-AlarmStateChange','AlarmOps-TagChange']) {
        const info = await aws(profile,'events','describe-rule','--name',rule);
        const targets = await aws(profile,'events','list-targets-by-rule','--rule',rule);
        report(rule + ' 활성 및 A 전달', info.State === 'ENABLED' &&
          targets.Targets.some(t => t.Arn === cfg.centralEventBusArn));
      }
    }
    return true;
  }
  await Promise.all([
    check('A dev', () => account('dev', a)),
    check('C rehearsal-c', () => account('rehearsal-c', c)),
    ...[
      ['production', [], ['VERCEL_TOKEN','VERCEL_ORG_ID','VERCEL_PROJECT_ID']],
      ['central', ['CENTRAL_DEPLOY_ROLE_ARN','VERCEL_PROJECT_NAME','SAM_ARTIFACT_BUCKET','ALARM_TOPIC_ARN'],
        ['SES_IDENTITY_ARN','SES_FROM_ADDRESS','SSO_ALLOWED_DOMAINS','VERCEL_TEAM_SLUG','VERCEL_OIDC_PROVIDER_ARN']],
      ['preflight', ['PREFLIGHT_ROLE_ARN'], ['SES_IDENTITY_ARN']],
      ['rehearsal', ['REHEARSAL_ROLE_ARN'], []],
      ['dev', ['CONSOLE_ORIGIN','REHEARSAL_CUSTOMER_ID'], ['DEV_DATABASE_URL','DEV_DIRECT_URL']]
    ].map(args => check('GitHub 조회 ' + args[0], () => environment(...args)))
  ]);
  console.log('미통과 항목', failed);
  if (failed) process.exitCode = 1;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch(() => { console.error('로컬 계정 표 또는 실행 환경을 확인하세요.'); process.exitCode = 1; });
