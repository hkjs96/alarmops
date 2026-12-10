/**
 * People › edit a staff contact and mark Slack verified (#306): server actions updateStaffContact and markStaffSlackVerified.
 * Order: session, then ADMIN (requireRole), then a probe that the caller has all customers (GET /users: 403 FORBIDDEN = a narrow ADMIN), then the input,
 * then PATCH /contacts/{id} (API-CONTRACT §8.4 "구현 메모 #62") or POST /contacts/{id}/verify. The mock API answers as the session's user.
 *
 * Assumed names: updateStaffContact(contactId, { name?, email?, phone?, slackUserId?, remove?: ("email"|"phone"|"slackUserId")[] }) answering
 * ActionResult<{ verificationReset: ContactChannelKey[] }>; markStaffSlackVerified(contactId, note?) answering ActionResult<{ verified: true }>, both in ./actions;
 * ConsoleApi.updateContact(id, body) (null = clear a channel) and the probe ConsoleApi.listUsers. Fixture people: see people-staff-edit-mock.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ConsoleApi } from "@/lib/api/client";
import { MOCK_USERS, createMockApi, createStore, type MockUser } from "@/lib/api/mock/mock-api";

const h = vi.hoisted(() => ({
  sub: "usr-haeun" as string | null, api: null as unknown,
  updates: [] as unknown[][], verifies: [] as unknown[][], listUsersFails: null as unknown,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  requireSession: async () => {
    if (!h.sub) throw Object.assign(new Error("Sign in required."), { code: "UNAUTHORIZED" });
    return { sub: h.sub, email: "", name: "", exp: 0, token: "t" };
  },
}));
vi.mock("@/lib/api", () => ({ getApi: async () => (h.api as (sub: string) => ConsoleApi)(h.sub!) }));

import { markStaffSlackVerified, updateStaffContact } from "./actions";

type R = { ok: boolean; code?: string; message?: string; details?: { fields?: { field: string; message: string }[] }; data?: Record<string, unknown> };
const update = (id: string, input: Record<string, unknown>) => (updateStaffContact as unknown as (i: string, b: unknown) => Promise<R>)(id, input);
const markSlack = (id: string, note?: unknown) => (markStaffSlackVerified as unknown as (i: string, n?: unknown) => Promise<R>)(id, note);

type Store = ReturnType<typeof createStore>;
let store: Store;
const as = (sub: string) => (h.api as (s: string) => ConsoleApi)(sub);
const listOf = async () => (await (as("usr-haeun") as unknown as { listContacts(q: unknown): Promise<{ items: { id: string; hasSlack: boolean; emailMasked: string | null; phoneMasked: string | null; channels: Record<string, { status: string }> }[] }> }).listContacts({ kind: "INTERNAL" })).items;
const contact = async (id: string) => (await listOf()).find((c) => c.id === id)!;

beforeEach(() => {
  h.sub = "usr-haeun"; h.updates = []; h.verifies = []; h.listUsersFails = null;
  store = createStore();
  h.api = (sub: string) => {
    const api = createMockApi(store, undefined, (MOCK_USERS[sub] ?? MOCK_USERS["usr-haeun"]) as MockUser) as unknown as Record<string, (...a: unknown[]) => unknown>;
    const realUpdate = api.updateContact!.bind(api);
    api.updateContact = (...a: unknown[]) => { h.updates.push(a); return realUpdate(...a); };
    const realVerify = api.verifyContact!.bind(api);
    api.verifyContact = (...a: unknown[]) => { h.verifies.push(a); return realVerify(...a); };
    const realUsers = api.listUsers!.bind(api);
    api.listUsers = (...a: unknown[]) => { if (h.listUsersFails) return Promise.reject(h.listUsersFails); return realUsers(...a); };
    return api as unknown as ConsoleApi;
  };
});
afterEach(() => { vi.restoreAllMocks(); });

describe("updateStaffContact: the Slack id", () => {
  it("an admin with all customers sets Eunji's Slack id: updateContact once with the trimmed value; the answer lists SLACK as reset; then hasSlack and UNVERIFIED", async () => {
    const r = await update("ct_eunji", { slackUserId: " U0E2EEUNJI7 " });
    expect(h.updates).toEqual([["ct_eunji", { slackUserId: "U0E2EEUNJI7" }]]);
    expect(r).toEqual({ ok: true, data: { verificationReset: ["SLACK"] } });
    expect(Object.keys(r.data!)).toEqual(["verificationReset"]);
    const eunji = await contact("ct_eunji");
    expect(eunji.hasSlack).toBe(true);
    expect(eunji.channels.SLACK!.status).toBe("UNVERIFIED");
  });
  it("the same Slack id as now (Sora, verified): ok, and SLACK is not in verificationReset", async () => {
    const r = await update("ct_sora", { slackUserId: "U0FXSORA00" });
    expect(r.ok).toBe(true);
    expect((r.data!.verificationReset as string[])).not.toContain("SLACK");
    expect((await contact("ct_sora")).channels.SLACK!.status).toBe("VERIFIED");
  });
  it("remove e-mail goes to the API as email: null", async () => {
    const r = await update("ct_sora", { remove: ["email"] });
    expect(r.ok).toBe(true);
    expect(h.updates).toEqual([["ct_sora", { email: null }]]);
  });
});

describe("updateStaffContact: who may", () => {
  it("a narrow ADMIN: FORBIDDEN (not UNKNOWN), the API is not asked to change anything", async () => {
    h.sub = "usr-narrow-admin";
    const r = await update("ct_eunji", { slackUserId: "U0E2EEUNJI7" });
    expect([r.ok, r.code]).toEqual([false, "FORBIDDEN"]);
    expect(h.updates).toEqual([]);
  });
  it("OPERATOR and VIEWER: ROLE_REQUIRED; no session: UNAUTHORIZED; nothing reaches the API", async () => {
    h.sub = "usr-minjae"; expect((await update("ct_eunji", { slackUserId: "U0E2EEUNJI7" })).code).toBe("ROLE_REQUIRED");
    h.sub = "usr-sora"; expect((await update("ct_eunji", { slackUserId: "U0E2EEUNJI7" })).code).toBe("ROLE_REQUIRED");
    h.sub = null; expect((await update("ct_eunji", { slackUserId: "U0E2EEUNJI7" })).code).toBe("UNAUTHORIZED");
    expect(h.updates).toEqual([]);
  });
  it("GET /users answers 503 BUSY: the answer says BUSY (not FORBIDDEN) and nothing is changed", async () => {
    h.listUsersFails = new ApiError(503, "BUSY", "Busy, try again.", "req_x");
    const r = await update("ct_eunji", { slackUserId: "U0E2EEUNJI7" });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("BUSY");
    expect(r.code).not.toBe("FORBIDDEN");
    expect(h.updates).toEqual([]);
  });
});

describe("updateStaffContact: the input", () => {
  it("removing every channel of Sora: VALIDATION_FAILED on field email; her channels and masked values are as before", async () => {
    const before = await contact("ct_sora");
    const r = await update("ct_sora", { remove: ["email", "phone", "slackUserId"] });
    expect([r.ok, r.code]).toEqual([false, "VALIDATION_FAILED"]);
    expect(r.details!.fields![0]!.field).toBe("email");
    expect(await contact("ct_sora")).toEqual(before);
  });
  it("an unknown key, a value that is not a string, a new value with remove on the same field, nothing to change: INVALID_INPUT and the API is not called", async () => {
    const bad: Record<string, unknown>[] = [
      { foo: "x" }, { slackUserId: "U0E2EEUNJI7", role: "ADMIN" }, { phone: 5 }, { email: ["a@b.example"] }, { slackUserId: null },
      { email: "new@msp.example", remove: ["email"] }, { slackUserId: "U0E2EEUNJI7", remove: ["slackUserId"] },
      {}, { remove: [] }, { remove: ["name"] }, { remove: "email" },
    ];
    for (const b of bad) { const r = await update("ct_eunji", b); expect([JSON.stringify(b), r.code]).toEqual([JSON.stringify(b), "INVALID_INPUT"]); }
    expect(h.updates).toEqual([]);
  });
  it("too long or a control character: VALIDATION_FAILED on that field", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ email: `${"a".repeat(250)}@msp.example` }, "email"],
      [{ phone: "0".repeat(33) }, "phone"],
      [{ slackUserId: "U".repeat(33) }, "slackUserId"],
      [{ phone: "010-1234-\u0001567" }, "phone"],
      [{ email: "a\u0007@msp.example" }, "email"],
      [{ name: "N".repeat(81) }, "name"],
    ];
    for (const [b, field] of cases) {
      const r = await update("ct_eunji", b);
      expect([field, r.code]).toEqual([field, "VALIDATION_FAILED"]);
      expect(r.details!.fields!.map((f) => f.field)).toContain(field);
    }
  });
});

describe("markStaffSlackVerified", () => {
  const setSlack = async () => { expect((await update("ct_eunji", { slackUserId: "U0E2EEUNJI7" })).ok).toBe(true); };
  it("Eunji after her Slack id was put in: verifyContact(id, { channel SLACK, method manual, trimmed note }); the answer has only `verified`; then SLACK is VERIFIED", async () => {
    await setSlack();
    const r = await markSlack("ct_eunji", "  Confirmed in person ");
    expect(r).toMatchObject({ ok: true, data: { verified: true } });
    expect(Object.keys(r.data!)).toEqual(["verified"]);
    expect(h.verifies).toEqual([["ct_eunji", { channel: "SLACK", method: "manual", note: "Confirmed in person" }]]);
    expect((await contact("ct_eunji")).channels.SLACK!.status).toBe("VERIFIED");
  });
  it("a narrow ADMIN: FORBIDDEN and verifyContact is not called; OPERATOR and VIEWER: ROLE_REQUIRED", async () => {
    await setSlack();
    h.sub = "usr-narrow-admin"; expect((await markSlack("ct_eunji")).code).toBe("FORBIDDEN");
    h.sub = "usr-minjae"; expect((await markSlack("ct_eunji")).code).toBe("ROLE_REQUIRED");
    h.sub = "usr-sora"; expect((await markSlack("ct_eunji")).code).toBe("ROLE_REQUIRED");
    expect(h.verifies).toEqual([]);
    expect((await contact("ct_eunji")).channels.SLACK!.status).toBe("UNVERIFIED");
  });
  it("a person with no Slack id: VALIDATION_FAILED", async () => {
    const r = await markSlack("ct_eunji");
    expect([r.ok, r.code]).toEqual([false, "VALIDATION_FAILED"]);
  });
  it("a note of 301 characters: INVALID_INPUT, the API is not called", async () => {
    await setSlack();
    const r = await markSlack("ct_eunji", "x".repeat(301));
    expect([r.ok, r.code]).toEqual([false, "INVALID_INPUT"]);
    expect(h.verifies).toEqual([]);
  });
});

describe("what leaves the server on a failure (D-35)", () => {
  it("console.log, warn and error calls and every ActionFailure carry no input value and no original value", async () => {
    const spies = (["log", "warn", "error"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const out: unknown[] = [];
    const run = async (p: Promise<R>) => { out.push(await p); };
    await run(update("ct_eunji", { slackUserId: "U0FXDOHYUN" }));                       // 409: a value another person has
    await run(update("ct_eunji", { slackUserId: "U0FXSORA00", email: "sora@msp.example" })); // originals as input
    await run(update("ct_eunji", { slackUserId: "U0E2EEUNJI7", phone: "010-1234-\u0001567" }));
    await run(update("ct_eunji", { email: "new.person@msp.example", remove: ["email"] }));
    await run(update("ct_nobody", { slackUserId: "U0E2EEUNJI7", email: "new.person@msp.example" }));
    await run(update("ct_sora", { remove: ["email", "phone", "slackUserId"] }));
    await run(markSlack("ct_eunji", "x".repeat(301)));
    await run(markSlack("ct_eunji"));
    await run(markSlack("ct_nobody", "note"));
    h.sub = "usr-narrow-admin";
    await run(update("ct_sora", { slackUserId: "U0E2EEUNJI7", email: "new.person@msp.example" }));
    await run(markSlack("ct_sora"));
    h.listUsersFails = new ApiError(503, "BUSY", "Busy, try again.", "req_x");
    h.sub = "usr-haeun";
    await run(update("ct_eunji", { slackUserId: "U0E2EEUNJI7", email: "new.person@msp.example" }));
    const seen = JSON.stringify([out, spies.map((s) => s.mock.calls)]);
    for (const value of ["U0E2EEUNJI7", "new.person@msp.example", "U0FXSORA00", "sora@msp.example", "U0FXDOHYUN", "U0FXSORA01"]) expect(seen, value).not.toContain(value);
    for (const r of out as R[]) { expect(r.ok).toBe(false); expect(r.code).not.toBe("UNKNOWN"); }
  });
});
