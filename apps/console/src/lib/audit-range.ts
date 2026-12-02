import type { SP } from "./query";

/**
 * The Period of Settings › Audit log, shared by both views (contact reveals, login ↔ staff links; #229).
 * The address holds `range` (24h | 7d | 30d | custom) and, for custom, KST days `from` / `to`. The API wants exact instants
 * with milliseconds (`…\.mmmZ`). A preset ends "now" and starts that long before; custom is the first and last millisecond of the KST days.
 * `asof` pins "now" for the pages after the first (only read together with a cursor, or with `pages` 2 or more), so a preset window does not slide while paging.
 * `pages` (1 to 4, 50 rows each) is how many pages of the list the screen shows at once ("Show 50 older").
 */
export type AuditRange = "24h" | "7d" | "30d" | "custom";
export const RANGE_RULE = "To must be on or after From.";
export const RANGE_LABEL: Record<AuditRange, string> = { "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days", custom: "Custom" };
/** "in the last 24 hours" for a preset, else undefined */
export const rangePhrase = (r: AuditRange): string | undefined => (r === "custom" ? undefined : `in the ${RANGE_LABEL[r].replace(/^Last/, "last")}`);

/**
 * The Period in words for an empty answer: a preset as `in the last 7 days`, Custom as `from 2026-11-01 to 2026-11-30 (KST)`
 * (one end open: `from …` / `up to …`); Custom with neither day is no limit, so there is nothing to say (undefined).
 */
export function periodPhrase(r: AuditRange, fromDay?: string, toDay?: string): string | undefined {
  if (r !== "custom") return rangePhrase(r);
  if (fromDay && toDay) return `from ${fromDay} to ${toDay} (KST)`;
  if (fromDay) return `from ${fromDay} (KST)`;
  if (toDay) return `up to ${toDay} (KST)`;
  return undefined;
}
export const WIDEN = "Choose a longer Period";

const DAY_MS =86_400_000;
const SPAN: Record<Exclude<AuditRange, "custom">, number> = { "24h": DAY_MS, "7d": 7 * DAY_MS, "30d": 30 * DAY_MS };
/** the oldest "now" a page may be pinned to: the longest window plus a day */
const ASOF_MAX_AGE = 31 * DAY_MS;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** most pages shown at once: 4 x 50 = 200 rows */
export const MAX_PAGES = 4;
export const CURSOR = /^[A-Za-z0-9_-]{1,512}$/;

/** `pages` in the address: 1 to 4; missing, 0, not a whole number or negative is 1; above 4 is 4 */
export function parsePages(sp: SP): 1 | 2 | 3 | 4 {
  const v = one(sp.pages);
  if (!v || !/^\d{1,3}$/.test(v)) return 1;
  const n = Number(v);
  return (n < 1 ? 1 : n > MAX_PAGES ? MAX_PAGES : n) as 1 | 2 | 3 | 4;
}

/** `YYYY-MM-DD` that is a real calendar day, else undefined */
export const realDay = (v: string | undefined): string | undefined => {
  if (!v || !DAY.test(v)) return undefined;
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v) ? v : undefined;
};

export interface AuditPeriod {
  range: AuditRange;
  fromDay?: string;
  toDay?: string;
  apiFrom?: string;
  apiTo?: string;
  rangeError?: string;
  /** the instant a preset window ends at ("now", or the pinned one); carried in the Show 50 older link */
  asof?: string;
}

export function parseAuditRange(sp: SP, now: number = Date.now()): AuditPeriod {
  const r = one(sp.range);
  const range: AuditRange =
    r === "7d" || r === "30d" || r === "custom" || r === "24h" ? r
    : sp.range === undefined && (sp.from !== undefined || sp.to !== undefined) ? "custom"
    : "24h";
  if (range === "custom") {
    const fromDay = realDay(one(sp.from));
    const toDay = realDay(one(sp.to));
    if (fromDay && toDay && fromDay > toDay) return { range, fromDay, toDay, rangeError: RANGE_RULE };
    return {
      range, fromDay, toDay,
      ...(fromDay ? { apiFrom: new Date(`${fromDay}T00:00:00.000+09:00`).toISOString() } : {}),
      ...(toDay ? { apiTo: new Date(`${toDay}T23:59:59.999+09:00`).toISOString() } : {}),
    };
  }
  let end = now;
  const a = one(sp.asof);
  const c = one(sp.cursor);
  if ((c || parsePages(sp) >= 2) && a && INSTANT.test(a)) {
    const t = Date.parse(a);
    if (!Number.isNaN(t) && new Date(t).toISOString() === a && t <= now && now - t <= ASOF_MAX_AGE) end = t;
  }
  return { range, apiFrom: new Date(end - SPAN[range]).toISOString(), apiTo: new Date(end).toISOString(), asof: new Date(end).toISOString() };
}
