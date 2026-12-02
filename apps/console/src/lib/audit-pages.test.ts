/**
 * Settings › Audit log, how many pages of 50 are shown at once (#229 follow-up: "Show 50 older" replaces the Older links).
 * Expected values come from the rules of the screen: `pages` in the address is 1 to 4 (50 rows each, 200 at most); missing, 0, non-numbers and negatives are 1;
 * anything above 4 is 4. `asof` pins "now" of a preset only for page 2 and later; page 1 ignores it. The old `cursor` pin keeps working (audit-range.test.ts).
 *
 * Assumed names: lib/audit-range.ts exports
 *   parsePages(sp: Record<string, string | string[] | undefined>): 1 | 2 | 3 | 4
 *   parseAuditRange(sp, now) as before; with pages >= 2 and a valid asof, apiTo is asof.
 */
import { describe, expect, it } from "vitest";
import { parsePages, parseAuditRange } from "./audit-range";

const NOW = Date.parse("2026-12-01T03:04:05.678Z");
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const ASOF = iso(NOW - 3_600_000);

describe("parsePages", () => {
  it.each([
    [undefined, 1], ["", 1], ["0", 1], ["x", 1], ["-3", 1], ["1.5", 1], ["1", 1],
    ["2", 2], ["3", 3], ["4", 4], ["9", 4], ["999", 4],
  ])("pages=%j is %i", (v, want) => {
    expect(parsePages(v === undefined ? {} : { pages: v })).toBe(want);
  });
  it("an array takes the first value", () => {
    expect(parsePages({ pages: ["3", "2"] })).toBe(3);
  });
});

describe("parseAuditRange with pages and asof", () => {
  it("pages>=2 and a valid asof: the window ends at asof and starts a span before it", () => {
    for (const pages of ["2", "3", "4"]) {
      const r = parseAuditRange({ range: "7d", pages, asof: ASOF }, NOW);
      expect(r.apiTo).toBe(ASOF);
      expect(r.apiFrom).toBe(iso(NOW - 3_600_000 - 7 * DAY));
    }
  });
  it("pages=1 (or no pages) ignores asof", () => {
    for (const sp of [{ range: "7d", pages: "1", asof: ASOF }, { range: "7d", asof: ASOF }, { range: "7d", pages: "0", asof: ASOF }]) {
      const r = parseAuditRange(sp, NOW);
      expect(r.apiTo).toBe(iso(NOW));
      expect(r.apiFrom).toBe(iso(NOW - 7 * DAY));
    }
  });
  it("pages>=2 with an asof that is not an instant, in the future, or older than 31 days: now", () => {
    for (const asof of ["yesterday", "2026-12-01", iso(NOW + 60_000), iso(NOW - 32 * DAY)]) {
      const r = parseAuditRange({ range: "24h", pages: "2", asof }, NOW);
      expect(r.apiTo).toBe(iso(NOW));
    }
  });
  it("Custom days never use asof", () => {
    const r = parseAuditRange({ range: "custom", from: "2026-11-01", to: "2026-11-30", pages: "2", asof: ASOF }, NOW);
    expect(r.apiTo).toBe("2026-11-30T14:59:59.999Z");
  });
});
