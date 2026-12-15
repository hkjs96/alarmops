/**
 * #339 review blockers: (1) the code whitelist must hold in `.code` and in the rendered panel; (2) step 5 guidance must name the
 * 12-digit AWS account numbers (the engine writes AlarmOps ids) and must not lose failed ids to a cut.
 */
import { describe, expect, it } from "vitest";
import type { OffboardStep } from "@/lib/api/types";
import { describeBusAllowlist, step5Guidance } from "./bus-status";

const AT = "2026-12-01T00:00:00.000Z";
const s5 = (detail?: string): OffboardStep => ({ key: "BUS_ALLOWLIST_REMOVED", state: "MANUAL", ...(detail ? { detail } : {}) });
const ACCS = [{ id: "acc_a", awsAccountId: "111111111111" }, { id: "acc_b", awsAccountId: "222222222222" }, { id: "acc_c", awsAccountId: "333333333333" }];

describe("code whitelist", () => {
  it.each(["ao-secret-123456", "drop table; <b>x</b>", "put_failed", ""])("an unlisted code %j becomes OTHER", (raw) => {
    expect(describeBusAllowlist({ state: "ADD_FAILED", code: raw, at: AT }).code).toBe("OTHER");
  });
  it("a listed code is kept and null stays null", () => {
    expect(describeBusAllowlist({ state: "ADD_FAILED", code: "PUT_FAILED", at: AT }).code).toBe("PUT_FAILED");
    expect(describeBusAllowlist({ state: "NONE", code: null, at: null }).code).toBeNull();
  });
});

describe("step 5 guidance names 12-digit account numbers", () => {
  it("maps the engine's ids to AWS account numbers", () => {
    const g = step5Guidance(s5("auto: 1/3 accounts removed; BUS_REMOVE_FAILED: acc_b"), ACCS);
    expect(g.kind).toBe("act");
    expect(g.text).toContain("222222222222");
    expect(g.text).not.toContain("111111111111");
  });
  it("keeps every failed id, past 200 characters of detail", () => {
    const ids = Array.from({ length: 30 }, (_, i) => `acc_${String(i).padStart(3, "0")}_${"x".repeat(8)}`);
    const all = ids.map((id, i) => ({ id, awsAccountId: String(100000000000 + i) }));
    const g = step5Guidance(s5(`auto: 0/30 accounts removed; BUS_REMOVE_FAILED: ${ids.join(", ")}`), all);
    for (const a of all) expect(g.text).toContain(a.awsAccountId);
    const unmapped = step5Guidance(s5(`auto: 0/30 accounts removed; BUS_REMOVE_FAILED: ${ids.join(", ")}`));
    expect(unmapped.text).toContain(ids[29]!);
  });
  it("a cut list (' 외 M개') lists every account of the customer", () => {
    const g = step5Guidance(s5("auto: 0/3 accounts removed; BUS_REMOVE_FAILED: acc_a 외 2개"), ACCS);
    for (const a of ACCS) expect(g.text).toContain(a.awsAccountId);
  });
  it("an id the console cannot match lists every account of the customer", () => {
    const g = step5Guidance(s5("auto: 0/3 accounts removed; BUS_REMOVE_FAILED: acc_zzz"), ACCS);
    for (const a of ACCS) expect(g.text).toContain(a.awsAccountId);
  });
  it("accounts not loaded: says the ids are not AWS numbers and what to do", () => {
    const g = step5Guidance(s5("auto: 0/3 accounts removed; BUS_REMOVE_FAILED: acc_b"), null);
    expect(g.text).toMatch(/not AWS account numbers/);
    expect(g.text).toMatch(/reload|hub/i);
  });
  it("manual path lists the customer's 12-digit numbers", () => {
    const g = step5Guidance(s5(), ACCS);
    expect(g.kind).toBe("manual-path");
    for (const a of ACCS) expect(g.text).toContain(a.awsAccountId);
  });
});
