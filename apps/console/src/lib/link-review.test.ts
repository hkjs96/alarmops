/**
 * Settings › Audit log › "Login ↔ staff links" (view=links): the page's input and error words (API-CONTRACT GET /user-contact-links, #221).
 * Expected values come from the contract and the backend's own checks (packages/api/src/http.ts: isIsoInstant `…\.\d{3}Z`, cursor = base64url JSON {t,id},
 * 400 on a bad value), not from what the code answers.
 *
 * Assumed names: lib/link-review.ts exports
 *   parseLinkQuery(sp: Record<string, string | string[] | undefined>) → { api: { action?, userId?, contactId?, actorUserId?, from?, to?, cursor? }, rangeError?: string }
 *     (`from`/`to` in the URL are KST days YYYY-MM-DD; `api.from`/`api.to` are the instants sent to the API)
 *   linkErrorMessage(e: ApiError) → string
 */
import { describe, expect, it } from "vitest";
import { ApiError } from "./api/client";
import { linkErrorMessage, parseLinkQuery } from "./link-review";

const ISO_INSTANT = (v: string) => /\.\d{3}Z$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString() === v;
const b64url = (o: unknown) => Buffer.from(JSON.stringify(o), "utf8").toString("base64url");

describe("parseLinkQuery: dates", () => {
  it("a KST day becomes its first and last millisecond in UTC", () => {
    const { api, rangeError } = parseLinkQuery({ from: "2026-11-30", to: "2026-11-30" });
    expect(api.from).toBe("2026-11-29T15:00:00.000Z");
    expect(api.to).toBe("2026-11-30T14:59:59.999Z");
    expect(rangeError).toBeUndefined();
  });
  it("what it sends passes the backend's instant check", () => {
    const { api } = parseLinkQuery({ from: "2026-11-30", to: "2026-12-01" });
    for (const v of [api.from!, api.to!]) {
      expect(v).toMatch(/\.\d{3}Z$/);
      expect(ISO_INSTANT(v)).toBe(true);
      expect(v).not.toMatch(/[+-]\d{2}:\d{2}$/);
    }
  });
  it.each(["2026-02-30", "2026-1-5", "", "2026-13-01", "yesterday", "2026-11-30T00:00:00Z"])("a bad date %j is dropped", (bad) => {
    const { api, rangeError } = parseLinkQuery({ from: bad, to: bad });
    expect(api.from).toBeUndefined();
    expect(api.to).toBeUndefined();
    expect(rangeError).toBeUndefined();
  });
  it("one good date and one bad: only the good one is sent", () => {
    const { api } = parseLinkQuery({ from: "2026-11-30", to: "2026-02-30" });
    expect(api.from).toBe("2026-11-29T15:00:00.000Z");
    expect(api.to).toBeUndefined();
  });
  it("from after to: neither is sent, and a range error is given", () => {
    const { api, rangeError } = parseLinkQuery({ from: "2026-12-02", to: "2026-12-01" });
    expect(api.from).toBeUndefined();
    expect(api.to).toBeUndefined();
    expect(rangeError).toBeTruthy();
  });
  it("the same day, and from before to, are not a range error", () => {
    expect(parseLinkQuery({ from: "2026-12-01", to: "2026-12-01" }).rangeError).toBeUndefined();
    expect(parseLinkQuery({ from: "2026-11-01", to: "2026-12-01" }).rangeError).toBeUndefined();
  });
});

describe("parseLinkQuery: cursor", () => {
  const good = b64url({ t: "2026-11-09T03:16:16.000Z", id: "al_123" });
  it("a base64url cursor goes through as it is", () => {
    expect(good).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(parseLinkQuery({ cursor: good }).api.cursor).toBe(good);
  });
  it("a cursor with url-safe characters '-' and '_' is kept", () => {
    const c = Buffer.from([0xfb, 0xff, 0xfe, 0xfb, 0xff]).toString("base64url");
    expect(c).toMatch(/[-_]/);
    expect(parseLinkQuery({ cursor: c }).api.cursor).toBe(c);
  });
  it.each([["a space", "ab cd"], ["+", "ab+cd"], ["/", "ab/cd"], ["=", "abcd="], ["513 characters", "a".repeat(513)]])("a cursor with %s is dropped", (_n, c) => {
    expect(parseLinkQuery({ cursor: c }).api.cursor).toBeUndefined();
  });
  it("512 characters is still allowed", () => {
    expect(parseLinkQuery({ cursor: "a".repeat(512) }).api.cursor).toBe("a".repeat(512));
  });
});

describe("linkErrorMessage", () => {
  const e = (status: number, code: string, details: Record<string, unknown> = {}) => new ApiError(status, code, "m", "req_1", details);
  const cases: [string, ApiError][] = [
    ["403 ROLE_REQUIRED", e(403, "ROLE_REQUIRED", { role: "ADMIN" })],
    ["403 FORBIDDEN", e(403, "FORBIDDEN")],
    ["400 VALIDATION_FAILED", e(400, "VALIDATION_FAILED", { fields: [{ field: "from", message: "x" }] })],
    ["500 INTERNAL", e(500, "INTERNAL")],
  ];
  it("four different words", () => {
    const words = cases.map(([, err]) => linkErrorMessage(err));
    for (const w of words) expect(w.trim().length).toBeGreaterThan(0);
    expect(new Set(words).size).toBe(4);
  });
  it.each(cases)("%s: no word about sending", (_n, err) => {
    expect(linkErrorMessage(err)).not.toMatch(/sent|notified|emailed/i);
  });
  it("the role message names the Admin role", () => {
    expect(linkErrorMessage(cases[0]![1])).toMatch(/admin/i);
  });
});

describe("linkErrorMessage: the role and the next step", () => {
  const e = (status: number, code: string) => new ApiError(status, code, "m", "req_1", {});
  it.each([["OPERATOR", "Operator"], ["VIEWER", "Viewer"]])("403 ROLE_REQUIRED as %s names the signed-in role and says who to ask", (role, label) => {
    const w = linkErrorMessage(e(403, "ROLE_REQUIRED"), role as "OPERATOR" | "VIEWER");
    expect(w).toContain("The link log needs the Admin role.");
    expect(w).toContain(`You are signed in as ${label}.`);
    expect(w).toContain("Ask an Admin");
    expect(w).not.toMatch(/sent|notified|emailed/i);
  });
  it("403 FORBIDDEN says the log covers every customer and who to ask", () => {
    const w = linkErrorMessage(e(403, "FORBIDDEN"), "ADMIN");
    expect(w).toContain("every customer");
    expect(w).toContain("limited to some customers");
    expect(w).toContain("Ask an Admin with access to all customers");
    expect(w).not.toMatch(/sent|notified|emailed/i);
  });
});
