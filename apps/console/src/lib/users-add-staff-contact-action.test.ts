/**
 * addUserAccount with `staffContact` (POST /users { staffContact }, #281): session, ADMIN, input, then the API. Only staff may carry it; the Slack id is checked
 * before the API; a 409 on the e-mail of a staff member keeps its field for the screen and makes no user.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConsoleApi } from "./api/client";
import { MOCK_USERS, createMockApi, createStore, type MockUser } from "./api/mock/mock-api";

const state = vi.hoisted(() => ({ sub: "usr-haeun" as string | null, api: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  requireSession: async () => {
    if (!state.sub) throw Object.assign(new Error("Sign in required."), { code: "UNAUTHORIZED" });
    return { sub: state.sub, email: "", name: "", exp: 0, token: "t" };
  },
}));
vi.mock("@/lib/api", () => ({ getApi: async () => (state.api as (sub: string) => ConsoleApi)(state.sub!) }));

import { addUserAccount } from "@/app/settings/users/actions";

let sent: unknown[] = [];
let store: ReturnType<typeof createStore>;
beforeEach(() => {
  sent = []; store = createStore(); state.sub = "usr-haeun";
  state.api = (sub: string) => {
    const api = createMockApi(store, undefined, (MOCK_USERS[sub] ?? MOCK_USERS["usr-haeun"]) as MockUser) as unknown as Record<string, (...a: unknown[]) => unknown>;
    const real = api.createUser!.bind(api);
    api.createUser = (...a: unknown[]) => { sent.push(a[0]); return real(...a); };
    return api as unknown as ConsoleApi;
  };
});
const add = (o: Record<string, unknown>) => (addUserAccount as unknown as (i: unknown) => Promise<{ ok: boolean; code?: string; data?: Record<string, unknown>; details?: { fields?: { field: string }[] } }>)({ email: "new.hire@msp.example", name: "New Hire", kind: "INTERNAL", role: "OPERATOR", ...o });

describe("addUserAccount { staffContact }", () => {
  it("staff + {} or { slackUserId }: sent as given (Slack id trimmed); the user comes back linked and active", async () => {
    const r = await add({ staffContact: { slackUserId: " U01ABCDEF " } });
    expect(sent[0]).toMatchObject({ staffContact: { slackUserId: "U01ABCDEF" } });
    expect(r).toMatchObject({ ok: true, data: { contactName: "New Hire", contactActive: true } });
    expect((await add({ email: "b@msp.example", name: "B", staffContact: {} })).ok).toBe(true);
    expect(sent[1]).toMatchObject({ staffContact: {} });
  });
  it("absent and false: no staffContact goes to the API", async () => {
    await add({});
    await add({ email: "c@msp.example", name: "C", staffContact: false });
    for (const s of sent) expect(Object.keys(s as object)).not.toContain("staffContact");
  });
  it("refused before the API: a portal user with staffContact, other keys inside it, a bad Slack id", async () => {
    expect(await add({ kind: "CUSTOMER", role: undefined, customerId: "cus_daon", email: "p@client.example.com", staffContact: {} })).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(await add({ staffContact: { email: "x@y.example" } })).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(await add({ staffContact: { slackUserId: "bob" } })).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(sent).toEqual([]);
  });
  it("operator and no session: refused before the API", async () => {
    state.sub = "usr-minjae"; expect((await add({ staffContact: {} })).ok).toBe(false);
    state.sub = null; expect((await add({ staffContact: {} })).ok).toBe(false);
    expect(sent).toEqual([]);
  });
  it("409 on a staff member's e-mail: the code and the field email reach the screen; no user was made; no address in the answer", async () => {
    const before = store.users.rows.length;
    const r = await add({ email: "jiwoo.han@msp.example", name: "Jiwoo Han", staffContact: {} });
    expect(r).toMatchObject({ ok: false, code: "ALREADY_EXISTS" });
    expect(r.details?.fields?.map((f) => f.field)).toEqual(["email"]);
    expect(store.users.rows.length).toBe(before);
    expect(JSON.stringify(r)).not.toMatch(/@/);
  });
});
