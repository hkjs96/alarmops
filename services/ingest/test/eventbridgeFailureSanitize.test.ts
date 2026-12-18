/**
 * #405: the error the EventBridge entry throws becomes the async invocation record that Lambda writes to the failure queue
 * (errorMessage, stackTrace), so message and stack must not carry the driver text (host, user, connection string).
 * Expected values come from the issue criteria: the entry rejects; message/stack/String/JSON have no host, user, 'postgres://'
 * or secret piece; name is kept; message contains the code ECONNREFUSED; cause is undefined.
 * The fake connection string is joined at runtime so no connection-string literal sits in the repository.
 */
import { describe, expect, it } from 'vitest';
import type { SqlIngestStore } from '@alarmops/store-sql';
import { AccountCustomerCache } from '../src/accountCache.js';
import { makeEventBridgeEntry } from '../src/lambda/eventbridgeEntry.js';
import type { IngestRuntime } from '../src/lambda/runtime.js';
import { FakeQueue, store as memStore } from './helpers.js';

const HOST = ['aws-0-ap-northeast-2', 'pooler', 'supabase', 'example'].join('.');
const USER = ['postgres', 'projref9z8y7x'].join('.');
const SECRET = ['s3', 'cr3t', 'pw', '4242'].join('-');
const SCHEME = ['postgres', '://'].join('');
const CONN = `${SCHEME}${USER}:${SECRET}@${HOST}:5432/postgres`;
const PIECES = [HOST, USER, SECRET, SCHEME, 'projref9z8y7x'];

const silent = () => undefined;
const cwEvent = {
  version: '0', id: 'e1', 'detail-type': 'CloudWatch Alarm State Change', source: 'aws.cloudwatch', account: '123456789012',
  time: '2026-11-09T03:06:00Z', region: 'ap-northeast-2', resources: ['arn:aws:cloudwatch:ap-northeast-2:123456789012:alarm:x-CPUUtilization'],
  detail: {
    alarmName: 'x-CPUUtilization', state: { value: 'ALARM', reason: 'r', timestamp: '2026-11-09T03:06:00.000+0000' },
    previousState: { value: 'OK', reason: 'r', timestamp: '2026-11-09T03:00:00.000+0000' },
    configuration: { metrics: [{ id: 'm', metricStat: { metric: { namespace: 'AWS/EC2', name: 'CPUUtilization', dimensions: { InstanceId: 'i-1' } }, period: 300, stat: 'Average' } }] },
  },
} as never;

function leaky(): Error {
  const root = new Error(`inner ${CONN}`);
  const e = new Error(`connect ECONNREFUSED ${HOST}:5432 user=${USER} url=${CONN}`, { cause: root });
  e.name = 'ConnectionError';
  (e as Error & { code?: string }).code = 'ECONNREFUSED';
  return e;
}

async function caught(entry: ReturnType<typeof makeEventBridgeEntry>): Promise<Error> {
  let thrown: unknown;
  try { await entry(cwEvent); } catch (e) { thrown = e; }
  expect(thrown, 'the entry must reject').toBeInstanceOf(Error);
  return thrown as Error;
}

function expectSanitized(err: Error) {
  const views: Record<string, string> = {
    message: err.message, stack: err.stack ?? '', string: String(err), json: JSON.stringify(err, Object.getOwnPropertyNames(err)),
    plainJson: JSON.stringify(err),
  };
  for (const [view, text] of Object.entries(views)) {
    for (const piece of PIECES) expect(text, `${view} must not contain ${piece.slice(0, 6)}...`).not.toContain(piece);
  }
  expect(err.name).toBe('ConnectionError');
  expect(err.message).toContain('ECONNREFUSED');
  expect(err.cause).toBeUndefined();
}

describe('#405 eventbridge entry error sanitising', () => {
  it('load() failure: rejects with name and code only', async () => {
    const entry = makeEventBridgeEntry(async () => { throw leaky(); }, silent, silent);
    expectSanitized(await caught(entry));
  });
  it('inner handler failure (queue send): rejects with name and code only', async () => {
    const s = memStore();
    const queue = new FakeQueue();
    queue.send = async () => { throw leaky(); };
    const rt = { store: s as unknown as SqlIngestStore, queue, accounts: new AccountCustomerCache((id) => s.accountInfo(id)) } as IngestRuntime;
    const entry = makeEventBridgeEntry(async () => rt, silent, silent);
    expectSanitized(await caught(entry));
  });
  it('the sanitised error is not logged with the original text either', async () => {
    const logs: string[] = [];
    const entry = makeEventBridgeEntry(async () => { throw leaky(); }, (...a: unknown[]) => { logs.push(JSON.stringify(a)); }, silent);
    await caught(entry);
    for (const piece of PIECES) expect(logs.join('')).not.toContain(piece);
  });
});
