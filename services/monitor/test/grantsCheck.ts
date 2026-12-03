import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** table -> privilege -> 'all' (table level) or the granted columns. */
export type Grants = Map<string, { select?: 'all' | Set<string>; insert?: 'all' | Set<string>; update?: 'all' | Set<string> }>;

const rolesFile = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'db', 'sql', 'roles.sql');

/** The GRANT statements of db/sql/roles.sql that are `TO <role>` (comments stripped, statements joined). */
export function parseGrants(role: string, file = rolesFile): Grants {
  const sql = readFileSync(file, 'utf8').split('\n').map((l) => l.replace(/--.*$/, '')).join(' ');
  const out: Grants = new Map();
  for (const stmt of sql.split(';')) {
    const m = /^\s*GRANT\s+(.+?)\s+ON\s+(.+?)\s+TO\s+([a-z_]+)\s*$/is.exec(stmt);
    if (!m || m[3] !== role) continue;
    const tables = [...m[2]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]!);
    // "SELECT, INSERT" or "SELECT ("a", "b")" or "UPDATE ("a")": split the privileges at top level commas
    const privs: Array<{ p: 'select' | 'insert' | 'update'; cols: string[] | null }> = [];
    let rest = m[1]!;
    while (rest.trim()) {
      const pm = /^\s*(SELECT|INSERT|UPDATE)\s*(\(([^)]*)\))?\s*,?/i.exec(rest);
      if (!pm) throw new Error(`cannot parse GRANT privileges: ${rest}`);
      privs.push({ p: pm[1]!.toLowerCase() as 'select' | 'insert' | 'update', cols: pm[3] ? [...pm[3].matchAll(/"([^"]+)"/g)].map((x) => x[1]!) : null });
      rest = rest.slice(pm[0].length);
    }
    for (const t of tables) {
      const row = out.get(t) ?? {};
      for (const { p, cols } of privs) {
        const cur = row[p];
        if (cols === null || cur === 'all') row[p] = 'all';
        else row[p] = new Set([...(cur ?? []), ...cols]);
      }
      out.set(t, row);
    }
  }
  return out;
}

const has = (g: 'all' | Set<string> | undefined, col: string): boolean => g === 'all' || (g instanceof Set && g.has(col));

/**
 * Every column a single-table statement names must be covered: INSERT list -> INSERT, SET list -> UPDATE, any other
 * quoted name -> SELECT (a WHERE or RETURNING on a column needs it too). `AS "alias"` names are output labels, not columns.
 * Returns the violations (empty = the grants suffice). A statement over two tables is itself a violation: split it.
 */
export function checkStatement(sql: string, grants: Grants): string[] {
  const text = sql.replace(/'(?:[^']|'')*'/g, "''");
  const tables = [...new Set([...text.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO)\s+"([^"]+)"/gi)].map((m) => m[1]!))];
  if (tables.length === 0 && !/"/.test(text)) return []; // e.g. SELECT now(): no table, no column
  if (tables.length !== 1) return [`statement must name exactly one table, found [${tables.join(', ')}]: ${sql.slice(0, 60)}`];
  const table = tables[0]!;
  const g = grants.get(table);
  if (!g) return [`no grant at all on "${table}"`];
  const bad: string[] = [];
  if (/\b(?:DELETE|TRUNCATE)\b/i.test(text)) bad.push('DELETE is never granted to alarmops_monitor');

  const insert = /\bINSERT\s+INTO\s+"[^"]+"\s*\(([^)]*)\)/i.exec(text);
  const insertCols = insert ? [...insert[1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]!) : [];
  for (const c of insertCols) if (!has(g.insert, c)) bad.push(`INSERT ${table}.${c}`);

  const set = /\bSET\b([\s\S]*?)(?=\bWHERE\b|\bFROM\b|\bRETURNING\b|$)/i.exec(text);
  const setCols = set ? [...set[1]!.matchAll(/"([^"]+)"\s*=/g)].map((x) => x[1]!) : [];
  for (const c of setCols) if (!has(g.update, c)) bad.push(`UPDATE ${table}.${c}`);

  // what is left once the written targets are removed is READ (WHERE, RETURNING, SELECT list, subqueries): needs SELECT
  let read = text.replace(/\bAS\s+"[^"]+"/gi, 'AS _').replace(/\bINSERT\s+INTO\s+"[^"]+"\s*\([^)]*\)/i, 'INSERT');
  if (set) read = read.replace(set[0], (seg) => seg.replace(/"[^"]+"\s*=(?!=)/g, '_ ='));
  const named = new Set([...read.matchAll(/"([^"]+)"/g)].map((x) => x[1]!));
  named.delete(table);
  for (const c of named) if (!has(g.select, c)) bad.push(`SELECT ${table}.${c}`);
  return bad;
}
