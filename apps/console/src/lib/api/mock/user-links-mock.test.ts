/**
 * GET /user-contact-links in the mock, as API-CONTRACT 8.4 (#221) and the backend's checks state it: who may ask (404 / 403 ROLE_REQUIRED / 403 FORBIDDEN) before the filters (400),
 * limit default 50 / max 200, opaque base64url cursor, at desc + id desc, no contact values, and the rows PATCH /users/{id} { contactId } adds.
 *
 * Assumed names: ConsoleApi.listUserContactLinks(q), and a mock login `MOCK_USERS["usr-narrow-admin"]` = an ADMIN whose range is narrower than all customers
 * (the mock `adminAll` gives it 403 FORBIDDEN, not ROLE_REQUIRED). Fixture people: usr_nolink_op (Robin, linked to nobody), contacts ct_jiwoo, ct_eunji (staff without a login).
 */
import { describe, expect, it } from "vitest";
import { ApiError } from "../client";
import { MOCK_USERS, createMockApi, createStore } from "./mock-api";

interface Side { id: string; name: string | null }
interface Link { id: string; at: string; action: "LINK" | "UNLINK"; actor: { kind: "USER" | "SYSTEM"; id: string | null; name: string | null }; user: Side; before: Side | null; after: Side | null }
interface Page { items: Link[]; nextCursor: string | null }
type Store = ReturnType<typeof createStore>;
type Q = Record<string, string | number>;
type Api = { listUserContactLinks(q?: Q): Promise<Page>; patchUser(id: string, b: unknown): Promise<unknown> };

const as = (s: Store, who: string, clock?: () => number) => createMockApi(s, clock, MOCK_USERS[who]!) as unknown as Api;
const fail = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { if (e instanceof ApiError) return e; throw e; } };
const code = async (p: Promise<unknown>) => { const e = await fail(p); return e ? `${e.status} ${e.code}` : "ok"; };
const fieldOf = (e: ApiError | null) => (e?.details as { fields?: { field: string }[] } | undefined)?.fields?.[0]?.field;
async function all(api: Api, q: Q = {}, pageSize = 200): Promise<Link[]> {
  const out: Link[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 1000; i++) {
    const r: Page = await api.listUserContactLinks({ ...q, limit: pageSize, ...(cursor ? { cursor } : {}) });
    out.push(...r.items);
    cursor = r.nextCursor;
    if (cursor === null) return out;
  }
  throw new Error("cursor never ended");
}
/** n changes of Robin's link (link, unlink, link …), the clock advancing by `step` ms per change */
async function churn(s: Store, n: number, t0: number, step: number) {
  let t = t0;
  const api = as(s, "usr-haeun", () => t);
  for (let i = 0; i < n; i++) { await api.patchUser("usr_nolink_op", { contactId: i % 2 === 0 ? "ct_jiwoo" : null }); t += step; }
}

describe("who may ask, before the filters", () => {
  const BAD = { limit: "0", action: "foo", from: "yesterday", to: "x", cursor: "!!bad", userId: "a b" };
  it("a portal user: 404 NOT_FOUND, even with bad filters", async () => {
    for (const q of [{}, BAD]) expect(await code(as(createStore(), "usr-portal").listUserContactLinks(q))).toBe("404 NOT_FOUND");
  });
  it.each(["usr-sora", "usr-minjae"])("%s (VIEWER / OPERATOR): 403 ROLE_REQUIRED with details.role ADMIN, even with bad filters", async (who) => {
    for (const q of [{}, BAD]) {
      const e = await fail(as(createStore(), who).listUserContactLinks(q));
      expect([e?.status, e?.code, (e?.details as { role?: string })?.role]).toEqual([403, "ROLE_REQUIRED", "ADMIN"]);
    }
  });
  it("an ADMIN with a narrower range: 403 FORBIDDEN, even with bad filters", async () => {
    for (const q of [{}, BAD]) expect(await code(as(createStore(), "usr-narrow-admin").listUserContactLinks(q))).toBe("403 FORBIDDEN");
  });
  it("an all-customer ADMIN: 200", async () => {
    expect(await code(as(createStore(), "usr-haeun").listUserContactLinks({}))).toBe("ok");
  });
});

