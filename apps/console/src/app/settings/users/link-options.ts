/**
 * Settings › Users › Link: the people a login can be linked to. Only active MSP staff are offered (a customer's person or a deactivated one is
 * answered 400 by the API); a person already linked to another sign-in is shown but cannot be chosen, with the login's name (an ADMIN reads the
 * user list anyway, so it tells them nothing new). No server-only imports: the page, the dialog and the tests use this file.
 */
export interface LinkOption { id: string; name: string; label: string; disabled: boolean; current: boolean }
export interface LinkContact { id: string; name: string; kind: "INTERNAL" | "CUSTOMER"; active: boolean; /** has an e-mail that is not verified yet (the Link result then says to confirm it on People); absent = unknown */ emailUnverified?: boolean }
export interface LinkUser { id: string; name: string; contactId?: string | null }

/** `holders`: every staff login's link, read without the list filter (falls back to `users`) */
/** `userId`: the login the dialog is for; its own current person is marked "(current)" and stays choosable (choosing it again changes nothing) */
export function buildLinkOptions(o: { contacts: LinkContact[]; users: LinkUser[]; holders?: LinkUser[]; userId?: string }): LinkOption[] {
  return o.contacts
    .filter((c) => c.kind === "INTERNAL" && c.active)
    .map((c) => {
      const holder = (o.holders ?? o.users).find((u) => u.contactId === c.id);
      const current = holder !== undefined && holder.id === o.userId;
      const taken = holder !== undefined && !current;
      return { id: c.id, name: c.name, current, disabled: taken, label: taken ? `${c.name} — already linked to sign-in ${holder.name}` : current ? `${c.name} (current)` : c.name };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Every staff login's link, read without the list filter. A failed read (rejected or thrown) is `undefined`, never `[]`:
 * buildLinkOptions then falls back to the filtered `users`, so a person linked to a shown sign-in stays disabled.
 */
export async function readLinkHolders(api: { listUsers(q: { kind: "INTERNAL" }): Promise<{ items: { id: string; name: string; contactId?: string | null }[] }> }): Promise<LinkUser[] | undefined> {
  try {
    return (await api.listUsers({ kind: "INTERNAL" })).items.map((u) => ({ id: u.id, name: u.name, contactId: u.contactId ?? null }));
  } catch {
    return undefined;
  }
}
