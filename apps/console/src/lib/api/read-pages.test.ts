/**
 * readPages(read, pages): reads up to `pages` pages of 50 by following the cursor, for the reveal and link lists (Show 50 older).
 * Rules from the screen: at most `pages` reads; it stops when nextCursor is null, when a cursor repeats, or when a page is empty; a row id appears once.
 *
 * Assumed: lib/api/read-pages.ts exports
 *   readPages<T extends { id: string }>(read: (cursor?: string) => Promise<{ items: T[]; nextCursor: string | null }>, pages: number)
 *     : Promise<{ items: T[]; nextCursor: string | null }>
 * where nextCursor of the result is the server's cursor after the last page read (null = nothing older).
 */
import { describe, expect, it, vi } from "vitest";
import { readPages } from "./read-pages";

const row = (i: number) => ({ id: `r${i}` });
/** a server with `total` rows, 50 to a page; cursor "c<offset>" */
function server(total: number) {
  return vi.fn(async (cursor?: string) => {
    const from = cursor === undefined ? 0 : Number(cursor.slice(1));
    const items = Array.from({ length: Math.max(0, Math.min(50, total - from)) }, (_, k) => row(from + k));
    return { items, nextCursor: from + 50 < total ? `c${from + 50}` : null };
  });
}

describe("readPages", () => {
  it("pages=3 on a long list: exactly 3 reads, each cursor is the previous nextCursor, 150 rows, more on the server", async () => {
    const read = server(500);
    const r = await readPages(read, 3);
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls.map((c) => c[0])).toEqual([undefined, "c50", "c100"]);
    expect(r.items).toHaveLength(150);
    expect(r.items.map((x) => x.id)).toEqual(Array.from({ length: 150 }, (_, i) => `r${i}`));
    expect(r.nextCursor).toBe("c150");
  });
  it("pages=1: one read", async () => {
    const read = server(500);
    const r = await readPages(read, 1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(r.items).toHaveLength(50);
    expect(r.nextCursor).toBe("c50");
  });
  it("stops when nextCursor is null: 70 rows, pages=4 is 2 reads", async () => {
    const read = server(70);
    const r = await readPages(read, 4);
    expect(read).toHaveBeenCalledTimes(2);
    expect(r.items).toHaveLength(70);
    expect(r.nextCursor).toBeNull();
  });
  it("stops when a cursor repeats", async () => {
    const read = vi.fn(async (cursor?: string) => ({ items: [row(cursor === undefined ? 0 : 1)], nextCursor: "same" as string | null }));
    await readPages(read, 4);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("stops at an empty page", async () => {
    const read = vi.fn(async (cursor?: string) => (cursor === undefined ? { items: [row(0)], nextCursor: "c1" as string | null } : { items: [] as { id: string }[], nextCursor: "c2" as string | null }));
    const r = await readPages(read, 4);
    expect(read).toHaveBeenCalledTimes(2);
    expect(r.items).toHaveLength(1);
  });
  it("a row id that comes twice is kept once", async () => {
    const read = vi.fn(async (cursor?: string) => (cursor === undefined ? { items: [row(1), row(2)], nextCursor: "c1" as string | null } : { items: [row(2), row(3)], nextCursor: null as string | null }));
    const r = await readPages(read, 2);
    expect(r.items.map((x) => x.id)).toEqual(["r1", "r2", "r3"]);
  });
});