describe("400 VALIDATION_FAILED names the field", () => {
  it.each<[string, Q]>([
    ["limit", { limit: 0 }], ["limit", { limit: "-1" }], ["limit", { limit: "abc" }], ["limit", { limit: 10000 }],
    ["action", { action: "foo" }],
    ["userId", { userId: "usr op" }], ["userId", { userId: "usr/op" }],
    ["contactId", { contactId: "ct x" }], ["contactId", { contactId: "ct/x" }],
    ["actorUserId", { actorUserId: "usr x" }], ["actorUserId", { actorUserId: "../x" }],
    ["from", { from: "2026-11-09T12:00:00+09:00" }], ["from", { from: "2026-11-09T03:00:00Z" }], ["from", { from: "2026-02-30T00:00:00.000Z" }],
    ["to", { to: "2026-11-09T12:00:00+09:00" }], ["to", { to: "2026-11-09T03:00:00Z" }], ["to", { to: "2026-02-30T00:00:00.000Z" }],
    ["cursor", { cursor: "!!not-a-cursor" }], ["cursor", { cursor: Buffer.from("not json").toString("base64url") }],
  ])("%s: %j", async (field, q) => {
    const e = await fail(as(createStore(), "usr-haeun").listUserContactLinks(q));
    expect([e?.status, e?.code, fieldOf(e)]).toEqual([400, "VALIDATION_FAILED", field]);
  });
});

describe("an empty value is the same as no key", () => {
  it.each(["userId", "contactId", "actorUserId", "action", "limit", "cursor", "from", "to"])("%s=''", async (k) => {
    const s = createStore();
    const api = as(s, "usr-haeun");
    expect(await api.listUserContactLinks({ [k]: "" })).toEqual(await api.listUserContactLinks({}));
  });
});

describe("limit", () => {
  it("201 is not an error: at most 200 rows; none given: 50", async () => {
    const s = createStore();
    await churn(s, 215, Date.parse("2026-11-01T00:00:00.000Z"), 1000);
    const api = as(s, "usr-haeun");
    expect((await api.listUserContactLinks({ limit: 201 })).items).toHaveLength(200);
    expect((await api.listUserContactLinks({})).items).toHaveLength(50);
    expect((await api.listUserContactLinks({ limit: 3 })).items).toHaveLength(3);
  });
});

describe("paging", () => {
  it("nextCursor is base64url; pages follow at desc, id desc with no repeat and no gap; the last nextCursor is null", async () => {
    const s = createStore();
    const t0 = Date.parse("2026-11-01T00:00:00.000Z");
    await churn(s, 12, t0, 1000);
    await churn(s, 4, t0 + 100_000, 0); // four changes at one instant
    const api = as(s, "usr-haeun");
    const whole = await all(api, {}, 200);
    const first = await api.listUserContactLinks({ limit: 5 });
    expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    const paged = await all(api, {}, 5);
    expect(paged.map((i) => i.id)).toEqual(whole.map((i) => i.id));
    expect(new Set(paged.map((i) => i.id)).size).toBe(paged.length);
    for (let i = 1; i < whole.length; i++) {
      const [a, b] = [Date.parse(whole[i - 1]!.at), Date.parse(whole[i]!.at)];
      expect(a).toBeGreaterThanOrEqual(b);
      if (a === b) expect(whole[i - 1]!.id > whole[i]!.id).toBe(true); // plain string compare, as the backend contract test
    }
    expect((await api.listUserContactLinks({ limit: 200 })).nextCursor).toBeNull();
    const last = await (async () => { let c: string | null = null, r!: Page; do { r = await api.listUserContactLinks({ limit: 7, ...(c ? { cursor: c } : {}) }); c = r.nextCursor; } while (c); return r; })();
    expect(last.nextCursor).toBeNull();
  });
});

describe("what is in the rows", () => {
  it("the seed has a SYSTEM actor row, an UNLINK row (after null) and a replacing LINK row (before and after)", async () => {
    const items = await all(as(createStore(), "usr-haeun"));
    expect(items.some((i) => i.actor.kind === "SYSTEM" && i.actor.id === null && i.actor.name === null)).toBe(true);
    expect(items.some((i) => i.action === "UNLINK" && i.after === null)).toBe(true);
    expect(items.some((i) => i.action === "LINK" && i.before !== null && i.after !== null)).toBe(true);
    expect(items.every((i) => (i.action === "LINK" ? i.after !== null : i.after === null))).toBe(true);
  });
  it("no e-mail, phone number or Slack value anywhere in the answer", async () => {
    const text = JSON.stringify(await all(as(createStore(), "usr-haeun")));
    expect(text).not.toContain("@");
    expect(text).not.toMatch(/\b0\d{1,2}-\d{3,4}-\d{4}\b|\+\d{8,}|\b\d{9,}\b/);
    expect(text).not.toMatch(/slack\.com|hooks\.slack|\bU[0-9A-Z]{8,}\b/);
  });
  it("only the documented keys", async () => {
    const [i] = (await as(createStore(), "usr-haeun").listUserContactLinks({ limit: 1 })).items;
    expect(Object.keys(i!).sort()).toEqual(["action", "actor", "after", "at", "before", "id", "user"]);
    expect(Object.keys(i!.actor).sort()).toEqual(["id", "kind", "name"]);
    expect(i!.at).toMatch(/\.\d{3}Z$/);
  });
});

