/**
 * markStaffEmailVerified (People server action, #282): session, then ADMIN, then input, then POST /contacts/{id}/verify { channel: "EMAIL", method: "manual", note? }.
 * The mock API answers as the session's user. Answer { verified: true } only; nothing carries an e-mail address.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConsoleApi } from "@/lib/api/client";
import { MOCK_USERS, createMockApi, createStore, type MockUser } from "@/lib/api/mock/mock-api";

const h = vi.hoisted(() => ({ sub: "usr-haeun" as string | null, api: null as unknown, apiCalls: [] as unknown[][] }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  requireSession: async () => {
    if (!h.sub) throw Object.assign(new Error("Sign in required."), { code: "UNAUTHORIZED" });
    return { sub: h.sub, email: "", name: "", exp: 0, token: "t" };
  },
}));
vi.mock("@/lib/api", () => ({ getApi: async () => (h.api as (sub: string) => ConsoleApi)(h.sub!) }));

import { markStaffEmailVerified } from "./actions";

describe("markStaffEmailVerified (server action)", () => {
  type R = { ok: boolean; code?: string; data?: Record<string, unknown> };
  const run = (id: string, note?: string) => (markStaffEmailVerified as unknown as (i: string, n?: string) => Promise<R>)(id, note);
  beforeEach(() => {
    h.sub = "usr-haeun"; h.apiCalls = [];
    const store = createStore();
    h.api = (sub: string) => {
      const api = createMockApi(store, undefined, (MOCK_USERS[sub] ?? MOCK_USERS["usr-haeun"]) as MockUser) as unknown as Record<string, (...a: unknown[]) => unknown>;
      const real = api.verifyContact!.bind(api);
      api.verifyContact = (...a: unknown[]) => { h.apiCalls.push(a); return real(...a); };
      return api as unknown as ConsoleApi;
    };
  });
  it("sends channel EMAIL, method manual and the trimmed note; answers { verified: true } only; the staff row is then Verified", async () => {
    const r = await run("ct_jiwoo", "  Asked in person ");
    expect(r).toMatchObject({ ok: true, data: { verified: true } });
    expect(Object.keys(r.data!).sort()).toEqual(["verified"]);
    expect(h.apiCalls[0]).toEqual(["ct_jiwoo", { channel: "EMAIL", method: "manual", note: "Asked in person" }]);
    const list = await (h.api as (s: string) => ConsoleApi)("usr-haeun").listContacts({ kind: "INTERNAL" } as never);
    expect(list.items.find((c) => c.id === "ct_jiwoo")!.channels.EMAIL.status).toBe("VERIFIED");
  });
  it("no note is allowed and none is sent", async () => {
    expect((await run("ct_jiwoo")).ok).toBe(true);
    expect(h.apiCalls[0]).toEqual(["ct_jiwoo", { channel: "EMAIL", method: "manual" }]);
  });
  it("operator, viewer and no session are refused before the API is touched", async () => {
    h.sub = "usr-minjae"; expect((await run("ct_jiwoo")).ok).toBe(false);
    h.sub = "usr-sora"; expect((await run("ct_jiwoo")).ok).toBe(false);
    h.sub = null; expect((await run("ct_jiwoo")).ok).toBe(false);
    expect(h.apiCalls).toEqual([]);
  });
  it("a bad id, a note over 300 characters or a hidden character is refused before the API", async () => {
    expect((await run("bad id")).ok).toBe(false);
    expect((await run("ct_jiwoo", "x".repeat(301))).ok).toBe(false);
    expect((await run("ct_jiwoo", "ok‮note")).ok).toBe(false);
    expect(h.apiCalls).toEqual([]);
  });
  it("nothing in the answer is an e-mail address", async () => {
    expect(JSON.stringify(await run("ct_jiwoo"))).not.toMatch(/@/);
    expect(JSON.stringify(await run("ct_nobody"))).not.toMatch(/@/);
  });
});
