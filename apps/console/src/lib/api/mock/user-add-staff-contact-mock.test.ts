/**
 * POST /users with `staffContact` on the mock API (API-CONTRACT "Add user 때 직원 Contact 같이 만들기", #281; docs/API-CONTRACT.md of feat/staff-contact-auto, 978fbcf):
 * `staffContact?: { slackUserId?: string } | false`. A value makes the User and a linked INTERNAL Contact in one step (the e-mail is unverified: a new User has no Google account).
 * 400 field staffContact (other keys, or a portal user), 400 field slackUserId, 409 ALREADY_EXISTS field email (a staff member with this e-mail exists: no User is made either),
 * 409 ALREADY_EXISTS field slackUserId. GET /users items carry contactActive.
 */
import { describe, expect, it } from "vitest";
import { ApiError, type ConsoleApi } from "../client";
import { MOCK_USERS, createMockApi, createStore } from "./mock-api";

const as = (store: ReturnType<typeof createStore>): ConsoleApi => createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!);
type Body = Record<string, unknown>;
const add = (api: ConsoleApi, b: Body) => (api as unknown as { createUser(b: unknown): Promise<Record<string, unknown>> }).createUser(b);
const staff = (o: Body = {}): Body => ({ email: "new.hire@msp.example", name: "New Hire", kind: "INTERNAL", role: "OPERATOR", ...o });
const refusal = async (p: Promise<unknown>) => { try { await p; } catch (e) { if (e instanceof ApiError) return { status: e.status, code: e.code, message: e.message, fields: ((e.details?.fields ?? []) as { field: string }[]).map((f) => f.field) }; throw e; } throw new Error("expected a refusal"); };
const users = async (api: ConsoleApi) => (await api.listUsers({})).items as unknown as Record<string, unknown>[];

describe("POST /users { staffContact } (mock)", () => {
  it("a value makes the user and a linked staff contact; contactActive is true; the contact is in the staff list", async () => {
    const api = as(createStore());
    const u = await add(api, staff({ staffContact: { slackUserId: "U01ABCDEF" } }));
    expect(u.contactId).toBeTruthy();
    expect(u.contactName).toBe("New Hire");
    expect(u.contactActive).toBe(true);
    const list = (await (api as unknown as { listContacts(q: unknown): Promise<{ items: { id: string }[] }> }).listContacts({ kind: "INTERNAL" })).items;
    expect(list.some((c) => c.id === u.contactId)).toBe(true);
  });
  it("{} (no Slack id) works; absent and false are as before: nothing is linked and contactActive is false", async () => {
    const api = as(createStore());
    expect((await add(api, staff({ staffContact: {} }))).contactId).toBeTruthy();
    const a = await add(api, staff({ email: "a@msp.example", name: "A" }));
    const b = await add(api, staff({ email: "b@msp.example", name: "B", staffContact: false }));
    for (const u of [a, b]) { expect(u.contactId ?? null).toBeNull(); expect(u.contactActive).toBe(false); }
  });
  it("GET /users: every item has contactActive; linked fixtures true, unlinked and portal false", async () => {
    const all = await users(as(createStore()));
    expect(all.every((u) => typeof u.contactActive === "boolean")).toBe(true);
    expect(all.find((u) => u.id === "usr_haeun")!.contactActive).toBe(true);
    expect(all.find((u) => u.id === "usr_nolink_op")!.contactActive).toBe(false);
    expect(all.find((u) => u.id === "usr_portal")!.contactActive).toBe(false);
  });
  it("a portal user with staffContact is 400 on staffContact (false is fine); other keys inside are 400 on staffContact; a bad Slack id is 400 on slackUserId", async () => {
    const api = as(createStore());
    const portal = { email: "p@client.example.com", name: "P", kind: "CUSTOMER", customerId: "cus_daon" };
    expect(await refusal(add(api, { ...portal, staffContact: {} }))).toMatchObject({ status: 400, fields: ["staffContact"] });
    expect((await add(api, { ...portal, staffContact: false })).kind).toBe("CUSTOMER");
    expect(await refusal(add(api, staff({ staffContact: { email: "x@y.example" } })))).toMatchObject({ status: 400, fields: ["staffContact"] });
    expect(await refusal(add(api, staff({ staffContact: { slackUserId: "bob" } })))).toMatchObject({ status: 400, fields: ["slackUserId"] });
  });
  it("a user e-mail that exists is the user message first; a staff member with this e-mail is 409 on email and NO user is made", async () => {
    const api = as(createStore());
    const before = (await users(api)).length;
    const dupUser = await refusal(add(api, staff({ email: "haeun@msp.example", staffContact: {} })));
    expect(dupUser).toMatchObject({ status: 409, code: "ALREADY_EXISTS" });
    expect(dupUser.message).toContain("A user with this e-mail already exists.");
    // Jiwoo Han is a staff contact without a login (fixture): the same masked address stands for the same e-mail in the mock
    const dup = await refusal(add(api, staff({ email: "jiwoo.han@msp.example", name: "Jiwoo Han", staffContact: {} })));
    expect(dup).toMatchObject({ status: 409, code: "ALREADY_EXISTS", fields: ["email"] });
    expect(dup.message).toBe("A staff member with this e-mail already exists. Link that one instead.");
    expect((await users(api)).length).toBe(before);
  });
  it("a Slack id that is taken is 409 on slackUserId and no user is made", async () => {
    const api = as(createStore());
    await add(api, staff({ email: "one@msp.example", name: "One", staffContact: { slackUserId: "U0TAKEN123" } }));
    const before = (await users(api)).length;
    expect(await refusal(add(api, staff({ email: "zed@msp.example", name: "Zed", staffContact: { slackUserId: "U0TAKEN123" } })))).toMatchObject({ status: 409, fields: ["slackUserId"] });
    expect((await users(api)).length).toBe(before);
  });
});
