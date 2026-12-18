/**
 * #398: the words for the reason of a "Find in Slack" that did not link (API-CONTRACT "직원 Slack 자동 연결", 이유 코드). English, for a person who is not a developer.
 * Assumed: `slackLookupText(reason: string | null | undefined): string` exported from ./slack-lookup (no server-only import: the dialog and the tests use it).
 * Expected from the contract, not from the implementation: nine codes, nine different sentences; an unknown code gets a general sentence that does not repeat the code;
 * no sentence holds an e-mail address, a Slack id or a token. A timeout is the one reason where a DM may already have gone out, so its sentence says so and does not claim "Nothing was changed".
 */
import { describe, expect, it } from "vitest";
import { slackLookupText } from "./slack-lookup";

const CODES = ["users_not_found", "missing_scope", "not_configured", "not_eligible", "already_linked", "rate_limited", "slack_error", "dm_failed", "timeout"] as const;

describe("slackLookupText", () => {
  it("each of the nine reason codes has its own sentence", () => {
    const texts = CODES.map((c) => slackLookupText(c));
    for (const t of texts) { expect(typeof t).toBe("string"); expect(t.trim().length).toBeGreaterThan(10); }
    expect(new Set(texts).size).toBe(CODES.length);
  });
  it("a code the console does not know, a null and an empty value get a general sentence (no code, no raw value) that differs from the nine", () => {
    const known = new Set(CODES.map((c) => slackLookupText(c)));
    for (const odd of ["weird_code_ops@example.test", "U0123456789", ("xo" + "xb-secret-token"), "", null, undefined]) {
      const t = slackLookupText(odd as string);
      expect(t.trim().length, String(odd)).toBeGreaterThan(10);
      expect(known.has(t), String(odd)).toBe(false);
      expect(t).not.toContain("weird_code");
      expect(t).not.toContain("xoxb");
      expect(t).not.toContain("U0123456789");
    }
  });
  it("no sentence holds an e-mail address, a Slack member id or a token", () => {
    for (const c of [...CODES, "other_code", null]) {
      const t = slackLookupText(c as string);
      expect(t, String(c)).not.toMatch(/@|xox[a-z]-|\b[UW][A-Z0-9]{8,}\b|secret/i);
    }
  });
  it("timeout: says a DM may already have been sent, in one sentence set, and not 'Nothing was changed'", () => {
    const t = slackLookupText("timeout");
    expect(t).toMatch(/\bDM\b/);
    expect(t).toMatch(/\bmay\b/i);
    expect(t).toMatch(/sent|delivered|arrived|received/i);
    expect(t).not.toContain("Nothing was changed");
    expect(slackLookupText("timeout")).toBe(t); // one wording, however often it is asked
  });
});
