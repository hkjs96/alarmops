import type { ComboOption } from "@/components/Combobox";
import type { ConsoleApi } from "./api/client";
import { readAllStaffContacts } from "./api/read-all";
import type { ScopeTreeResponse } from "./api/types";
import { isId } from "./validate";

/**
 * The choices of the people filters of Settings › Audit log (names only, never a contact value).
 * Each list is read on its own and a list that fails (403, 404, 5xx, or an API call that is not there) is `null`: only its box is left out,
 * the table and the other filters do not notice. Who may read what: GET /users is for an ADMIN of all customers, the staff contacts are for ADMIN.
 */
export interface People {
  /** logins (Who / Login / By); null = not drawn */
  users: ComboOption[] | null;
  /** people (Contact / Staff); null = not drawn */
  contacts: ComboOption[] | null;
  /** a list was cut off: say "Showing part of the list" */
  partial: boolean;
}
export const NO_PEOPLE: People = { users: null, contacts: null, partial: false };

const byName = (a: ComboOption, b: ComboOption) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id);

/** Settled value of a promise: its result, or null when it threw (also when the call could not even be started) */
async function soft<T>(f: () => Promise<T>): Promise<T | null> {
  try { return await f(); } catch { return null; }
}

export async function loadPeople(
  api: ConsoleApi,
  o: { admin: boolean; users: boolean; staff: boolean; customerSlug?: string; tree?: Promise<ScopeTreeResponse | null> },
): Promise<People> {
  if (!o.admin) return NO_PEOPLE;
  const usersP = o.users ? soft(() => api.listUsers({ kind: "INTERNAL" })) : Promise.resolve(null);
  const staffP = o.staff ? soft(() => readAllStaffContacts(api)) : Promise.resolve(null);
  const customerP = o.staff && o.customerSlug && o.tree
    ? soft(async () => {
        // the slug in the address becomes the customer's id through the scope tree the user can see; a slug it does not have asks for nothing
        const node = (await o.tree)?.customers.find((c) => c.slug === o.customerSlug);
        if (!node) return null;
        const r = await api.listContacts({ customerId: node.id });
        return { name: node.name, items: r.items, partial: r.nextCursor !== null && r.nextCursor !== undefined };
      })
    : Promise.resolve(null);
  const [users, staff, customer] = await Promise.all([usersP, staffP, customerP]);
  let contacts: ComboOption[] | null = null;
  if (staff || customer) {
    const seen = new Set<string>();
    contacts = [];
    for (const c of staff?.items ?? []) if (!seen.has(c.id)) { seen.add(c.id); contacts.push({ id: c.id, label: c.name }); }
    for (const c of customer?.items ?? []) if (!seen.has(c.id)) { seen.add(c.id); contacts.push({ id: c.id, label: c.name, detail: customer!.name }); }
    contacts.sort(byName);
  }
  return {
    users: users ? users.items.map((u) => ({ id: u.id, label: u.name })).sort(byName) : null,
    contacts,
    partial: Boolean(staff?.truncated || customer?.partial),
  };
}

/**
 * The choices plus the one that is picked in the address when the list does not have it:
 * its name from the rows that were read, else `Unknown (<id>)`. The filter itself is applied as it is.
 */
export function withPicked(options: ComboOption[] | null, id: string | undefined, names: Map<string, string>): ComboOption[] | null {
  if (!options) return null;
  if (!id || options.some((o) => o.id === id)) return options;
  return [{ id, label: names.get(id) ?? `Unknown (${id})` }, ...options];
}

/** an id from the address: sent and drawn only when it looks like an id (1-128 of A-Z a-z 0-9 . _ : -, not only dots) */
export const idParam = (v: string | string[] | undefined): string | undefined => {
  const x = (Array.isArray(v) ? v[0] : v) || undefined;
  return isId(x) ? x : undefined;
};

/** the name for an applied person chip: from the rows that were read, else from a list that was already read; never the id */
export function chipName(id: string, names: Map<string, string>, ...lists: (ComboOption[] | null)[]): string {
  const hit = names.get(id) ?? lists.map((l) => l?.find((o) => o.id === id)?.label).find(Boolean);
  return hit ?? "(selected person)";
}
