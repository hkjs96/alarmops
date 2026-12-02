/**
 * Reads up to `pages` pages of a cursor list (50 rows each by default): the first without a cursor, each next one with the nextCursor of the one before.
 * Stops early when nextCursor is null, when a cursor comes again, or when a page is empty. A row id is kept once.
 * `nextCursor` of the result is the server's cursor after the last page read (null = nothing older).
 * A read that fails after the first page throws a ReadPagesError that still carries what was read, so the screen can show the rows and say so.
 */
export class ReadPagesError<T> extends Error {
  constructor(readonly cause: unknown, readonly partial: { items: T[]; nextCursor: string | null }) {
    super("A later page could not be read.");
  }
}

export async function readPages<T extends { id: string }>(
  read: (cursor?: string) => Promise<{ items: T[]; nextCursor: string | null }>,
  pages: number,
): Promise<{ items: T[]; nextCursor: string | null }> {
  const items: T[] = [];
  const ids = new Set<string>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  let nextCursor: string | null = null;
  for (let i = 0; i < pages; i++) {
    let r: { items: T[]; nextCursor: string | null };
    try {
      r = await read(cursor);
    } catch (e) {
      if (i === 0) throw e;
      throw new ReadPagesError<T>(e, { items, nextCursor });
    }
    for (const it of r.items) if (!ids.has(it.id)) { ids.add(it.id); items.push(it); }
    nextCursor = r.nextCursor ?? null;
    // an empty page or a cursor that came before means the server is not moving on: nothing older can be read
    if (r.items.length === 0 || (nextCursor !== null && seen.has(nextCursor))) nextCursor = null;
    if (nextCursor === null) break;
    seen.add(nextCursor);
    cursor = nextCursor;
  }
  return { items, nextCursor };
}
