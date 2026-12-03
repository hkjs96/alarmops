/** D-66: SLACK_WEBHOOK is gone from the code (the DB enum value stays until a later migration). A legacy job is never sent anywhere. */
import { describe, expect, it } from 'vitest';
import { FakeSender, LANE_CHANNELS, dispatchJob, resolveDestination } from '../src/index.js';
import { T0 } from './world.js';

describe('SLACK_WEBHOOK retired', () => {
  it('no lane claims it', () => {
    expect(Object.values(LANE_CHANNELS).flat() as string[]).not.toContain('SLACK_WEBHOOK');
    expect(LANE_CHANNELS.SLACK).toEqual(['SLACK_BOT', 'SLACK_DM']);
  });

  it('a legacy job that still reaches dispatch is not posted to the Slack, SMS, voice or e-mail sender', async () => {
    const senders = { SLACK: new FakeSender('slack'), SMS: new FakeSender('sms'), VOICE: new FakeSender('voice'), EMAIL: new FakeSender('email') };
    const job = { id: 'j', idempotencyKey: 'k', customerId: 'cus_a', incidentId: 'i', purpose: 'INITIAL', channel: 'SLACK_WEBHOOK', targetRef: 'C1', status: 'SENDING', attempts: 1, claimSeq: 1,
      nextAttemptAt: T0, dueAt: T0, lastError: null, providerMessageId: null, createdAt: T0, stepIndex: 0, repeat: 0, contactId: null, contactName: null,
      payload: { severity: 'SEV_2', title: 't', text: 't', stepLabel: 's' } } as never;
    const out = await dispatchJob(job, { now: T0, senders, incidentStatus: 'TRIGGERED', contact: null, slackChannels: ['C1'] });
    expect(out.status).toBe('SKIPPED');
    for (const s of Object.values(senders)) expect(s.attempts).toHaveLength(0);
  });

  it('a legacy job that HAS a contact is skipped as unsupported_channel, never sent to its phone/e-mail through any sender', async () => {
    const senders = { SLACK: new FakeSender('slack'), SMS: new FakeSender('sms'), VOICE: new FakeSender('voice'), EMAIL: new FakeSender('email') };
    const job = { id: 'j', idempotencyKey: 'k', customerId: null, incidentId: 'i', purpose: 'INITIAL', channel: 'SLACK_WEBHOOK', targetRef: 'ct', status: 'SENDING', attempts: 1, claimSeq: 1,
      nextAttemptAt: T0, dueAt: T0, lastError: null, providerMessageId: null, createdAt: T0, stepIndex: 0, repeat: 0, contactId: 'ct', contactName: 'X',
      payload: { severity: 'SEV_2', title: 't', text: 't', stepLabel: 's' } } as never;
    const contact = { id: 'ct', kind: 'INTERNAL', customerId: null, name: 'X', active: true, phone: '+821055556666', phoneVerifiedAt: T0, email: 'x@example.test', emailVerifiedAt: T0, slackUserId: 'U1', slackVerifiedAt: T0 } as never;
    expect(await dispatchJob(job, { now: T0, senders, incidentStatus: 'TRIGGERED', contact, slackChannels: ['C1'] })).toEqual({ status: 'SKIPPED', reason: 'unsupported_channel' });
    for (const s of Object.values(senders)) expect(s.attempts).toHaveLength(0);
    expect(resolveDestination({ channel: 'SLACK_WEBHOOK', targetRef: 'ct', contactId: 'ct' } as never, contact, ['C1'])).toEqual({ ok: false, reason: 'UNSUPPORTED_CHANNEL' });
  });
});
