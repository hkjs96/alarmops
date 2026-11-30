/**
 * readAllStaffContacts(api): reads every page of GET /contacts?kind=INTERNAL (API-CONTRACT 8.4 #62: limit default 50, max 200, opaque cursor)
 * and stops after 20 pages (1000 people) or when a cursor repeats.
 *
 * Assumed: `readAllStaffContacts(api: { listContacts }): Promise<{ items: ContactRecord[]; truncated: boolean }>` in lib/api/read-all.ts.
 * Expected values come from the criteria (page size 50, at most 20 calls = 1000 people), not from the implementation.
 */
import { describe, expect, it, vi } from "vitest";
import { readAllStaffContacts } from "./read-all";

type Q = { kind?: string; limit?: number; cursor?: string };
const person = (i: number) => ({ id: `ct_${String(i).padStart(4, "0")}`, name: `Person ${String(i).padStart(4, "0")}`, kind: "INTERNAL", active: true });
const PAGE = 50;

/** a server with `total` people: cursor "c<offset>" means "start after <offset> people" */
function server(total: number) {
  const calls: Q[] = [];
  const listContacts = vi.fn(async (q: Q) => {
    calls.push({ ...q });
    const from = q.cursor === undefined ? 0 : Number(q.cursor.slice(1));
    const items = Array.from({ length: Math.min(PAGE, Math.max(0, total - from)) }, (_, k) => person(from + k));
    const next = from + PAGE;
    return { items, nextCursor: next < total ? `c${next}` : null };
  });
  return { api: { listContacts }, calls, listContacts };
}
const read = (api: unknown) => readAllStaffContacts(api as Parameters<typeof readAllStaffContacts>[0]);

describe("readAllStaffContacts", () => {
  it("120 people: exactly 3 calls, all 120 in the server's order, not truncated", async () => {
    const s = server(120);
    const r = await read(s.api);
    expect(s.listContacts).toHaveBeenCalledTimes(Math.ceil(120 / 50));
    expect(r.items.map((p) => p.id)).toEqual(Array.from({ length: 120 }, (_, i) => person(i).id));
    expect(r.truncated).toBe(false);
  });

  it("the first call has no cursor, each later cursor is the previous nextCursor, every limit is 50", async () => {
    const s = server(120);
    await read(s.api);
    expect(s.calls[0]!.cursor).toBeUndefined();
    expect(s.calls[1]!.cursor).toBe("c50");
    expect(s.calls[2]!.cursor).toBe("c100");
    for (const c of s.calls) { expect(c.limit).toBe(50); expect(c.kind).toBe("INTERNAL"); }
  });

  it("1001 people: stops after exactly 20 calls with 1000 people and truncated=true", async () => {
    const s = server(1001);
    const r = await read(s.api);
    expect(s.listContacts).toHaveBeenCalledTimes(20);
    expect(r.items).toHaveLength(1000);
    expect(r.truncated).toBe(true);
  });

  it("exactly 1000 people (the 20th nextCursor is null): 1000 people, truncated=false", async () => {
    const s = server(1000);
    const r = await read(s.api);
    expect(s.listContacts).toHaveBeenCalledTimes(20);
    expect(r.items).toHaveLength(1000);
    expect(r.truncated).toBe(false);
  });

  it("the same nextCursor twice: no further call, truncated=true", async () => {
    const listContacts = vi.fn(async () => ({ items: [person(1)], nextCursor: "same" }));
    const r = await read({ listContacts });
    expect(listContacts.mock.calls.length).toBeLessThanOrEqual(3);
    expect(r.truncated).toBe(true);
  });

  it("page 2 fails: rejects with that error, never a result holding page 1 only", async () => {
    const boom = new Error("page 2 failed");
    const listContacts = vi.fn()
      .mockResolvedValueOnce({ items: Array.from({ length: 50 }, (_, i) => person(i)), nextCursor: "c50" })
      .mockRejectedValueOnce(boom);
    await expect(read({ listContacts })).rejects.toBe(boom);
  });
});
