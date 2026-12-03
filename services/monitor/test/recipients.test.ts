import type { Override } from '@alarmops/core';
import { describe, expect, it } from 'vitest';
import { resolveTargets } from '../src/recipients.js';
import { ADDRESS, SLACK_ID, T0, mspRotation, staff, world } from './helpers.js';

const ids = (w: ReturnType<typeof world>) => resolveTargets(w, T0).map((t) => `${t.channel}:${t.targetId}`).sort();

describe('resolveTargets (D-44: on-call MSP staff, else every ADMIN)', () => {
  it('on call: that person, Slack DM and e-mail, nobody else', () => {
    expect(resolveTargets(world(), T0)).toEqual(expect.arrayContaining([
      { channel: 'SLACK_DM', to: SLACK_ID.oncall, targetId: 'oncall' },
      { channel: 'EMAIL', to: ADDRESS.oncall, targetId: 'oncall' },
    ]));
    expect(resolveTargets(world(), T0)).toHaveLength(2);
  });

  it('an accepted override replaces the rotation holder (core onCallAt); a pending one does not', () => {
    const ov = (status: Override['status']): Override => ({ rotationId: 'rot-msp', contactId: 'other', startAt: new Date(T0.getTime() - 3600_000), endAt: new Date(T0.getTime() + 3600_000), status });
    expect(ids(world({ overrides: [ov('ACCEPTED')] }))).toEqual(['EMAIL:other', 'SLACK_DM:other']);
    expect(ids(world({ overrides: [ov('PENDING')] }))).toEqual(['EMAIL:oncall', 'SLACK_DM:oncall']);
  });

  it('gap (no MSP rotation, empty rotation, holder inactive): all ADMINs', () => {
    const both = ['EMAIL:admin1', 'EMAIL:admin2', 'SLACK_DM:admin1', 'SLACK_DM:admin2'];
    expect(ids(world({ rotations: [] }))).toEqual(both);
    expect(ids(world({ rotations: [mspRotation([])] }))).toEqual(both);
    expect(ids(world({ contacts: [staff('oncall', { active: false }), staff('admin1'), staff('admin2')] }))).toEqual(both);
  });

  it('gap: a holder with no Slack id and no e-mail cannot be told, so the ADMINs are', () => {
    expect(ids(world({ contacts: [staff('oncall', { email: null, slackUserId: null }), staff('admin1'), staff('admin2')] }))).toEqual(['EMAIL:admin1', 'EMAIL:admin2', 'SLACK_DM:admin1', 'SLACK_DM:admin2']);
  });

  it('a holder with only an e-mail gets the e-mail only (no fallback)', () => {
    expect(ids(world({ contacts: [staff('oncall', { slackUserId: null }), staff('admin1')] }))).toEqual(['EMAIL:oncall']);
  });

  it('customer rotations are not on-call for the MSP', () => {
    expect(ids(world({ rotations: [mspRotation(['other'], { scope: 'CUSTOMER', customerId: 'cust-1' })] }))).toEqual(['EMAIL:admin1', 'EMAIL:admin2', 'SLACK_DM:admin1', 'SLACK_DM:admin2']);
  });

  it('customer contacts are never chosen: not as on-call, not as ADMIN user, not by kind or by customerId', () => {
    const cust = staff('customer', { kind: 'CUSTOMER', customerId: 'cust-1', userId: 'user-admin1' });
    const sneaky = staff('sneaky', { kind: 'INTERNAL', customerId: 'cust-1', userId: 'user-admin2' });
    const w = world({ rotations: [mspRotation(['customer'])], contacts: [cust, sneaky, staff('admin1', { userId: 'u-other' })], adminUserIds: new Set(['user-admin1', 'user-admin2']) });
    expect(resolveTargets(w, T0)).toEqual([]);
    const all = JSON.stringify(resolveTargets(world({ contacts: [...world().contacts, cust] }), T0));
    expect(all).not.toContain(ADDRESS.customer);
    expect(all).not.toContain(SLACK_ID.customer);
  });

  it('an ADMIN user without an INTERNAL contact is not a recipient', () => {
    expect(ids(world({ rotations: [], adminUserIds: new Set(['user-admin1', 'user-nobody']) }))).toEqual(['EMAIL:admin1', 'SLACK_DM:admin1']);
  });

  it('never SMS or voice, even for a contact that has a verified phone', () => {
    const t = resolveTargets(world({ contacts: [staff('oncall', { phone: '+821012345678', phoneVerifiedAt: new Date('2026-01-01') })] }), T0);
    expect(t.map((x) => x.channel).sort()).toEqual(['EMAIL', 'SLACK_DM']);
    expect(JSON.stringify(t)).not.toContain('+8210');
  });

  it('an unverified address is still used (the resolveDestination rule for e-mail and Slack DM)', () => {
    expect(resolveTargets(world({ contacts: [staff('oncall', { emailVerifiedAt: null, slackVerifiedAt: null })] }), T0)).toHaveLength(2);
  });

  it('is decided at the given instant (the DB now), not at the call time', () => {
    const w = world({ rotations: [mspRotation(['oncall', 'other'])] });
    const next = new Date(T0.getTime() + 24 * 3600_000);
    expect(resolveTargets(w, T0).map((t) => t.targetId)).toEqual(['oncall', 'oncall']);
    expect(resolveTargets(w, next).map((t) => t.targetId)).toEqual(['other', 'other']);
  });
});
