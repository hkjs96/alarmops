/**
 * findStaffInSlack (People server action, #398): session first, then ADMIN with all customers, then the input (a contact id), then
 * POST /staff/{id}/slack-lookup (ConsoleApi.slackLookupStaff). The answer holds `result` and `reason` and nothing else (no Slack id, no e-mail, no profile).
 * Assumed: `findStaffInSlack(contactId: string): Promise<ActionResult<{ result: "LINKED" | "NOT_LINKED"; reason: string | null }>>` in ./actions; the mock API's
 * `slackLookupStaff(id)` answers (see lib/api/mock/slack-lookup-mock.test.ts). Expected from API-CONTRACT: a narrowed ADMIN is 403 FORBIDDEN, OPERATOR and VIEWER 403 ROLE_REQUIRED.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConsoleApi } from "@/lib/api/client";
import { ApiError } from "@/lib/api/client";
import { MOCK_USERS, createMockApi, createStore, type MockUser } from "@/lib/api/mock/mock-api";

const h = vi.hoisted(() => ({ sub: "usr-haeun" as string | null, api: null as unknown, calls: [] as unknown[][], fail: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  requireSession: async () => {
    if (!h.sub) throw Object.assign(new Error("Sign in required."), { code: "UNAUTHORIZED" });
    return { sub: h.sub, email: "", name: "", exp: 0, token: "t" };
  },
}));
vi.mock("@/lib/api", () => ({ getApi: async () => (h.api as (sub: string) => ConsoleApi)(h.sub!) }));

import { findStaffInSlack } from "./actions";

type R = { ok: boolean; code?: string; data?: Record<string, unknown> };
const run = (id: unknown) => (findStaffInSlack as unknown as (i: unknown) => Promise<R>)(id);

describe("findStaffInSlack (server action)", () => {
  beforeEach(() => {
    h.sub = "usr-haeun"; h.calls = []; h.fail = null;
    const store = createStore();
    h.api = (sub: string) => {
      const api = createMockApi(store, undefined, (MOCK_USERS[sub] ?? MOCK_USERS["usr-haeun"]) as MockUser) as unknown as Record<string, (...a: unknown[]) => unknown>;
      const real = api.slackLookupStaff!.bind(api);
      api.slackLookupStaff = (...a: unknown[]) => { h.calls.push(a); if (h.fail) throw h.fail; return real(...a); };
      return api as unknown as ConsoleApi;
    };
  });

  it("an ADMIN with all customers: the API is asked once with the contact id only; the answer is { result, reason } and nothing else", async () => {
    const r = await run("ct_eunji");
    expect(r.ok).toBe(true);
    expect(h.calls).toEqual([["ct_eunji"]]);
    expect(Object.keys(r.data!).sort()).toEqual(["reason", "result"]);
    expect(["LINKED", "NOT_LINKED"]).toContain(r.data!.result);
    expect(r.data!.reason === null || typeof r.data!.reason === "string").toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/@|U0FX|slackUserId/);
  });
  it("a NOT_LINKED answer keeps its reason code and drops anything else the API said", async () => {
    h.fail = null;
    const store = createStore();
    h.api = () => ({ ...(createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!) as object), slackLookupStaff: async () => ({ result: "NOT_LINKED", reason: "users_not_found", slackUserId: "U0123456789", email: "x@example.test" }) });
    const r = await run("ct_eunji");
    expect(r).toEqual({ ok: true, data: { result: "NOT_LINKED", reason: "users_not_found" } });
  });
  it("no session, an OPERATOR, a VIEWER: refused before the API is touched", async () => {
    h.sub = null; expect((await run("ct_eunji")).ok).toBe(false);
    h.sub = "usr-minjae"; expect((await run("ct_eunji")).ok).toBe(false);
    h.sub = "usr-sora"; expect((await run("ct_eunji")).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });
  it("an ADMIN whose range is narrowed: refused (FORBIDDEN) before the lookup is sent", async () => {
    h.sub = "usr-narrow-admin";
    const r = await run("ct_eunji");
    expect(r).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(h.calls).toEqual([]);
  });
  it("a bad id (empty, spaces, a path, not a string) is refused before the API", async () => {
    for (const bad of ["", "bad id", "a/b", "../x", "x".repeat(200), 42, null, undefined, {}]) expect((await run(bad)).ok, String(bad)).toBe(false);
    expect(h.calls).toEqual([]);
  });
  it("API refusals reach the page with their codes (BUSY, RATE_LIMITED with the seconds, NOT_CONFIGURED)", async () => {
    h.fail = new ApiError(503, "BUSY", "busy", "r1", { retryAfterSec: 1 });
    expect(await run("ct_eunji")).toMatchObject({ ok: false, code: "BUSY" });
    h.fail = new ApiError(429, "RATE_LIMITED", "wait", "r2", { retryAfterSec: 45 });
    expect(await run("ct_eunji")).toMatchObject({ ok: false, code: "RATE_LIMITED", details: { retryAfterSec: 45 } });
    h.fail = new ApiError(503, "NOT_CONFIGURED", "no", "r3");
    expect(await run("ct_eunji")).toMatchObject({ ok: false, code: "NOT_CONFIGURED" });
  });
});
