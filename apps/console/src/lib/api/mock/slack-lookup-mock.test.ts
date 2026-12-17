/**
 * #398: the mock API's `slackLookupStaff(id)` (POST /staff/{id}/slack-lookup, API-CONTRACT "직원 Slack 자동 연결"), so the persona check can walk the screen in mock mode.
 * Expected from the contract and the fixtures' own data (store.paging), not from what the mock answers:
 *  - the same answer for the same person on a fresh store (deterministic), in the shape { result, reason } and nothing else;
 *  - a staff person with a verified company e-mail and no Slack id is a target: the mock links them (LINKED, reason null) and the People list then shows that Slack as
 *    VERIFIED with via EMAIL_LOOKUP; a person who is not a target (Slack id already set, e-mail not verified) is NOT_LINKED with reason not_eligible;
 *  - who may ask: no portal (404), OPERATOR / VIEWER 403 ROLE_REQUIRED, a narrowed ADMIN 403 FORBIDDEN, an unknown id 404 (all before anything is written).
 */
import { describe, expect, it } from "vitest";
import { ApiError, type ConsoleApi } from "../client";
import { MOCK_USERS, createMockApi, createStore } from "./mock-api";

type Store = ReturnType<typeof createStore>;
type Lookup = { result: "LINKED" | "NOT_LINKED"; reason: string | null };
const as = (store: Store, who: keyof typeof MOCK_USERS = "usr-haeun"): ConsoleApi => createMockApi(store, undefined, MOCK_USERS[who]!);
const lookup = (api: ConsoleApi, id: string) => (api as unknown as { slackLookupStaff(i: string): Promise<Lookup> }).slackLookupStaff(id);
const refusal = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { if (e instanceof ApiError) return { status: e.status, code: e.code }; throw e; }
  throw new Error("expected a refusal");
};
const staff = (store: Store) => Object.values(store.paging.contacts).filter((c) => c.kind === "STAFF" && c.active !== false);
/** the contract's targets, read from the fixtures: no Slack id, an e-mail that is verified */
const targets = (store: Store) => staff(store).filter((c) => (c.channels.SLACK ?? "NOT_SET") === "NOT_SET" && c.channels.EMAIL === "VERIFIED");
const nonTargets = (store: Store) => staff(store).filter((c) => !targets(store).includes(c));

describe("slackLookupStaff on the mock API", () => {
  it("the fixtures have a target and a person who is not one (the persona check needs both)", () => {
    const store = createStore();
    expect(targets(store).length).toBeGreaterThan(0);
    expect(nonTargets(store).some((c) => c.channels.EMAIL === "UNVERIFIED" || c.channels.EMAIL === "LINK_SENT" || (c.channels.SLACK ?? "NOT_SET") !== "NOT_SET")).toBe(true);
  });
  it("a target is LINKED with reason null, and then People lists their Slack as VERIFIED via EMAIL_LOOKUP", async () => {
    const store = createStore();
    const t = targets(store)[0]!;
    const r = await lookup(as(store), t.id);
    expect(r).toEqual({ result: "LINKED", reason: null });
    const list = await (as(store) as unknown as { listContacts(q: unknown): Promise<{ items: { id: string; channels: Record<string, { status: string; via: string | null }> }[] }> }).listContacts({ kind: "INTERNAL" });
    const row = list.items.find((c) => c.id === t.id)!;
    expect(row.channels.SLACK).toMatchObject({ status: "VERIFIED", via: "EMAIL_LOOKUP" });
    expect(row.channels.EMAIL!.status).toBe("VERIFIED");
  });
  it("a person who is not a target: NOT_LINKED, reason not_eligible, nothing changes", async () => {
    const store = createStore();
    const before = JSON.stringify(store.paging.contacts);
    const picks = [nonTargets(store).find((c) => (c.channels.SLACK ?? "NOT_SET") !== "NOT_SET")!, nonTargets(store).find((c) => c.channels.EMAIL === "UNVERIFIED")!].filter(Boolean);
    expect(picks.length).toBeGreaterThan(0);
    for (const c of picks) expect(await lookup(as(store), c.id), c.id).toEqual({ result: "NOT_LINKED", reason: "not_eligible" });
    expect(JSON.stringify(store.paging.contacts)).toBe(before);
  });
  it("deterministic: two fresh stores answer every staff person the same way, with { result, reason } only", async () => {
    const a = createStore();
    const b = createStore();
    const ids = staff(a).map((c) => c.id);
    expect(ids.length).toBeGreaterThan(2);
    for (const id of ids) {
      const ra = await lookup(as(a), id);
      const rb = await lookup(as(b), id);
      expect(ra, id).toEqual(rb);
      expect(Object.keys(ra).sort()).toEqual(["reason", "result"]);
      expect(ra.result === "LINKED" ? ra.reason === null : typeof ra.reason === "string").toBe(true);
    }
    const all = await Promise.all(ids.map(async (id) => (await lookup(as(createStore()), id)).result));
    expect(all).toContain("LINKED");
    expect(all).toContain("NOT_LINKED");
    expect(JSON.stringify(all)).not.toMatch(/@|U0FX/);
  });
  it("an OPERATOR and a VIEWER: 403 ROLE_REQUIRED; a narrowed ADMIN: 403 FORBIDDEN; a portal user: 404; an unknown id: 404", async () => {
    const store = createStore();
    const t = targets(store)[0]!.id;
    expect(await refusal(lookup(as(store, "usr-minjae"), t))).toEqual({ status: 403, code: "ROLE_REQUIRED" });
    expect(await refusal(lookup(as(store, "usr-sora"), t))).toEqual({ status: 403, code: "ROLE_REQUIRED" });
    expect(await refusal(lookup(as(store, "usr-narrow-admin"), t))).toEqual({ status: 403, code: "FORBIDDEN" });
    expect((await refusal(lookup(as(store, "usr-portal"), t))).status).toBe(404);
    expect((await refusal(lookup(as(store), "ct_nobody"))).status).toBe(404);
    // none of those wrote anything: the target is still a target
    expect(targets(store).map((c) => c.id)).toContain(t);
  });
});
