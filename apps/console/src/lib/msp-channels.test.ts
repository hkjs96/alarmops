/**
 * MSP Slack channels (#39): what the screen says. Channel ID check (the API's ^[CG][A-Z0-9]{8,14}$), the test result in plain
 * English for every reason code the contract names, and the refusals (NOT_VERIFIED, 429 with seconds, 503, cap, duplicate).
 */
import { describe, expect, it } from "vitest";
import { MAX_MSP_CHANNELS, channelErrorText, channelIdProblem, enableBlockedReason, testResultText } from "./msp-channels";

const fail = (code: string, details?: Record<string, unknown>, message = "") => ({ ok: false as const, code, message, requestId: "req_1", ...(details ? { details } : {}) });

describe("channelIdProblem", () => {
  it.each(["C0123ABCDEF", "G0123ABCDEF", "CABCDEFGH", "C0123456789ABCD"])("%s is accepted", (v) => expect(channelIdProblem(v)).toBeNull());
  it.each([
    ["", /enter/i], ["   ", /enter/i], ["#general", /C or G/], ["c0123abcdef", /C or G/], ["D0123ABCDEF", /C or G/],
    ["C123", /C or G/], ["C0123456789ABCDE", /C or G/], ["C0123 ABCDE", /C or G/], ["C0123\nABCDE", /C or G/],
  ])("%j is refused in words", (v, re) => expect(channelIdProblem(v)).toMatch(re));
  it("trims the ends before checking", () => expect(channelIdProblem("  C0123ABCDEF ")).toBeNull());
  it("a newline at an end is accepted because the ends are trimmed; a newline inside the ID is refused", () => {
    expect(channelIdProblem("C0123ABCDEF\n")).toBeNull();
    expect(channelIdProblem("\nC0123ABCDEF")).toBeNull();
    expect(channelIdProblem("C0123\nABCDEF")).toMatch(/C or G/);
  });
});

describe("testResultText", () => {
  it("success says verified and that it is not on yet", () => {
    const t = testResultText({ ok: true, verifiedAt: "2026-11-18T01:02:03Z" });
    expect(t).toMatch(/test message was sent/i);
    expect(t).toMatch(/2026-11-18 10:02:03 KST/);
    expect(t).toMatch(/not enabled yet/i);
  });
  it.each([
    ["INVALID_DESTINATION", /channel ID is not valid/i],
    ["NOT_CONFIGURED", /not set up/i],
    ["RATE_LIMITED", /limiting/i],
    ["PROVIDER_REJECTED", /refused/i],
    ["PROVIDER_ERROR", /error/i],
    ["TIMEOUT", /10 seconds/],
    ["CHANGED", /changed while/i],
  ])("%s has its own plain-English line", (reason, re) => {
    const t = testResultText({ ok: false, reason });
    expect(t).toMatch(re);
    expect(t).not.toContain(reason); // no code shown
  });
  it("an unknown reason still gives a safe line, never the raw code", () => {
    const t = testResultText({ ok: false, reason: "WHATEVER_NEW" });
    expect(t).toMatch(/could not be sent/i);
    expect(t).not.toContain("WHATEVER_NEW");
  });
});

describe("channelErrorText", () => {
  it("403 FORBIDDEN says only an admin with access to all customers can do this", () => expect(channelErrorText(fail("FORBIDDEN"), { what: "Adding a channel" })).toBe("Only an admin with access to all customers can do this. Nothing was changed."));
  it("429 shows the wait in seconds (rounded up)", () => expect(channelErrorText(fail("RATE_LIMITED", { retryAfterSec: 41.2 }), { what: "Sending a test" })).toMatch(/42 seconds/));
  it("429 without a number still says to wait", () => expect(channelErrorText(fail("RATE_LIMITED"), { what: "x" })).toMatch(/wait a minute/i));
  it("429 with 1 second is singular", () => expect(channelErrorText(fail("RATE_LIMITED", { retryAfterSec: 1 }), { what: "x" })).toMatch(/1 second\b/));
  it("NOT_VERIFIED tells to send a test first", () => expect(channelErrorText(fail("NOT_VERIFIED"), { what: "x" })).toMatch(/send a test message first/i));
  it("NOT_CONFIGURED (503) says Slack is not set up here and nothing was sent", () => expect(channelErrorText(fail("NOT_CONFIGURED"), { what: "x" })).toMatch(/not set up.*nothing was sent/i));
  it("LIMIT_EXCEEDED names the cap", () => expect(channelErrorText(fail("LIMIT_EXCEEDED"), { what: "x" })).toContain(String(MAX_MSP_CHANNELS)));
  it("ALREADY_EXISTS says it is in the list", () => expect(channelErrorText(fail("ALREADY_EXISTS"), { what: "x" })).toMatch(/already in the list/i));
  it("NOT_FOUND asks to reload", () => expect(channelErrorText(fail("NOT_FOUND"), { what: "x" })).toMatch(/reload/i));
  it("VALIDATION_FAILED (the action checks the ID first, so it is rare) falls to the shared words, never a raw code", () => {
    const t = channelErrorText(fail("VALIDATION_FAILED", undefined, "bad id"), { what: "x" });
    expect(t).toContain("bad id");
    expect(t).not.toContain("VALIDATION_FAILED");
  });
  it("a role refusal falls to the shared words", () => expect(channelErrorText(fail("ROLE_REQUIRED", { role: "ADMIN" }), { what: "Managing channels" })).toMatch(/Admin|ADMIN/));
});

describe("enableBlockedReason", () => {
  const ch = (verifiedAt: string | null, enabled = false) => ({ id: "c1", scope: "MSP" as const, kind: "SLACK_BOT" as const, slackChannelId: "C0123ABCDEF", enabled, verifiedAt });
  it("not verified → a reason", () => expect(enableBlockedReason(ch(null))).toMatch(/send a test message first/i));
  it("verified → none", () => expect(enableBlockedReason(ch("2026-11-18T01:02:03Z"))).toBeNull());
});
