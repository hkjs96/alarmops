import type { ConsoleApi } from "./client";
import type { ContactRecord } from "./types";

/**
 * Reads every page of GET /contacts?kind=INTERNAL (API-CONTRACT 8.4 #62: limit default 50, opaque cursor).
 * Stops after maxPages pages (20 x 50 = 1000 people) or when a cursor repeats; then truncated is true.
 * A failed page throws: a part of the list is never returned as if it were the whole.
 */
export async function readAllStaffContacts(
  api: Pick<ConsoleApi, "listContacts">,
  o: { maxPages?: number; limit?: number } = {},
): Promise<{ items: ContactRecord[]; truncated: boolean }> {
  const maxPages = o.maxPages ?? 20;
  const limit = o.limit ?? 50;
  const seen = new Set<string>();
  const ids = new Set<string>();
  const items: ContactRecord[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const r = await api.listContacts({ kind: "INTERNAL", limit, ...(cursor === undefined ? {} : { cursor }) });
    for (const c of r.items) if (!ids.has(c.id)) { ids.add(c.id); items.push(c); }
    if (r.nextCursor === null || r.nextCursor === undefined) return { items, truncated: false };
    if (seen.has(r.nextCursor)) return { items, truncated: true };
    seen.add(r.nextCursor);
    cursor = r.nextCursor;
  }
  return { items, truncated: true };
}