describe("action filter", () => {
  it.each<["LINK" | "UNLINK", "LINK" | "UNLINK"]>([["LINK", "UNLINK"], ["UNLINK", "LINK"]])("action=%s: no %s row is shown, and no matching row is missing", async (want, other) => {
    const api = as(createStore(), "usr-haeun");
    const everything = await all(api);
    const filtered = await all(api, { action: want });
    expect(everything.some((i) => i.action === want)).toBe(true);
    expect(everything.some((i) => i.action === other)).toBe(true);
    expect(filtered.every((i) => i.action === want)).toBe(true);
    expect(filtered.map((i) => i.id)).toEqual(everything.filter((i) => i.action === want).map((i) => i.id));
  });
});

describe("KST day edges", () => {
  // 2026-11-30 00:00 KST = 2026-11-29T15:00:00.000Z; 2026-12-01 00:00 KST = 2026-11-30T15:00:00.000Z
  const LAST_MS = Date.parse("2026-11-30T14:59:59.999Z");
  const NEXT_DAY = Date.parse("2026-11-30T15:00:00.000Z");
  async function setup() {
    const s = createStore();
    let t = LAST_MS;
    const api = as(s, "usr-haeun", () => t);
    await api.patchUser("usr_nolink_op", { contactId: "ct_jiwoo" });
    t = NEXT_DAY;
    await api.patchUser("usr_nolink_op", { contactId: null });
    return api;
  }
  it("14:59:59.999Z is in the day ending at it, and not in the next day; 15:00:00.000Z the other way round", async () => {
    const api = await setup();
    const day = (from: string, to: string) => all(api, { userId: "usr_nolink_op", from, to });
    const nov30 = await day("2026-11-29T15:00:00.000Z", "2026-11-30T14:59:59.999Z");
    expect(nov30.map((i) => i.at)).toEqual(["2026-11-30T14:59:59.999Z"]);
    const dec1 = await day("2026-11-30T15:00:00.000Z", "2026-12-01T14:59:59.999Z");
    expect(dec1.map((i) => i.at)).toEqual(["2026-11-30T15:00:00.000Z"]);
  });
  it("from is inclusive and to is inclusive", async () => {
    const api = await setup();
    const both = await all(api, { userId: "usr_nolink_op", from: "2026-11-30T14:59:59.999Z", to: "2026-11-30T15:00:00.000Z" });
    expect(both.map((i) => i.at)).toEqual(["2026-11-30T15:00:00.000Z", "2026-11-30T14:59:59.999Z"]);
  });
});

describe("PATCH /users/{id} { contactId } and the record", () => {
  const count = async (s: Store) => (await all(as(s, "usr-haeun"))).length;
  it("link, replace and unlink each add one row (LINK, LINK with before, UNLINK); the same value adds none", async () => {
    const s = createStore();
    const api = as(s, "usr-haeun");
    const n0 = await count(s);

    await api.patchUser("usr_nolink_op", { contactId: "ct_jiwoo" });
    let rows = await all(api, { userId: "usr_nolink_op" });
    expect(await count(s)).toBe(n0 + 1);
    expect(rows[0]).toMatchObject({ action: "LINK", before: null, after: { id: "ct_jiwoo" }, user: { id: "usr_nolink_op" }, actor: { kind: "USER", id: "usr_haeun" } });

    await api.patchUser("usr_nolink_op", { contactId: "ct_jiwoo" }); // the same: no write
    expect(await count(s)).toBe(n0 + 1);

    await api.patchUser("usr_nolink_op", { contactId: "ct_eunji" });
    rows = await all(api, { userId: "usr_nolink_op" });
    expect(await count(s)).toBe(n0 + 2);
    expect(rows[0]).toMatchObject({ action: "LINK", before: { id: "ct_jiwoo" }, after: { id: "ct_eunji" } });

    await api.patchUser("usr_nolink_op", { contactId: null });
    rows = await all(api, { userId: "usr_nolink_op" });
    expect(await count(s)).toBe(n0 + 3);
    expect(rows[0]).toMatchObject({ action: "UNLINK", before: { id: "ct_eunji" }, after: null });

    await api.patchUser("usr_nolink_op", { contactId: null }); // already unlinked: no write
    expect(await count(s)).toBe(n0 + 3);
  });
  it("a refused change adds no row", async () => {
    const s = createStore();
    const api = as(s, "usr-haeun");
    const n0 = await count(s);
    expect(await code(api.patchUser("usr_nolink_op", { contactId: "ct_junho" }))).toBe("409 ALREADY_EXISTS"); // linked to another login
    expect(await count(s)).toBe(n0);
  });
});
