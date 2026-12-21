import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dbProject, mainOnly, busState } from './check.mjs';
import { canonicalStatement } from '../../.github/scripts/bus-policy.mjs';

const ref = 'a'.repeat(20);
const url = 'postgresql://postgres.' + ref + ':example@aws-1-ap-northeast-2.pooler.supabase.com:5432/postgres';
const env = { DIRECT_URL: url, DATABASE_URL: url.replace('5432', '6543') };
test('서울 풀러 두 주소와 동일한 프로젝트 필요', () => {
  assert.equal(dbProject(env), ref);
  for (const direct of [url.replace(ref, 'b'.repeat(20)), url.replace('northeast-2','south-1'),
    url.replace('5432','6543'), url + '?host=localhost', url.replace('supabase.com','supabase.com.invalid')])
    assert.throws(() => dbProject({ ...env, DIRECT_URL: direct }));
});
test('main 브랜치 외 정책 차단', () => {
  const branch = { type: 'branch', name: 'main' };
  assert.ok(mainOnly([branch]));
  assert.ok(!mainOnly([{ ...branch, type: 'tag' }]));
  assert.ok(!mainOnly([branch, { ...branch, name: '*' }]));
  assert.ok(!mainOnly([]));
});
test('공통 정책과 계정별 정책 동시 존재 구분', () => {
  const id = '1'.repeat(12);
  const old = { Sid: 'AllowListedCustomerAccounts', Effect: 'Allow', Resource: 'bus',
    Principal: { AWS: ['arn:aws:iam::' + id + ':root'] }, Action: 'events:PutEvents' };
  const current = canonicalStatement(id, { partition: 'aws', busArn: 'bus' });
  current.Condition.StringLike['events:source'] = 'aws.*';
  const state = (...Statement) => busState({ Statement }, id, 'bus');
  assert.deepEqual(state(old), { legacy: true, individual: false });
  assert.deepEqual(state(old, current), { legacy: true, individual: true });
  assert.deepEqual(state(current), { legacy: false, individual: true });
  assert.equal(state({ ...current, Effect: 'Deny' }).individual, false);
});
