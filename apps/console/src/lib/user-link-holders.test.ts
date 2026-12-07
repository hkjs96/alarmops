/**
 * Settings › Users › Link when the unfiltered read of the staff logins fails (API-CONTRACT 직원-Contact 연결 #209, D-35).
 * page.tsx reads `holders` with listUsers({ kind: "INTERNAL" }) (no list filter) so 'linked to …' does not follow the filter. When that read
 * fails, the dialog must fall back to the filtered `users` it already has: a person linked to a shown sign-in is still disabled. Today the page
 * leaves `holders = []` on failure, and buildLinkOptions then takes [] (not `users`), so every person reads as free.
 *
 * Interface for the implementer (to add to app/settings/users/link-options.ts; no server-only imports there):
 *   export async function readLinkHolders(api: { listUsers(q: { kind: "INTERNAL" }): Promise<{ items: { id: string; name: string; contactId?: string | null }[] }> }):
 *     Promise<LinkUser[] | undefined>
 *   - calls api.listUsers({ kind: "INTERNAL" }) once, with no other filter key;
 *   - on success: items mapped to { id, name, contactId } (contactId missing → null);
 *   - on any failure (thrown/rejected): undefined, never [] (so buildLinkOptions falls back to `users`).
 * page.tsx then does `holders = unavailable ? undefined : await readLinkHolders(api)` and passes it on (UsersScreen's `holders?` already allows undefined).
 */
import { describe, expect, it } from "vitest";
import * as linkOptions from "@/app/settings/users/link-options";
import { buildLinkOptions, type LinkUser } from "@/app/settings/users/link-options";

type ListUsers = (q: unknown) => Promise<{ items: { id: string; name: string; contactId?: string | null }[] }>;
const readLinkHolders = (api: { listUsers: ListUsers }): Promise<LinkUser[] | undefined> => {
  const fn = (linkOptions as unknown as { readLinkHolders?: (a: { listUsers: ListUsers }) => Promise<LinkUser[] | undefined> }).readLinkHolders;
  if (typeof fn !== "function") throw new Error("readLinkHolders is not exported from app/settings/users/link-options.ts yet");
  return fn(api);
};

const contacts = [
  { id: "ct_jiwoo", name: "Jiwoo Han", kind: "INTERNAL" as const, active: true },
  { id: "ct_eunji", name: "Eunji Kwon", kind: "INTERNAL" as const, active: true },
];
// the filtered list (e.g. role=VIEWER) still shows Sora, who is linked to Jiwoo
const shown: LinkUser[] = [{ id: "usr_sora", name: "Sora Yoon", contactId: "ct_jiwoo" }];

describe("buildLinkOptions without holders", () => {
  it("holders undefined: 'linked to' is read from users", () => {
    const opts = buildLinkOptions({ contacts, users: shown, holders: undefined, userId: "usr_nolink_op" });
    const jiwoo = opts.find((o) => o.id === "ct_jiwoo")!;
    expect(jiwoo.disabled).toBe(true);
    expect(jiwoo.label).toContain("already linked to sign-in Sora Yoon");
    expect(opts.find((o) => o.id === "ct_eunji")!.disabled).toBe(false);
  });
});

describe("readLinkHolders: the unfiltered read of the staff logins", () => {
  it("a failed read is undefined, not []", async () => {
    const failing = { listUsers: (() => Promise.reject(new Error("502"))) as ListUsers };
    await expect(readLinkHolders(failing)).resolves.toBeUndefined();
  });
  it("a read that throws synchronously is undefined too", async () => {
    const throwing = { listUsers: ((() => { throw new Error("boom"); }) as unknown) as ListUsers };
    await expect(readLinkHolders(throwing)).resolves.toBeUndefined();
  });
  it("reads listUsers({ kind: 'INTERNAL' }) with no list filter, and maps items to { id, name, contactId } (missing → null)", async () => {
    const calls: unknown[] = [];
    const api = {
      listUsers: (async (q: unknown) => {
        calls.push(q);
        return { items: [{ id: "usr_sora", name: "Sora Yoon", contactId: "ct_jiwoo", role: "VIEWER" }, { id: "usr_robin", name: "Robin Operator" }] };
      }) as ListUsers,
    };
    expect(await readLinkHolders(api)).toEqual([
      { id: "usr_sora", name: "Sora Yoon", contactId: "ct_jiwoo" },
      { id: "usr_robin", name: "Robin Operator", contactId: null },
    ]);
    expect(calls).toEqual([{ kind: "INTERNAL" }]);
  });
  it("page flow: the read fails → the Link choice still says Jiwoo is linked to Sora (from the filtered users)", async () => {
    const holders = await readLinkHolders({ listUsers: (() => Promise.reject(new Error("502"))) as ListUsers });
    const opts = buildLinkOptions({ contacts, users: shown, holders, userId: "usr_nolink_op" });
    const jiwoo = opts.find((o) => o.id === "ct_jiwoo")!;
    expect(jiwoo.disabled).toBe(true);
    expect(jiwoo.label).toContain("already linked to sign-in Sora Yoon");
  });
});
