/**
 * Settings › Users › Link: the confirmation words and the choice of contacts (API-CONTRACT 직원-Contact 연결 #209, D-35, D-50).
 * The link gives a login the Responder standing of that person: an OPERATOR or ADMIN may then open the contact numbers of the customers the
 * person is a Responder of; a VIEWER may not (D-50), and the words must not promise it. An unlink says only that the link ends.
 *
 * Assumed names: linkConfirmText(role, userName, contactName) and unlinkConfirmText(userName, contactName) in lib/users.ts;
 * buildLinkOptions({ contacts, users }) in app/settings/users/link-options.ts (the choice the page used to build inline). The people it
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
    expect(taken.label).toContain("linked to Sora Yoon");
    const free = optionOf(opts, store.paging.contacts["ct_eunji"]!.name)!; // staff with no login of their own in the fixture
    expect(free.disabled).toBe(false);
    expect(free.label).not.toContain("linked to");
  });
});
