/** #39 PR D: an adapter's `retryAfterSec` (Slack Retry-After) moves the next try of the job; the 30s/1m/2m/5m/10m table is the floor. */
import { describe, expect, it } from 'vitest';
import { RELEASE_HOLD_MAX_SEC, dispatchJob, type FakeSender, type NotificationSender, type OutboundMessage, type SendResult } from '../src/index.js';
import { Sim, T0, at, closedGroup, config, step } from './world.js';

const limited = (sec: number | undefined): NotificationSender => ({
  async send(): Promise<SendResult> {
    return { ok: false, error: 'rate limited', retryable: true, code: 'RATE_LIMITED', ...(sec === undefined ? {} : { retryAfterSec: sec }) } as SendResult;
  },
});

/** Seconds after T0 at which the provider was called, ticking every 10 s. */
async function attemptSeconds(sender: NotificationSender, untilSec = 900): Promise<number[]> {
  const sim = new Sim();
  const seen: number[] = [];
  sim.sms = { send: async (m: OutboundMessage) => { seen.push(Math.round((sim.now.getTime() - T0.getTime()) / 1000)); return sender.send(m); } } as unknown as FakeSender;
  sim.store.configs.push(config('cus_mirae', [step(0, 0, 'PERSON', 'ct_haeun', ['SMS'])], { repeatCount: 0 }));
  closedGroup(sim.store, { customerId: 'cus_mirae', at: T0, alerts: [{ id: 'al_1' }] });
  sim.store.dedupeTicks = false;
  for (let s = 0; s <= untilSec; s += 10) { sim.now = at(0, s); await sim.tick(); }
  return seen;
}

describe('retryAfterSec in the retry schedule', () => {
  it('baseline: without it the table decides (0, 30, 90, 210, 510)', async () => {
    expect(await attemptSeconds(limited(undefined))).toEqual([0, 30, 90, 210, 510]);
  });

  it('a longer Retry-After delays a next try to at least that long after the failure (the table wins once it is longer)', async () => {
    expect(await attemptSeconds(limited(120))).toEqual([0, 120, 240, 360, 660]);
  });

  it('a shorter Retry-After never pulls a try in before the table says', async () => {
    expect(await attemptSeconds(limited(5))).toEqual([0, 30, 90, 210, 510]);
  });

  it('a huge Retry-After is capped by the store at RELEASE_HOLD_MAX_SEC', async () => {
    const seen = await attemptSeconds(limited(86_400), 1500);
    expect(seen.slice(0, 2)).toEqual([0, RELEASE_HOLD_MAX_SEC]);
  });

  it('dispatchJob reports the longest retryAfterSec of the failed destinations on RETRY', async () => {
    const job = { id: 'j', idempotencyKey: 'k', customerId: 'cus_mirae', incidentId: 'i', purpose: 'INITIAL', channel: 'SLACK_BOT', targetRef: 'C1', status: 'SENDING', attempts: 1, claimSeq: 1,
      nextAttemptAt: T0, dueAt: T0, lastError: null, providerMessageId: null, createdAt: T0, stepIndex: 0, repeat: 0, contactId: null, contactName: null,
      payload: { severity: 'SEV_2', title: 't', text: 't', stepLabel: 's' } } as never;
    const out = await dispatchJob(job, { now: T0, senders: { SLACK: limited(42) }, incidentStatus: 'TRIGGERED', contact: null, slackChannels: ['C1', 'C2'] });
    expect(out).toMatchObject({ status: 'RETRY', errorCode: 'RATE_LIMITED', retryAfterSec: 42 });
  });
});
