/**
 * #339 console: how the bus allow-list state (API-CONTRACT "busAllowlistStatus", D-68) and offboarding step 5 are worded.
 * Expected values come from API-CONTRACT 7/8.4 (busAllowlistStatus "의미 고지", "해석 메모"), GO-LIVE 7-3/7-4 (failure-code table)
 * and docs/ui/screens/customers.md (Offboarding checklist), NOT from the implementation's output.
 *
 * Assumed module `@/lib/bus-status` (pure, no React):
 *  - describeBusAllowlist(status | null | undefined, ctx?: { reader?: RoleCheckStatus })
 *      => { state: BusState | "UNKNOWN", label: string, tone: RoleTone, shape: Shape, reason: string, hint: string, needsStackUpdate: boolean }
 *    (`reason` = what the state means, `hint` = what the person does next; both English text, may be "").
 *  - step5Guidance(step: OffboardStep) => { kind: "wait" | "act" | "manual-path" | "none", text: string }
 *  - disableOverdueDays(off: Offboarding, now: Date | number) => number | null   (whole days since startedAt, or null)
 * Wording is English; the Korean in the criteria is matched by its English meaning (regexes below).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Offboarding, OffboardStep } from "@/lib/api/types";

const STATES = ["ALLOWED", "ADD_FAILED", "REMOVE_PENDING", "REMOVED", "NONE"] as const;
const TONES = ["ok", "fail", "wait", "off"];
const SHAPES = ["chk", "dot", "tri", "dash", "ring", "dia", "sq"];
const AT = "2026-12-01T00:00:00.000Z";
const st = (state: (typeof STATES)[number], code: string | null = null) => ({ state, code, at: state === "NONE" ? null : AT });
const words = (d: { label: string; reason: string; hint: string }) => `${d.label}\n${d.reason}\n${d.hint}`;

afterEach(() => { vi.doUnmock("@alarmops/core"); vi.resetModules(); });

describe("describeBusAllowlist: five states, each with words and a shape", () => {
  it.each(STATES)("%s has a label, a tone and a shape (never colour alone)", async (state) => {
    const { describeBusAllowlist } = await import("./bus-status");
    const d = describeBusAllowlist(st(state, state === "ADD_FAILED" || state === "REMOVE_PENDING" ? "PUT_FAILED" : null));
    expect(d.label.trim().length).toBeGreaterThan(2);
    expect(TONES).toContain(d.tone);
    expect(SHAPES).toContain(d.shape);
  });

  it("the five labels differ from each other", async () => {
    const { describeBusAllowlist } = await import("./bus-status");
    const labels = STATES.map((s) => describeBusAllowlist(st(s)).label);
    expect(new Set(labels).size).toBe(5);
  });

  it("NONE never claims 'not allowed'; it says the record may differ from the bus and points to describe-event-bus acct-<12 digits>", async () => {
    const { describeBusAllowlist } = await import("./bus-status");
    const d = describeBusAllowlist(st("NONE"));
    const t = words(d);
    expect(t).not.toMatch(/not allowed|disallowed|denied|blocked|허용 안 됨/i);
    expect(t).toMatch(/describe-event-bus/);
    expect(t).toMatch(/acct-/);
    expect(t).toMatch(/manual/i);
    expect(t).toMatch(/bus-allowlist/);
  });

  it("a hand-added (bus-allowlist workflow) account can look NONE or ADD_FAILED: both say so and give the describe-event-bus check", async () => {
    const { describeBusAllowlist } = await import("./bus-status");
    for (const s of [st("NONE"), st("ADD_FAILED", "ASSUME_ROLE_FAILED")]) {
      const t = words(describeBusAllowlist(s));
      expect(t, s.state).toMatch(/manual|by hand/i);
      expect(t, s.state).toMatch(/describe-event-bus/);
      expect(t, s.state).toMatch(/acct-/);
      expect(t, s.state).not.toMatch(/not allowed|허용 안 됨/i);
    }
  });

  it("ADD_FAILED is the fail tone (red chip), REMOVE_PENDING is a wait tone, ALLOWED is ok", async () => {
    const { describeBusAllowlist } = await import("./bus-status");
    expect(describeBusAllowlist(st("ADD_FAILED", "PUT_FAILED")).tone).toBe("fail");
    expect(describeBusAllowlist(st("REMOVE_PENDING")).tone).toBe("wait");
    expect(describeBusAllowlist(st("ALLOWED")).tone).toBe("ok");
  });

  it("no status at all (older server) is Unknown: mute tone + dash, no throw", async () => {
    const { describeBusAllowlist } = await import("./bus-status");
    for (const v of [undefined, null]) {
      const d = describeBusAllowlist(v as never);
      expect(d.label).toMatch(/unknown/i);
      expect(d.tone).toBe("off");
      expect(d.shape).toBe("dash");
    }
  });
});

describe("ASSUME_ROLE_FAILED + Reader (API-CONTRACT 해석 메모, GO-LIVE 7-3 / 7-4)", () => {
  it("Reader OK: needs the one-time stack update of an already installed account (GO-LIVE 7-3)", async () => {
    const { describeBusAllowlist } = await import("./bus-status");
    const d = describeBusAllowlist(st("ADD_FAILED", "ASSUME_ROLE_FAILED"), { reader: "OK" });
    expect(d.needsStackUpdate).toBe(true);
    expect(words(d)).toMatch(/7-3/);
    expect(words(d)).toMatch(/update/i);
  });

  it.each(["DENIED", "MISSING", "UNKNOWN", undefined] as const)("Reader %s: no stack-update claim; stack missing / old template / ExternalId wording", async (reader) => {
    const { describeBusAllowlist } = await import("./bus-status");
    const d = describeBusAllowlist(st("ADD_FAILED", "ASSUME_ROLE_FAILED"), { reader });
    expect(d.needsStackUpdate).toBe(false);
    const t = words(d);
    expect(t).toMatch(/stack/i);
    expect(t).toMatch(/old template|older template|outdated template/i);
    expect(t).toMatch(/ExternalId/);
  });

  it("another code never needs a stack update, even with Reader OK", async () => {
    const { describeBusAllowlist } = await import("./bus-status");
    expect(describeBusAllowlist(st("ADD_FAILED", "PUT_FAILED"), { reader: "OK" }).needsStackUpdate).toBe(false);
  });
});

describe("failure codes follow the GO-LIVE 7-4 table", () => {
  const hint = async (code: string | null, state: (typeof STATES)[number] = "ADD_FAILED") => {
    const { describeBusAllowlist } = await import("./bus-status");
    return words(describeBusAllowlist(st(state, code), { reader: "DENIED" }));
  };

  it("ACCOUNT_MISMATCH: the Reader role belongs to another account; check the account id entered in step 1", async () => {
    const t = await hint("ACCOUNT_MISMATCH");
    expect(t).toMatch(/different account|another account|other account/i);
    expect(t).toMatch(/account (id|ID|number)/);
  });
  it("DENIED_ACCOUNT: the central account or one on the deny list; check the account id", async () => {
    const t = await hint("DENIED_ACCOUNT");
    expect(t).toMatch(/central account/i);
    expect(t).toMatch(/deny/i);
    expect(t).toMatch(/account (id|ID|number)/);
  });
  it.each(["DESCRIBE_FAILED", "PUT_FAILED", "VERIFY_FAILED"])("%s: a central-side problem; tell the hub / platform team, emergency manual path if urgent", async (code) => {
    const t = await hint(code);
    expect(t).toMatch(/central/i);
    expect(t).toMatch(/hub|platform team/i);
    expect(t).toMatch(/emergency|manual/i);
  });
  it.each(["CONFIG", "INTERNAL"])("%s: bootstrap stack function setting or code; tell the hub", async (code) => {
    const t = await hint(code);
    expect(t).toMatch(/bootstrap|function/i);
    expect(t).toMatch(/hub|platform team/i);
  });

  it("OTHER and a code outside the list are not interpreted: generic retry / tell-the-hub text, the raw value is not echoed", async () => {
    const { describeBusAllowlist } = await import("./bus-status");
    for (const code of ["OTHER", "drop table; <b>x</b>", "ao-secret-123456"]) {
      const t = words(describeBusAllowlist(st("ADD_FAILED", code)));
      expect(t).toMatch(/check (the )?connection again|try again|retry/i);
      expect(t).toMatch(/hub|platform team/i);
      expect(t).not.toContain(code === "OTHER" ? "\u0000" : code);
      expect(t).not.toMatch(/7-3|stack update/i);
    }
  });
});

const off = (o: Partial<Offboarding> = {}, d4: OffboardStep["state"] = "MANUAL"): Offboarding => ({
  id: "off1", startedAt: "2026-12-01T00:00:00.000Z", completedAt: null, reason: "contract ended", residual: { count: 0 },
  steps: [
    { key: "PAGING_STOPPED", state: "DONE" }, { key: "ALARMS_DELETED", state: "DONE" }, { key: "CUSTOMER_STACK_REMOVED", state: "DONE" },
    { key: "ACCOUNTS_DISABLED", state: d4 }, { key: "BUS_ALLOWLIST_REMOVED", state: "MANUAL" },
  ], ...o,
});
const s5 = (state: OffboardStep["state"], detail?: string): OffboardStep => ({ key: "BUS_ALLOWLIST_REMOVED", state, ...(detail !== undefined ? { detail } : {}) });

describe("step5Guidance", () => {
  it.each(["auto: 0/2 accounts removed", "auto: 1/2 accounts removed"])("MANUAL + '%s' (no BUS_REMOVE_FAILED): wait, becomes Done by itself, do step 4 first, do not mark now", async (detail) => {
    const { step5Guidance } = await import("./bus-status");
    const g = step5Guidance(s5("MANUAL", detail));
    expect(g.kind).toBe("wait");
    expect(g.text).toMatch(/becomes Done (by itself|automatically)|automatically (becomes|turns) Done|Done automatically/i);
    expect(g.text).toMatch(/step 4|④/);
    expect(g.text).toMatch(/do not (press |click )?Mark done|don't (press |click )?Mark done/i);
    expect(g.text).toMatch(/does not (change|set|reopen).{0,30}Done again|never changes Done again|will not change Done/i);
  });

  it.each([
    "auto: 1/2 accounts removed; BUS_REMOVE_FAILED: acc_b",
    "auto: 0/12 accounts removed; BUS_REMOVE_FAILED: acc_a, acc_b, acc_c and 9 more",
    "auto: 0/12 accounts removed; BUS_REMOVE_FAILED: acc_a, acc_b ... 외 10개",
  ])("MANUAL + '%s': act with the failed ids, emergency manual bus-allowlist action=remove, describe-event-bus, then Mark done", async (detail) => {
    const { step5Guidance } = await import("./bus-status");
    const g = step5Guidance(s5("MANUAL", detail));
    expect(g.kind).toBe("act");
    expect(g.text).toMatch(/acc_[ab]/);
    expect(g.text).toMatch(/bus-allowlist/);
    expect(g.text).toMatch(/action=remove/);
    expect(g.text).toMatch(/emergency|manual/i);
    expect(g.text).toMatch(/describe-event-bus/);
    expect(g.text.indexOf("describe-event-bus")).toBeLessThan(g.text.search(/Mark done/));
  });

  it("MANUAL without detail: manual path (central function not set / pilot, zero accounts), step 4 first, check no acct- statement for this customer, then Mark done", async () => {
    const { step5Guidance } = await import("./bus-status");
    for (const g of [step5Guidance(s5("MANUAL")), step5Guidance(s5("MANUAL", ""))]) {
      expect(g.kind).toBe("manual-path");
      expect(g.text).toMatch(/not set|not configured/i);
      expect(g.text).toMatch(/pilot|manual/i);
      expect(g.text).toMatch(/0 accounts|zero accounts|no accounts/i);
      expect(g.text).toMatch(/step 4|④/);
      expect(g.text).toMatch(/describe-event-bus/);
      expect(g.text).toMatch(/acct-/);
      expect(g.text).toMatch(/Mark done/);
    }
  });

  it("DONE ('auto: 2 accounts removed') gives no instruction", async () => {
    const { step5Guidance } = await import("./bus-status");
    const g = step5Guidance(s5("DONE", "auto: 2 accounts removed"));
    expect(g.kind).toBe("none");
    expect(g.text).toBe("");
  });

  it("the unused Offboarding helper compiles against the real type", () => { expect(off().steps).toHaveLength(5); });
});

describe("disableOverdueDays (core OFFBOARD_DISABLE_OVERDUE_DAYS)", () => {
  const DAY = 86_400_000;
  const T0 = Date.parse("2026-12-01T00:00:00.000Z");

  it("exactly N days after startedAt gives N; one minute short gives null", async () => {
    const { OFFBOARD_DISABLE_OVERDUE_DAYS: N } = await import("@alarmops/core");
    const { disableOverdueDays } = await import("./bus-status");
    expect(disableOverdueDays(off(), new Date(T0 + N * DAY))).toBe(N);
    expect(disableOverdueDays(off(), new Date(T0 + N * DAY - 60_000))).toBeNull();
  });

  it("later days are counted whole", async () => {
    const { OFFBOARD_DISABLE_OVERDUE_DAYS: N } = await import("@alarmops/core");
    const { disableOverdueDays } = await import("./bus-status");
    expect(disableOverdueDays(off(), new Date(T0 + (N + 3) * DAY + 5 * 3_600_000))).toBe(N + 3);
  });

  it("null when completedAt is set or step 4 is DONE", async () => {
    const { OFFBOARD_DISABLE_OVERDUE_DAYS: N } = await import("@alarmops/core");
    const { disableOverdueDays } = await import("./bus-status");
    const late = new Date(T0 + (N + 5) * DAY);
    expect(disableOverdueDays(off({ completedAt: "2026-12-05T00:00:00.000Z" }), late)).toBeNull();
    expect(disableOverdueDays(off({}, "DONE"), late)).toBeNull();
  });

  it("follows the core constant: a mocked 3 moves the boundary to 3 days", async () => {
    const real = await import("@alarmops/core");
    vi.resetModules();
    vi.doMock("@alarmops/core", () => ({ ...real, OFFBOARD_DISABLE_OVERDUE_DAYS: 3 }));
    const { disableOverdueDays } = await import("./bus-status");
    expect(disableOverdueDays(off(), new Date(T0 + 3 * DAY))).toBe(3);
    expect(disableOverdueDays(off(), new Date(T0 + 3 * DAY - 60_000))).toBeNull();
    expect(disableOverdueDays(off(), new Date(T0 + 2 * DAY))).toBeNull();
  });
});
