/**
 * Settings › Audit log, the Period of both tabs (#221 follow-up). Expected values come from the rules of the screen, not from the code's answers:
 * no query = last 24 hours; 7d / 30d = now minus that many days; from or to without a range = custom KST days (first and last millisecond of the day, UTC instants with .mmmZ);
 * From after To = a rule sentence and no API range; `asof` pins "now" for the pages after the first (cursor present), and only within the last 31 days.
 *
 * Assumed names: lib/audit-range.ts exports
 *   parseAuditRange(sp: Record<string, string | string[] | undefined>, now: number) →
 *     { range: "24h" | "7d" | "30d" | "custom", apiFrom?: string, apiTo?: string, fromDay?: string, toDay?: string, rangeError?: string, ... }
 */
import { describe, expect, it } from "vitest";
import { parseAuditRange } from "./audit-range";

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const NOW = Date.parse("2026-12-01T03:04:05.678Z");
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const CURSOR = "eyJ0IjoiMjAyNi0xMS0wOVQwMzoxNjoxNi4wMDBaIiwiaWQiOiJhbF8xMjMifQ";

describe("parseAuditRange: presets", () => {
  it("no query: 24 hours, ending now", () => {
    const r = parseAuditRange({}, NOW);
    expect(r.range).toBe("24h");
    expect(r.apiTo).toBe(iso(NOW));
    expect(r.apiFrom).toBe(iso(NOW - 86_400_000));
    expect(r.apiFrom).toMatch(INSTANT);
    expect(r.apiTo).toMatch(INSTANT);
    expect(r.rangeError).toBeUndefined();
  });
  it("7d and 30d", () => {
    for (const [range, days] of [["7d", 7], ["30d", 30]] as const) {
      const r = parseAuditRange({ range }, NOW);
      expect(r.range).toBe(range);
      expect(r.apiTo).toBe(iso(NOW));
      expect(r.apiFrom).toBe(iso(NOW - days * DAY));
    }
  });
  it("an unknown range is 24 hours", () => {
    for (const range of ["1y", "custom2", "24H", "7D", "999"]) {
      const r = parseAuditRange({ range }, NOW);
      expect(r.range).toBe("24h");
      expect(r.apiFrom).toBe(iso(NOW - DAY));
      expect(r.apiTo).toBe(iso(NOW));
    }
  });
});

describe("parseAuditRange: custom", () => {
  it("from or to without a range is custom, an empty string included", () => {
    expect(parseAuditRange({ from: "2026-11-30" }, NOW).range).toBe("custom");
    expect(parseAuditRange({ to: "2026-11-30" }, NOW).range).toBe("custom");
    expect(parseAuditRange({ from: "" }, NOW).range).toBe("custom");
    expect(parseAuditRange({ to: "" }, NOW).range).toBe("custom");
    expect(parseAuditRange({ from: "", to: "" }, NOW).range).toBe("custom");
  });
  it("a KST day is its first and last millisecond in UTC", () => {
    const r = parseAuditRange({ from: "2026-11-30", to: "2026-11-30" }, NOW);
    expect(r.range).toBe("custom");
    expect(r.apiFrom).toBe("2026-11-29T15:00:00.000Z");
    expect(r.apiTo).toBe("2026-11-30T14:59:59.999Z");
    expect(r.rangeError).toBeUndefined();
  });
  it("From after To: the rule sentence, no API range, and the swapped dates are nowhere", () => {
    const r = parseAuditRange({ from: "2026-12-02", to: "2026-12-01" }, NOW);
    expect(r.rangeError).toBe("To must be on or after From.");
    expect(r.apiFrom).toBeUndefined();
    expect(r.apiTo).toBeUndefined();
    const all = JSON.stringify(r);
    // swapped (from=Dec 1, to=Dec 2) would be 2026-11-30T15:00:00.000Z … 2026-12-02T14:59:59.999Z
    expect(all).not.toContain("2026-11-30T15:00:00.000Z");
    expect(all).not.toContain("2026-12-02T14:59:59.999Z");
    // the unswapped instants are not sent either
    expect(all).not.toContain("2026-12-01T15:00:00.000Z");
    expect(all).not.toContain("2026-12-01T14:59:59.999Z");
  });
  it("the same day is not an error", () => {
    expect(parseAuditRange({ from: "2026-12-01", to: "2026-12-01" }, NOW).rangeError).toBeUndefined();
  });
});

describe("parseAuditRange: asof", () => {
  it("with a cursor, asof is 'now'", () => {
    const asof = iso(NOW - 3_600_000);
    const r = parseAuditRange({ range: "24h", cursor: CURSOR, asof }, NOW);
    expect(r.apiTo).toBe(asof);
    expect(r.apiFrom).toBe(iso(NOW - 3_600_000 - DAY));
    const w = parseAuditRange({ range: "7d", cursor: CURSOR, asof }, NOW);
    expect(w.apiTo).toBe(asof);
    expect(w.apiFrom).toBe(iso(NOW - 3_600_000 - 7 * DAY));
  });
  it("without a cursor, asof is ignored", () => {
    const r = parseAuditRange({ range: "7d", asof: iso(NOW - 3_600_000) }, NOW);
    expect(r.apiTo).toBe(iso(NOW));
    expect(r.apiFrom).toBe(iso(NOW - 7 * DAY));
  });
  it.each([
    ["not a date", "yesterday"],
    ["no milliseconds", "2026-12-01T01:00:00Z"],
    ["an offset", "2026-12-01T10:00:00.000+09:00"],
    ["a day only", "2026-12-01"],
    ["the future", iso(NOW + 1)],
    ["31 days and a millisecond old", iso(NOW - 31 * DAY - 1)],
  ])("a bad asof (%s) is ignored", (_n, asof) => {
    const r = parseAuditRange({ range: "24h", cursor: CURSOR, asof }, NOW);
    expect(r.apiTo).toBe(iso(NOW));
    expect(r.apiFrom).toBe(iso(NOW - DAY));
  });
  it("now itself and exactly 31 days old are kept", () => {
    expect(parseAuditRange({ cursor: CURSOR, asof: iso(NOW) }, NOW).apiTo).toBe(iso(NOW));
    const old = iso(NOW - 31 * DAY);
    expect(parseAuditRange({ cursor: CURSOR, asof: old }, NOW).apiTo).toBe(old);
  });
});
