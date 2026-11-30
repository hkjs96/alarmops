/**
 * People › Add staff (addStaffContact) and Settings › Users › Link (linkUserContact) server actions (API-CONTRACT §8.4 POST /contacts kind INTERNAL,
 * PATCH /users/{id} { contactId }, D-41, D-55). Session first, then the role (ADMIN), then the input, then the API. Expected values come from the
 * contract: the body the API gets, the order of the checks, and the one `fields` list a failure may carry, each field from the action's own allow-list.
 *
 * Assumed names: addStaffContact({ name, email, phone, slackUserId }) in app/people/actions.ts, linkUserContact(userId, contactId | null) in
 * app/settings/users/actions.ts, both answering ActionResult.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/client";

const state = vi.hoisted(() => ({
  session: true as boolean,
  me: { id: "usr_haeun", name: "Haeun Kim", email: "", role: "ADMIN", kind: "INTERNAL" } as Record<string, unknown>,
  calls: [] as { method: string; args: unknown[] }[],
  failWith: null as unknown,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  requireSession: async () => {
    if (!state.session) throw Object.assign(new Error("Sign in required."), { code: "UNAUTHORIZED" });
    return { sub: "usr-haeun", email: "", name: "", exp: 0, token: "t" };
  },
}));
vi.mock("@/lib/api", () => ({
  getApi: async () => ({
    me: async () => state.me,
    createContact: async (...args: unknown[]) => { state.calls.push({ method: "createContact", args }); if (state.failWith) throw state.failWith; return { id: "ct_new", name: "New" }; },
    patchUser: async (...args: unknown[]) => { state.calls.push({ method: "patchUser", args }); if (state.failWith) throw state.failWith; return { id: "usr_sora", contactId: "ct_jiwoo" }; },
  }),
}));

import { addStaffContact } from "@/app/people/actions";
import { linkUserContact } from "@/app/settings/users/actions";

const asRole = (role: "ADMIN" | "OPERATOR" | "VIEWER") => { state.me = { ...state.me, role }; };
const apiFailure = (fields: { field: string; message: string }[]) =>
  new ApiError(400, "VALIDATION_FAILED", "Validation failed.", "req_1", { field: "secret", role: "ADMIN", existingCustomerId: "cus_x", status: "ACCEPTED", fields });
const add = (o: Record<string, string> = {}) => (addStaffContact as unknown as (i: unknown) => Promise<{ ok: boolean; code?: string; details?: Record<string, unknown> }>)({ name: "Taewoo Kang", email: "", phone: "010-1234-5678", slackUserId: "", ...o });
const linkTo = (contactId: string | null) => (linkUserContact as unknown as (u: string, c: string | null) => Promise<{ ok: boolean; code?: string; details?: Record<string, unknown> }>)("usr_sora", contactId);

beforeEach(() => {
  state.session = true;
  state.me = { id: "usr_haeun", name: "Haeun Kim", email: "", role: "ADMIN", kind: "INTERNAL" };
  state.calls = [];
  state.failWith = null;
});

describe("addStaffContact: the body the API gets", () => {
  it("email '' and phone '010-1234-5678': no email key, kind INTERNAL, no customerId key", async () => {
    const r = await add();
    expect(r.ok).toBe(true);
    expect(state.calls).toHaveLength(1);
    const body = state.calls[0]!.args[0] as Record<string, unknown>;
    expect(Object.keys(body)).not.toContain("email");
    expect(Object.keys(body)).not.toContain("customerId");
    expect(body.kind).toBe("INTERNAL");
    expect(body.name).toBe("Taewoo Kang");
    expect(body.phone).toBe("010-1234-5678");
  });
});

describe("addStaffContact and linkUserContact: who may call", () => {
  it.each(["OPERATOR", "VIEWER"] as const)("a %s session: ROLE_REQUIRED and the API is not asked to write", async (role) => {
    asRole(role);
    expect(await add()).toMatchObject({ ok: false, code: "ROLE_REQUIRED" });
    expect(await linkTo("ct_jiwoo")).toMatchObject({ ok: false, code: "ROLE_REQUIRED" });
    expect(await linkTo(null)).toMatchObject({ ok: false, code: "ROLE_REQUIRED" });
    expect(state.calls).toEqual([]);
  });
  it("the role is checked before the input: a bad body gets the same ROLE_REQUIRED", async () => {
    asRole("OPERATOR");
    expect(await add({ name: "", phone: "x" })).toMatchObject({ ok: false, code: "ROLE_REQUIRED" });
    expect(await (linkUserContact as unknown as (u: string, c: unknown) => Promise<unknown>)("not an id", 5)).toMatchObject({ ok: false, code: "ROLE_REQUIRED" });
    expect(state.calls).toEqual([]);
  });
  it("without a session: UNAUTHORIZED, before the role is looked at", async () => {
    state.session = false;
    asRole("VIEWER");
    expect(await add()).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    expect(await linkTo("ct_jiwoo")).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    expect(state.calls).toEqual([]);
  });
  it("an ADMIN link reaches the API as { contactId } alone, and an unlink as { contactId: null }", async () => {
    expect((await linkTo("ct_jiwoo")).ok).toBe(true);
    expect((await linkTo(null)).ok).toBe(true);
    expect(state.calls.map((c) => c.args)).toEqual([["usr_sora", { contactId: "ct_jiwoo" }], ["usr_sora", { contactId: null }]]);
  });
});

describe("a failure carries one thing in details: fields, each from the action's allow-list", () => {
  it("addStaffContact: only name, email, phone, slackUserId survive; the other keys of the API's details are dropped", async () => {
    state.failWith = apiFailure([
      { field: "email", message: "email is not valid." }, { field: "customerId", message: "No." }, { field: "kind", message: "No." },
      { field: "phone", message: "phone is not valid." }, { field: "slackUserId", message: "Taken." }, { field: "name", message: "Name needed." },
    ]);
    const r = await add();
    expect(r.ok).toBe(false);
    expect(Object.keys(r.details ?? {})).toEqual(["fields"]);
    const fields = (r.details!.fields as { field: string }[]).map((f) => f.field);
    expect(fields.sort()).toEqual(["email", "name", "phone", "slackUserId"]);
  });
  it("addStaffContact: an error whose fields are all outside the list leaves no fields entry that names them", async () => {
    state.failWith = apiFailure([{ field: "customerId", message: "No." }, { field: "../../etc", message: "No." }]);
    const r = await add();
    expect(r.ok).toBe(false);
    expect(Object.keys(r.details ?? {}).filter((k) => k !== "fields")).toEqual([]);
    expect(JSON.stringify(r.details ?? {})).not.toMatch(/customerId|etc/);
  });
  it("linkUserContact: only contactId survives", async () => {
    state.failWith = apiFailure([{ field: "role", message: "No." }, { field: "contactId", message: "This contact cannot be linked." }, { field: "email", message: "No." }]);
    const r = await linkTo("ct_nobody");
    expect(r.ok).toBe(false);
    expect(Object.keys(r.details ?? {})).toEqual(["fields"]);
    expect((r.details!.fields as { field: string; message: string }[])).toEqual([{ field: "contactId", message: "This contact cannot be linked." }]);
  });
  it("an API error without fields has no details at all (not even the API's own keys)", async () => {
    state.failWith = new ApiError(409, "ALREADY_EXISTS", "This contact is linked to another user.", "req_2", { field: "contactId", role: "ADMIN", existingCustomerId: "cus_x" });
    const r = await linkTo("ct_jiwoo");
    expect(r).toMatchObject({ ok: false, code: "ALREADY_EXISTS" });
    expect(Object.keys(r.details ?? {}).filter((k) => k !== "fields")).toEqual([]);
  });
});

describe("addStaffContact: lengths and control characters are refused before the API (security review)", () => {
  const refusedOn = async (o: Record<string, string>, field: string) => {
    const r = await add(o);
    expect(r).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(((r.details?.fields ?? []) as { field: string }[]).map((f) => f.field), JSON.stringify(r)).toContain(field);
    expect(state.calls).toEqual([]);
  };
  const email254 = `${"a".repeat(242)}@msp.example`; // 254 characters
  it.each([
    ["email of 255 characters", { email: `a${email254}` }, "email"],
    ["phone of 33 characters", { phone: `010-${"1".repeat(29)}` }, "phone"],
    ["slackUserId of 33 characters", { slackUserId: `U${"A".repeat(32)}` }, "slackUserId"],
    ["email with a control character", { email: "tae\u0007woo@msp.example" }, "email"],
    ["email with a line break inside", { email: "taewoo@msp.example\nBcc: x@evil.example" }, "email"],
    ["phone with a control character", { phone: "010-1234\u0000-5678" }, "phone"],
    ["phone with DEL", { phone: "010-1234-\u007f5678" }, "phone"],
    ["slackUserId with a control character", { slackUserId: "U0AB\u001bCD" }, "slackUserId"],
    ["slackUserId with a tab inside", { slackUserId: "U0AB\tCD" }, "slackUserId"],
  ] as const)("%s: 400 VALIDATION_FAILED on that field, the API is not called", async (_n, o, field) => {
    await refusedOn(o as Record<string, string>, field);
  });
  it("at the limits (email 254, phone 32, slackUserId 32 characters): the API is called", async () => {
    expect(email254).toHaveLength(254);
    const phone32 = `010-${"1".repeat(28)}`;
    const slack32 = `U${"A".repeat(31)}`;
    expect([phone32.length, slack32.length]).toEqual([32, 32]);
    const r = await add({ email: email254, phone: phone32, slackUserId: slack32 });
    expect(r.ok).toBe(true);
    expect(state.calls).toHaveLength(1);
  });
});
