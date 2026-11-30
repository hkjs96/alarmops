/** GET /user-contact-links: the wrapper sends only the filters it was given (an empty value is left out) and returns {items, nextCursor}. Assumed name: listUserContactLinks(q?). */
import { describe, expect, it, vi } from "vitest";
import { createHttpApi } from "./client";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const mk = (f: ReturnType<typeof vi.fn>) => createHttpApi({ baseUrl: "http://x", fetch: f as unknown as typeof fetch, sleep: async () => {} });
const urlOf = (f: ReturnType<typeof vi.fn>) => new URL((f.mock.calls[0] as [string])[0]);
type Q = Record<string, string | number | undefined>;
const call = (api: unknown, q?: Q) => (api as { listUserContactLinks(q?: Q): Promise<{ items: unknown[]; nextCursor: string | null }> }).listUserContactLinks(q);

describe("listUserContactLinks", () => {
  it("GET with only the filters given; empty and missing ones are not in the query", async () => {
    const f = vi.fn().mockResolvedValue(json(200, { items: [], nextCursor: null }));
    await call(mk(f), { action: "UNLINK", userId: "", contactId: undefined, actorUserId: "usr_haeun", from: "2026-11-29T15:00:00.000Z", limit: 20 });
    const u = urlOf(f);
    expect(u.pathname).toBe("/api/v1/user-contact-links");
    expect(Object.fromEntries(u.searchParams)).toEqual({ action: "UNLINK", actorUserId: "usr_haeun", from: "2026-11-29T15:00:00.000Z", limit: "20" });
    expect((f.mock.calls[0] as [string, RequestInit])[1].method).toBe("GET");
  });
  it("no filters: no query string", async () => {
    const f = vi.fn().mockResolvedValue(json(200, { items: [], nextCursor: null }));
    await call(mk(f));
    expect(urlOf(f).search).toBe("");
  });
  it("returns {items, nextCursor} as the API answered", async () => {
    const body = { items: [{ id: "a1", action: "LINK" }], nextCursor: "abc_-" };
    const f = vi.fn().mockResolvedValue(json(200, body));
    expect(await call(mk(f), {})).toEqual(body);
  });
});
