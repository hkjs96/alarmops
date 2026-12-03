/**
 * Settings › Integrations › MSP Slack channels (#39) actions: ADMIN only and refused before the API is touched for everybody else,
 * input checked before the API, and the contract's refusals come back as plain failures. The mock API answers as the session's user.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConsoleApi } from "@/lib/api/client";
import { MOCK_USERS, createMockApi, createStore, type MockUser } from "@/lib/api/mock/mock-api";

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

import { addMspChannel, sendMspChannelTest, updateMspChannel } from "./actions";

let calls: string[] = [];
let store: ReturnType<typeof createStore>;
const as = (who: "admin" | "operator" | "viewer" | "portal" | "nobody") => { state.sub = { admin: "usr-haeun", operator: "usr-minjae", viewer: "usr-sora", portal: "usr-portal", nobody: null }[who]; };
const WRITES = ["createMspChannel", "patchMspChannel", "testMspChannel"];

beforeEach(() => {
  calls = [];
  store = createStore();
  state.api = (sub: string) => {
    const api = createMockApi(store, undefined, (MOCK_USERS[sub] ?? MOCK_USERS["usr-haeun"]) as MockUser) as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const m of [...WRITES, "listMspChannels"]) { const real = api[m]!.bind(api); api[m] = (...a: unknown[]) => { calls.push(m); return real(...a); }; }
    return api as unknown as ConsoleApi;
  };
  as("admin");
});

describe("who may write", () => {
  const need = { ok: false, code: "ROLE_REQUIRED", message: "This action needs the ADMIN role.", requestId: "", details: { role: "ADMIN" } };
  it.each(["operator", "viewer"] as const)("a %s session is refused before the API is touched", async (who) => {
    as(who);
    expect(await addMspChannel("C0123ABCDEF")).toEqual(need);
    expect(await updateMspChannel("x", { enabled: false })).toEqual(need);
    expect(await sendMspChannelTest("x")).toEqual(need);
    expect(await addMspChannel("not an id")).toEqual(need); // role first
    expect(calls).toEqual([]);
  });
  it("a portal user is read-only", async () => {
    as("portal");
    expect(await addMspChannel("C0123ABCDEF")).toMatchObject({ ok: false, code: "READ_ONLY" });
    expect(calls).toEqual([]);
  });
  it("no session", async () => {
    as("nobody");
    expect(await addMspChannel("C0123ABCDEF")).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
  });
});

describe("input is checked before the API", () => {
  it("a bad channel ID, a bad id, an empty or odd patch never reach the API", async () => {
    expect(await addMspChannel("#general")).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(await updateMspChannel("bad id!", { enabled: true })).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(await updateMspChannel("x", {})).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(await updateMspChannel("x", { enabled: "yes" } as never)).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(await updateMspChannel("x", { kind: "EMAIL" } as never)).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(await sendMspChannelTest("bad id!")).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(calls).toEqual([]);
  });
  it("the ID is trimmed", async () => {
    const r = await addMspChannel("  C0123ZZZZZ  ");
    expect(r).toMatchObject({ ok: true, data: { slackChannelId: "C0123ZZZZZ", enabled: false, verifiedAt: null } });
  });
});

describe("the flow and the contract's refusals", () => {
  it("add → enable is refused NOT_VERIFIED → test → enable", async () => {
    const added = await addMspChannel("C0123ZZZZZ");
    if (!added.ok) throw new Error("add failed");
    const id = added.data.id;
    expect(await updateMspChannel(id, { enabled: true })).toMatchObject({ ok: false, code: "NOT_VERIFIED" });
    expect(await sendMspChannelTest(id)).toMatchObject({ ok: true, data: { ok: true } });
    expect(await updateMspChannel(id, { enabled: true })).toMatchObject({ ok: true, data: { enabled: true } });
  });
  it("a test sent twice within a minute: 429 with the seconds to wait crossing to the page", async () => {
    const added = await addMspChannel("C0123ZZZZZ");
    if (!added.ok) throw new Error("add failed");
    await sendMspChannelTest(added.data.id);
    const r = await sendMspChannelTest(added.data.id);
    expect(r).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    expect((r as { details?: { retryAfterSec?: number } }).details?.retryAfterSec).toBeGreaterThan(0);
  });
  it("a duplicate is ALREADY_EXISTS", async () => {
    expect(await addMspChannel("C0123ZZZZZ")).toMatchObject({ ok: true });
    expect(await addMspChannel("C0123ZZZZZ")).toMatchObject({ ok: false, code: "ALREADY_EXISTS" });
  });
});
