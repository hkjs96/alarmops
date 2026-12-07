/**
 * createStaffContactForUser (POST /users/{id}/staff-contact): ADMIN only, refused before the API is touched for everybody else, input checked
 * before the API, the contract's refusals come back as codes, and nothing carries an e-mail address. The mock API answers as the session's user.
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

import { createStaffContactForUser } from "@/app/settings/users/actions";

let calls: string[] = [];
let store: ReturnType<typeof createStore>;
const as = (who: "admin" | "operator" | "nobody") => { state.sub = { admin: "usr-haeun", operator: "usr-minjae", nobody: null }[who]; };

beforeEach(() => {
  calls = [];
  store = createStore();
  state.api = (sub: string) => {
    const api = createMockApi(store, undefined, (MOCK_USERS[sub] ?? MOCK_USERS["usr-haeun"]) as MockUser) as unknown as Record<string, (...a: unknown[]) => unknown>;
    const real = api.createUserStaffContact!.bind(api);
    api.createUserStaffContact = (...a: unknown[]) => { calls.push("createUserStaffContact"); return real(...a); };
    return api as unknown as ConsoleApi;
  };
  as("admin");
});

type R = { ok: boolean; code?: string; data?: { contactId: string; emailVerified: boolean } };
const make = (id: string, input?: unknown) => (createStaffContactForUser as unknown as (i: string, b?: unknown) => Promise<R>)(id, input);

describe("create a staff member from a login", () => {
  it("an admin creates and links; the answer is the contact id and the verified flag only", async () => {
    const r = await make("usr_nolink_op", {});
    expect(r.ok).toBe(true);
    expect(Object.keys(r.data!).sort()).toEqual(["contactId", "emailVerified"]);
    expect(store.users.rows.find((u) => u.id === "usr_nolink_op")!.contactId).toBe(r.data!.contactId);
  });
  it("a lower role and no session are refused before the API is touched", async () => {
    as("operator"); expect((await make("usr_nolink_op", {})).ok).toBe(false);
    as("nobody"); expect((await make("usr_nolink_op", {})).ok).toBe(false);
    expect(calls).toEqual([]);
  });
  it("a bad id, a bad Slack id or an extra key is refused before the API; a Slack id is trimmed", async () => {
    expect((await make("bad id", {})).ok).toBe(false);
    expect((await make("usr_nolink_op", { slackUserId: "bob" })).ok).toBe(false);
    expect((await make("usr_nolink_op", { slackUserId: "U01ABCDEF", email: "x@y.example" })).ok).toBe(false);
    expect(calls).toEqual([]);
    expect((await make("usr_nolink_op", { slackUserId: "  U01ABCDEF " })).ok).toBe(true);
  });
  it("API refusals come back as codes; nothing carries an e-mail address", async () => {
    await make("usr_nolink_op", {});
    const again = await make("usr_nolink_op", {});
    expect(again).toMatchObject({ ok: false, code: "ALREADY_LINKED" });
    expect(JSON.stringify(again)).not.toMatch(/@/);
    expect(await make("usr_dana", {})).toMatchObject({ ok: false, code: "USER_INACTIVE" });
    expect(await make("usr_haeun", {})).toMatchObject({ ok: false, code: "FORBIDDEN" });
  });
});
