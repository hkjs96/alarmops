import { onCallAt, resolveDestination } from '@alarmops/core';
import type { Contact } from '@alarmops/core';
import type { StaffContact, StaffWorld, Target } from './types.js';

/**
 * Who hears about a problem (D-44): the MSP staff on call at `at` (core `onCallAt`, MSP rotations only), and when
 * nobody who can be reached is on call, every ADMIN. Only INTERNAL contacts without a customer (MSP staff) are ever
 * chosen: a customer's contact is never a recipient, whatever a rotation or a user row says. The lanes are Slack DM and
 * e-mail only; there is no SMS or voice target (the lane the alert is about is the one that is broken).
 * Address rules are core `resolveDestination`'s (inactive contact, no address, wrong tenant -> skipped; an unverified
 * Slack id or e-mail is still used, as for incidents). Contact.name is not read.
 */
export function resolveTargets(world: StaffWorld, at: Date): Target[] {
  const staff = new Map<string, StaffContact>();
  for (const c of world.contacts) if (isMspStaff(c)) staff.set(c.id, c);

  const onCallIds = new Set<string>();
  for (const r of world.rotations) {
    if (r.scope !== 'MSP' || r.customerId !== null) continue;
    const id = onCallAt(r, world, at).contactId;
    if (id) onCallIds.add(id);
  }
  const fromOnCall = targetsOf([...onCallIds].map((id) => staff.get(id)).filter((c): c is StaffContact => !!c), at);
  if (fromOnCall.length) return fromOnCall;

  const admins = [...staff.values()].filter((c) => c.userId !== null && world.adminUserIds.has(c.userId));
  return targetsOf(admins, at);
}

const isMspStaff = (c: Contact): boolean => c.kind === 'INTERNAL' && c.customerId === null;

function targetsOf(contacts: StaffContact[], at: Date): Target[] {
  const out: Target[] = [];
  const seen = new Set<string>();
  for (const c of contacts) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    for (const channel of ['SLACK_DM', 'EMAIL'] as const) {
      const d = resolveDestination({ channel, targetRef: c.id, contactId: c.id, customerId: null }, c, [], { now: at });
      if (d.ok && d.to[0]) out.push({ channel, to: d.to[0], targetId: c.id });
    }
  }
  return out;
}
