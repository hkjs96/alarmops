/**
 * Settings › Users › Link: the confirmation words and the choice of contacts (API-CONTRACT 직원-Contact 연결 #209, D-35, D-50).
 * The link gives a login the Responder standing of that person: an OPERATOR or ADMIN may then open the contact numbers of the customers the
 * person is a Responder of; a VIEWER may not (D-50), and the words must not promise it. An unlink says only that the link ends.
 *
 * Assumed names: linkConfirmText(role, userName, contactName) and unlinkConfirmText(userName, contactName) in lib/users.ts;
 * buildLinkOptions({ contacts, users, holders?, userId? }) in app/settings/users/link-options.ts (the choice the page used to build inline);
 * `holders` = every staff login's link, read without the list filter (the 'linked to …' answer does not depend on what the list shows). The people it
 * takes are what GET /contacts?kind=INTERNAL and GET /users answer; the data below is the mock store's own (rotations-mock.test.ts and
 * templates-mock.test.ts set active=false on store.paging.contacts the same way).
 */
import { describe, expect, it } from "vitest";
import { MOCK_USERS, createMockApi, createStore } from "./api/mock/mock-api";
import { linkConfirmText, unlinkConfirmText } from "./users";
import { buildLinkOptions } from "@/app/settings/users/link-options";

describe("confirmation words", () => {
  it.each(["OPERATOR", "ADMIN"] as const)("linking a %s: says they may open contact numbers", (role) => {
    const t = linkConfirmText(role, "Robin Operator", "Jiwoo Han");
    expect(t).toMatch(/contact numbers/i);
    expect(t).toContain("Jiwoo Han");
    expect(t).toContain("Robin Operator");
    expect(t).not.toContain("still cannot open contact numbers");
  });
  it("linking a VIEWER: says they still cannot open contact numbers", () => {
    expect(linkConfirmText("VIEWER", "Sora Yoon", "Jiwoo Han")).toContain("still cannot open contact numbers");
  });
  it("unlinking says the link ends and nothing about numbers", () => {
    const t = unlinkConfirmText("Robin Operator", "Jiwoo Han");
    expect(t).toMatch(/unlink/i);
    expect(t).not.toMatch(/number|reveal/i);
    expect(t).not.toContain("still cannot");
  });
});

describe("the choice of contacts to link", () => {
  const read = async (store: ReturnType<typeof createStore>) => {
    const api = createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!) as unknown as {
      listContacts(q: unknown): Promise<{ items: never[] }>; listUsers(q: unknown): Promise<{ items: never[] }>;
    };
    return { contacts: (await api.listContacts({ kind: "INTERNAL" })).items, users: (await api.listUsers({ kind: "INTERNAL" })).items };
  };
  const optionOf = (opts: ReturnType<typeof buildLinkOptions>, name: string) => opts.find((o: { name: string }) => o.name === name);

  it("a deactivated staff member is not an option; an active one is", async () => {
    const store = createStore();
    store.paging.contacts["ct_taemin"]!.active = false;
    const opts = buildLinkOptions(await read(store));
    expect(optionOf(opts, store.paging.contacts["ct_taemin"]!.name)).toBeUndefined();
    expect(optionOf(opts, "Jiwoo Han")).toBeDefined();
  });
  it("customers' people are not options", async () => {
    const store = createStore();
    const opts = buildLinkOptions(await read(store));
    const customerNames = Object.values(store.paging.contacts).filter((c) => c.kind === "CUSTOMER").map((c) => c.name);
    expect(customerNames.length).toBeGreaterThan(0);
    for (const n of customerNames) expect(optionOf(opts, n), n).toBeUndefined();
  });
  it("a person who is linked to a user is disabled and says 'linked to <that user>'; the others are free", async () => {
    const store = createStore();
    await (createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!) as unknown as { patchUser(id: string, b: unknown): Promise<unknown> }).patchUser(MOCK_USERS["usr-sora"]!.id, { contactId: "ct_jiwoo" });
    const opts = buildLinkOptions(await read(store));
    const taken = optionOf(opts, "Jiwoo Han")!;
    expect(taken.disabled).toBe(true);
    expect(taken.label).toContain("already linked to sign-in Sora Yoon");
    const free = optionOf(opts, store.paging.contacts["ct_eunji"]!.name)!; // staff with no login of their own in the fixture
    expect(free.disabled).toBe(false);
    expect(free.label).not.toContain("linked to");
  });
});

describe("the choice does not follow the list filter", () => {
  // Settings › Users filtered (e.g. role=OPERATOR): Sora (VIEWER, linked to Jiwoo) is not in the list, but Jiwoo is still taken
  const contacts = [
    { id: "ct_jiwoo", name: "Jiwoo Han", kind: "INTERNAL" as const, active: true },
    { id: "ct_eunji", name: "Eunji Kwon", kind: "INTERNAL" as const, active: true },
  ];
  const all = [
    { id: "usr_sora", name: "Sora Yoon", contactId: "ct_jiwoo" },
    { id: "usr_nolink_op", name: "Robin Operator", contactId: null },
  ];
  const shown = all.filter((u) => u.id === "usr_nolink_op"); // what the filtered list holds

  it("a person linked to a sign-in the filter hides: still disabled, 'linked to <that sign-in>'", () => {
    const opts = buildLinkOptions({ contacts, users: shown, holders: all, userId: "usr_nolink_op" } as Parameters<typeof buildLinkOptions>[0]);
    const jiwoo = opts.find((o) => o.id === "ct_jiwoo")!;
    expect(jiwoo.disabled).toBe(true);
    expect(jiwoo.label).toContain("already linked to sign-in Sora Yoon");
    const eunji = opts.find((o) => o.id === "ct_eunji")!;
    expect(eunji.disabled).toBe(false);
    expect(eunji.label).not.toContain("linked to");
  });
  it("the same answer as with the unfiltered list", () => {
    const filtered = buildLinkOptions({ contacts, users: shown, holders: all, userId: "usr_nolink_op" } as Parameters<typeof buildLinkOptions>[0]);
    const unfiltered = buildLinkOptions({ contacts, users: all, holders: all, userId: "usr_nolink_op" } as Parameters<typeof buildLinkOptions>[0]);
    expect(filtered).toEqual(unfiltered);
  });
});
