import { FakeSender } from '../../src/index.js';
import { createSesSender, createSlackSender } from '../../src/senders/index.js';
import { senderContractSuite, type SenderRig } from './senderContract.js';
import { FROM, IDENTITY, MemoryLookup, NEW_TOKEN, TOKEN, emailMsg, fakeFetch, fakeSes, fakeTokens, slackErr, slackMsg, slackOk, type Reply, type SesReply } from './harness.js';

senderContractSuite('FakeSender', (): SenderRig => {
  const f = new FakeSender();
  return {
    sender: f, msg: slackMsg, dedupsByKey: false,
    willSucceed: () => {}, willFail: (retryable) => { f.failNext(1, { retryable, error: 'simulated' }); },
    providerCalls: () => f.attempts.length,
  };
});

senderContractSuite('Slack adapter', (): SenderRig => {
  let n = 0;
  const replies: Reply[] = [];
  // the scripted fetch reads `replies` lazily so the rig can append after construction
  const f = fakeFetch({ json: { ok: false, error: 'unscripted' } });
  const calls = f.calls;
  const fn = ((url: string, init: any) => {
    const r = replies.shift() ?? { json: { ok: false, error: 'unscripted' } };
    return fakeFetch(r).fn(url, init).then((x) => { calls.push({ url, init }); return x; });
  }) as unknown as typeof fetch;
  const sender = createSlackSender({ tokens: fakeTokens(TOKEN, NEW_TOKEN).source, fetch: fn, lookup: new MemoryLookup() });
  return {
    sender, msg: slackMsg, dedupsByKey: true,
    willSucceed: () => { replies.push(slackOk(`1700000000.00000${++n}`)); },
    willFail: (retryable) => { replies.push(retryable ? { status: 503 } : slackErr('channel_not_found')); },
    providerCalls: () => calls.length,
  };
});

senderContractSuite('SES adapter', (): SenderRig => {
  let n = 0;
  const replies: SesReply[] = [];
  const calls: unknown[] = [];
  const client = { async send(cmd: { input: unknown }): Promise<{ MessageId?: string }> {
    calls.push(cmd.input);
    return fakeSes(replies.shift() ?? { error: { name: 'Unscripted' } }).client.send(cmd as { input: any });
  } };
  const sender = createSesSender({ client, fromAddress: FROM, identityArn: IDENTITY, lookup: new MemoryLookup() });
  return {
    sender, msg: emailMsg, dedupsByKey: true,
    willSucceed: () => { replies.push({ MessageId: `ses-${++n}` }); },
    willFail: (retryable) => { replies.push({ error: retryable ? { name: 'InternalFailure', status: 500 } : { name: 'MessageRejected', message: 'Email address is not verified: alice.kim@example.com' } }); },
    providerCalls: () => calls.length,
  };
});
