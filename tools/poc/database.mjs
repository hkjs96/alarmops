import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { writeFileSync, lstatSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { accounts, aws, dbProject, gh, read, repo, root, mainOnly } from './check.mjs';

const run = promisify(execFile);
let stage = '계정 확인';
async function setup() {
  const cfg = accounts();
  const c = cfg.profiles['rehearsal-c'];
  if (!/^\d{12}$/.test(c) || [cfg.centralAccountId, cfg.devAccountId, ...cfg.denyAccounts].includes(c) ||
      (await aws('rehearsal-c', 'sts', 'get-caller-identity')).Account !== c) throw Error();
  stage = '로컬 .env 보호 확인';
  const file = resolve(root, '.env');
  if (!lstatSync(file).isFile()) throw Error();
  await run('git', ['check-ignore', '-q', '.env'], { cwd: root });
  const original = read('.env');
  if (!process.stdin.isTTY) throw Error();
  stage = '서울 Session pooler URL 검증';
  process.stdout.write('서울 개발 DB Session pooler URL (5432, 입력 숨김) > ');
  const rl = createInterface({ input: process.stdin, terminal: true,
    output: new Writable({ write(chunk, encoding, done) { done(); } }) });
  let url;
  try { url = new URL((await rl.question('')).trim()); }
  finally { rl.close(); console.log(); }
  if (url.hash || url.search || /\[YOUR-PASSWORD\]/i.test(decodeURIComponent(url.password))) throw Error();
  const pool = new URL(url);
  pool.port = '6543';
  pool.search = 'pgbouncer=true&connection_limit=1';
  const urls = { DATABASE_URL: pool.href, DIRECT_URL: url.href };
  if (dbProject(urls) !== cfg.devProjectRef) throw Error();
  stage = '서울 DB 인증 및 스키마 확인';
  let rows;
  for (const target of [pool, url]) {
    const client = new pg.Client({ host: target.hostname, port: Number(target.port), database: 'postgres',
      user: decodeURIComponent(target.username), password: decodeURIComponent(target.password),
      ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 10000, query_timeout: 12000 });
    try {
      await client.connect();
      await client.query('BEGIN READ ONLY');
      await client.query('SELECT 1 FROM public."_prisma_migrations" LIMIT 1');
      if (target === url) {
        const result = await client.query(`SELECT a."customerId" FROM public."CloudAccount" a
          JOIN public."Customer" c ON c.id = a."customerId"
          WHERE a."awsAccountId" = $1 AND NOT a.disabled AND a."connectionPurgedAt" IS NULL
          AND c.status = 'ACTIVE' AND NOT c."isInternal"
          AND NOT EXISTS (SELECT 1 FROM public."Customer" o WHERE o.status = 'ACTIVE' AND o.id <> c.id)`, [c]);
        rows = result.rows;
      }
      await client.query('ROLLBACK');
    } finally { await client.end(); }
  }
  stage = '로컬 URL 적용';
  let next = original;
  for (const [key, value] of Object.entries(urls)) {
    const pattern = new RegExp('^' + key + '=[^\\r\\n]*', 'gm');
    if (next.match(pattern)?.length !== 1) throw Error();
    next = next.replace(pattern, () => key + '=' + value);
  }
  if (read('.env') !== original) throw Error();
  if (next !== original) {
    const pending = file + '.poc-' + process.pid;
    writeFileSync(pending, next, { flag: 'wx', mode: 0o600, flush: true });
    renameSync(pending, file);
  }
  console.log('DB 두 경로 인증 완료. 로컬 .env 적용 완료.');
  stage = 'C 단일 활성 시험 고객 확인';
  if (rows.length !== 1 || !rows[0].customerId) throw Error();
  stage = 'GitHub dev 시험 고객 등록';
  const path = '/environments/dev';
  if (!mainOnly((await gh(path + '/deployment-branch-policies')).branch_policies)) throw Error();
  const name = 'REHEARSAL_CUSTOMER_ID';
  const existing = (await gh(path + '/variables?per_page=100')).variables.find(v => v.name === name);
  if (!existing) {
    await run('gh', ['api', 'repos/' + repo + path + '/variables', '-X', 'POST',
      '-f', 'name=' + name, '-f', 'value=' + rows[0].customerId]);
  }
  if ((await gh(path + '/variables/' + name)).value !== rows[0].customerId) throw Error();
  console.log('GitHub dev 시험 고객 일치. 호출 시험은 실행하지 않았습니다.');
}
setup().catch(() => { console.error('중단 단계 — ' + stage); process.exitCode = 1; });
