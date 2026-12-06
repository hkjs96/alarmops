import { describe, expect, it } from 'vitest';
import { parseAllowedDomains, withAllowedDomains } from '../src/domains.js';
import { pickEmailRecipients } from '../src/digest.js';
import { KST, FakeDigestStore, staffFixture } from './digestHelpers.js';

describe('parseAllowedDomains (the same list the console signs in with: SSO_ALLOWED_DOMAINS, D-55)', () => {
  it('lower-cases, trims, de-duplicates; drops wildcards, "@" entries, spaces and blanks', () => {
    expect(parseAllowedDomains({ SSO_ALLOWED_DOMAINS: ' MZ.co.kr ,megazone.com,mz.co.kr,*,*.com,a@b.com,bad domain.com,,x' })).toEqual(['mz.co.kr', 'megazone.com']);
  });
  it('missing or blank = no domain (fail closed: nobody gets a copy)', () => {
    expect(parseAllowedDomains({})).toEqual([]);
    expect(parseAllowedDomains({ SSO_ALLOWED_DOMAINS: ' , ' })).toEqual([]);
  });
});

describe('withAllowedDomains (digest e-mail copies stay inside the login-allowed domains)', () => {
  const store = (): FakeDigestStore => {
    const s = new FakeDigestStore();
    s.now = KST('2026-12-03', '10:05');
    const base = staffFixture();
    s.staff = { ...base, contacts: base.contacts.map((c) => (c.id === 's-oper' ? { ...c, email: 'Oper@Outside.example' } : c)) };
    return s;
  };

  it('keeps contacts whose address domain is allowed (case-insensitive, exact domain: no sub-domain, no look-alike)', async () => {
    const s = store();
    const w = await withAllowedDomains(s, ['msp.example'], () => undefined).digestStaff();
    expect(pickEmailRecipients(w, s.now).map((r) => r.contactId)).toEqual(['s-admin']);
    const tricky = store();
    tricky.staff = { ...tricky.staff, contacts: tricky.staff.contacts.map((c) => (c.id === 's-admin' ? { ...c, email: 'a@sub.msp.example' } : c.id === 's-oper' ? { ...c, email: 'a@evil-msp.example' } : c)) };
    const t = await withAllowedDomains(tricky, ['msp.example'], () => undefined).digestStaff();
    expect(pickEmailRecipients(t, tricky.now)).toEqual([]);
  });

  it('no allowed domain: nobody (fail closed)', async () => {
    const s = store();
    expect(pickEmailRecipients(await withAllowedDomains(s, [], () => undefined).digestStaff(), s.now)).toEqual([]);
  });

  it('the excluded count is logged without any address, and only when it changes', async () => {
    const s = store();
    const lines: string[] = [];
    const wrapped = withAllowedDomains(s, ['msp.example'], (l, m, d) => lines.push(`${l} ${m} ${JSON.stringify(d ?? {})}`));
    await wrapped.digestStaff();
    await wrapped.digestStaff();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('digest.recipients_excluded');
    expect(lines[0]).toMatch(/"count":\d/);
    expect(lines.join('\n')).not.toMatch(/@|outside|example/i);
  });

  it('leaves every other store call alone (claims, rows, channels)', async () => {
    const s = store();
    const wrapped = withAllowedDomains(s, ['msp.example'], () => undefined);
    expect(await wrapped.claimDigest('2026-12-03', 'SLACK', 'chan-1')).toBe(true);
    expect(await wrapped.claimDigest('2026-12-03', 'SLACK', 'chan-1')).toBe(false);
    expect((await wrapped.digestChannels()).length).toBe(1);
    expect((await wrapped.digestRows('2026-12-03')).CLAIMED).toBe(1);
  });
});
