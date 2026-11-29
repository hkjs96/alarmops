/**
 * Server actions of the cover and swap requests (API-CONTRACT §8.3 `/rotations/{id}/overrides…`, D-41 exception): session first, then the
 * role (OPERATOR; the API decides who is a party), then the input, and only then the API. A refusal here never touches the API.
 *
 * Assumed names: `./actions` exports requestOverride(rotationId, body), acceptOverride(rotationId, overrideId), declineOverride(rotationId,
 * overrideId, note?); the API client has requestOverride(rotationId, body), acceptOverride(rotationId, overrideId), declineOverride(rotationId,
 * overrideId, body). Bad input answers code INVALID_INPUT. Limits from the contract: reason and note at most 500 characters, no control
 * characters; the body has no `fromContactId` and no unknown key.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const S = vi.hoisted(() => ({ session: true, role: "OPERATOR" as string, calls: [] as { name: string; args: unknown[] }[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  requireSession: async () => {
    if (!S.session) throw Object.assign(new Error("Sign in required."), { code: "UNAUTHORIZED" });
    return { sub: "usr-x", email: "", name: "", exp: 0, token: "t" };
  },
}));
vi.mock("@/lib/api", () => ({
  getApi: async () => new Proxy({}, {
    get: (_t, name: string) => name === "then" ? undefined : (...args: unknown[]) => {
      S.calls.push({ name, args });
      if (name === "me") return Promise.resolve({ id: "u", name: "U", email: "u@x", role: S.role, kind: "INTERNAL", contactId: "ct_haeun" });
      return Promise.resolve({ id: "ov_1", status: "PENDING" });
    },
  }),
}));

import * as actions from "./actions";

type Res = { ok: boolean; code?: string; details?: unknown };
// the actions do not exist yet: typed here by the assumed signatures, so a missing export fails the tests, not the type check
const { requestOverride, acceptOverride, declineOverride } = actions as unknown as {
  requestOverride: (rotationId: string, input: unknown) => Promise<Res>;
  acceptOverride: (rotationId: string, overrideId: string) => Promise<Res>;
  declineOverride: (rotationId: string, overrideId: string, note?: string) => Promise<Res>;
};
const writes = () => S.calls.filter((c) => c.name !== "me");
const GOOD = { kind: "COVER", startAt: "2026-11-11T00:00:00.000Z", endAt: "2026-11-12T00:00:00.000Z", toContactId: "ct_junho", reason: "Dentist" };
const ALL: Record<string, (input?: unknown) => Promise<Res>> = {
  request: (input: unknown = GOOD) => requestOverride("rot_night", input),
  accept: () => acceptOverride("rot_night", "ov_1"),
  decline: () => declineOverride("rot_night", "ov_1", "Sorry"),
};
beforeEach(() => { S.session = true; S.role = "OPERATOR"; S.calls = []; });

describe("who may ask", () => {
  it.each(Object.keys(ALL))("%s without a session: the API is not called at all", async (k) => {
    S.session = false;
    expect(await ALL[k]!()).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    expect(S.calls).toEqual([]);
  });

  it.each(Object.keys(ALL))("%s as a VIEWER: refused at OPERATOR, no write reaches the API", async (k) => {
    S.role = "VIEWER";
    expect(await ALL[k]!()).toMatchObject({ ok: false, code: "ROLE_REQUIRED", details: { role: "OPERATOR" } });
    expect(writes()).toEqual([]);
  });

  it("an OPERATOR is let through (the API checks who is a party): the call reaches it once, with the rotation and the body", async () => {
    expect(await ALL.request!()).toMatchObject({ ok: true });
    expect(writes()).toHaveLength(1);
    expect(writes()[0]!.name).toBe("requestOverride");
    expect(writes()[0]!.args[0]).toBe("rot_night");
    expect(writes()[0]!.args[1]).toEqual(GOOD);
  });
});

describe("input is checked before the API", () => {
  const bad: [string, unknown][] = [
    ["an unknown key", { ...GOOD, surprise: 1 }],
    ["fromContactId", { ...GOOD, fromContactId: "ct_haeun" }],
    ["a reason of 501 characters", { ...GOOD, reason: "x".repeat(501) }],
    ["a control character in the reason", { ...GOOD, reason: "Den\u0007tist" }],
    ["a NUL in the reason", { ...GOOD, reason: "a\u0000b" }],
    ["no body", undefined],
    ["an array", [GOOD]],
    ["a kind that is neither COVER nor SWAP", { ...GOOD, kind: "GIVE" }],
    ["a person id with a slash", { ...GOOD, toContactId: "ct/junho" }],
  ];
  it.each(bad)("request with %s: refused, the API is not called", async (_n, input) => {
    expect(await requestOverride("rot_night", input)).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(writes()).toEqual([]);
  });
  it("a reason of exactly 500 characters is sent", async () => {
    expect(await requestOverride("rot_night", { ...GOOD, reason: "x".repeat(500) })).toMatchObject({ ok: true });
    expect(writes()).toHaveLength(1);
  });
  it("accept and decline: an id that is not an id, and a note over 500 or with a control character, never reach the API", async () => {
    for (const r of [
      await acceptOverride("rot night", "ov_1"), await acceptOverride("rot_night", "../x"), await declineOverride("rot_night", "ov_1", "x".repeat(501)),
      await declineOverride("rot_night", "ov_1", "a\u0007b"), await declineOverride("rot_night", "", "ok"),
    ]) expect(r).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(writes()).toEqual([]);
  });
});
