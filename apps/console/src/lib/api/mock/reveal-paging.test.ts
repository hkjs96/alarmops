/**
 * GET /contact-reveals paging and POST /contacts/{id}/reveal stamping in the mock (API-CONTRACT §8.4, #221 follow-up).
 * The cursor is opaque base64url (never a bare number), a page never repeats or skips a row, a bad cursor is 400 VALIDATION_FAILED,
 * and a row written by a reveal is stamped with the real time (milliseconds included) on the default clock.
 */
import { describe, expect, it } from "vitest";
import { ApiError } from "../client";
import type { ContactRevealEntry } from "../types";
import { MOCK_USERS, createMockApi, createStore } from "./mock-api";

type Store = ReturnType<typeof createStore>;
const haeun = (s: Store) => createMockApi(s, undefined, MOCK_USERS["usr-haeun"]!);

/** n rows over the last few days, two to an instant, copied in shape from a seed row */
function fill(s: Store, n: number) {
  const base = s.reveals.log[0]!;
  const t0 = Date.now() - 3 * 86_400_000;
  for (let i = 0; i < n; i++) {
    s.reveals.log.push({ ...structuredClone(base), id: `crl_test_${String(i).padStart(4, "0")}`, at: new Date(t0 + Math.floor(i / 2) * 1000).toISOString() });
  }
}

describe("contact-reveals paging", () => {
  it("nextCursor is base64url and not a bare number; pages repeat nothing and skip nothing", async () => {
    const s = createStore();
    fill(s, 130);
    const api = haeun(s);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const r: { items: ContactRevealEntry[]; nextCursor: string | null } = await api.listContactReveals(cursor ? { cursor } : {});
      seen.push(...r.items.map((i) => i.id));
      cursor = r.nextCursor;
      if (cursor !== null) {
        expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
        expect(cursor).not.toMatch(/^\d+$/);
      }
      expect(++pages).toBeLessThan(50);
    } while (cursor !== null);
    expect(pages).toBeGreaterThan(2);
    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort()).toEqual(s.reveals.log.map((e) => e.id).sort());
  });

  it.each(["!!bad", "a b", "%%%", "x".repeat(600)])("a bad cursor %j is 400 VALIDATION_FAILED", async (bad) => {
    const e = await haeun(createStore()).listContactReveals({ cursor: bad }).then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect([(e as ApiError).status, (e as ApiError).code]).toEqual([400, "VALIDATION_FAILED"]);
  });
});

describe("a reveal's log row on the default clock", () => {
  it("is stamped with the real time, with milliseconds", async () => {
    const s = createStore();
    const r = await haeun(s).revealContact("ct_eunbi", { channel: "PHONE", reason: "Test: nobody answered the page" });
    const row = s.reveals.log.find((e) => e.id === r.auditId)!;
    expect(row).toBeDefined();
    expect(row.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Math.abs(Date.parse(row.at) - Date.now())).toBeLessThanOrEqual(5000);
  });
});
