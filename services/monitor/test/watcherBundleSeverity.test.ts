import { describe, expect, it } from 'vitest';
import type { Claim, Target } from '../src/types.js';
import { buildBundleMessage } from '../src/watcher.js';
import { ADDRESS, T0 } from './helpers.js';

// #318 review: severity, the "late SMS/phone" note and the Slack-visible head line of a bundle.
const claim = (name: string, kind: Claim['kind'] = 'open'): Claim => ({ kind, name, openedAt: T0, repeat: kind === 'repeat' ? 1 : 0, sentAt: T0, prev: { state: 'OK', openedAt: null, lastSentAt: null } });
const item = (name: string, kind: Claim['kind'] = 'open') => ({ claim: claim(name, kind), problem: kind === 'recover' ? undefined : { name, reason: 'r' } });
const slack: Target = { channel: 'SLACK_DM', to: 'U01', targetId: 'oncall' };
const email: Target = { channel: 'EMAIL', to: ADDRESS.oncall, targetId: 'oncall' };
const NOTE_PART = '호출 알림이 늦거나';

describe('bundle severity and note', () => {
  for (const kind of ['open', 'repeat'] as const) {
    it(`${kind}: only holiday-data + digest-stale is SEV_3 with no note`, () => {
      const m = buildBundleMessage([item('holiday-data', kind), item('digest-stale', kind)], email);
      expect(m.severity).toBe('SEV_3');
      expect(m.text).not.toContain(NOTE_PART);
    });
    it(`${kind}: one tick job mixed in makes it SEV_1 with the note as the last line`, () => {
      const m = buildBundleMessage([item('holiday-data', kind), item('notify', kind), item('digest-stale', kind)], email);
      expect(m.severity).toBe('SEV_1');
      expect(m.text.split('\n').at(-1)).toContain(NOTE_PART);
    });
  }
  it('recover is SEV_3 with no note even for tick jobs', () => {
    const m = buildBundleMessage([item('notify', 'recover'), item('group', 'recover')], email);
    expect(m.severity).toBe('SEV_3');
    expect(m.text).not.toContain(NOTE_PART);
  });
});

describe('bundle head line (the Slack DM sends the text only)', () => {
  it.each([['open', '문제 2건'], ['repeat', '계속 2건'], ['recover', '복구 2건']] as const)('%s: first text line is "%s", on both channels', (kind, head) => {
    for (const t of [slack, email]) {
      const m = buildBundleMessage([item('group', kind), item('notify', kind)], t);
      expect(m.text.split('\n')[0]).toBe(head);
      expect(m.text.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(2);
    }
  });
  it('open and repeat bundles of the same names have different Slack text', () => {
    const a = buildBundleMessage([item('group'), item('notify')], slack).text;
    const b = buildBundleMessage([item('group', 'repeat'), item('notify', 'repeat')], slack).text;
    expect(a).not.toBe(b);
  });
});

describe('channel-neutral wording (#379: the pilot channels are Slack and e-mail only)', () => {
  const words = /문자|전화/;
  it.each(['open', 'repeat', 'recover'] as const)('%s: title and body of single and bundled messages have no SMS/phone wording', (kind) => {
    for (const t of [slack, email]) {
      for (const items of [[item('notify', kind)], [item('group', kind), item('notify', kind)]]) {
        const m = buildBundleMessage(items, t);
        expect(m.title).not.toMatch(words);
        expect(m.text).not.toMatch(words);
      }
    }
  });
});
