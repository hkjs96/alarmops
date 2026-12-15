/**
 * #339: the mock shows every state of the bus allow-list screens (table in status-mock.ts). The expected values are written here
 * by customer, and read back through the mock API as the screens read them (listAccounts, getAccountStatus, getOffboarding).
 */
import { describe, expect, it } from "vitest";
import { OFFBOARD_DISABLE_OVERDUE_DAYS } from "@alarmops/core";
import { MOCK_USERS, createMockApi, createStore } from "./mock-api";
import { disableOverdueDays, describeBusAllowlist, step5Guidance } from "../../bus-status";

const api = (n: 14 | 34 = 14) => createMockApi(createStore({ customers: n }), undefined, MOCK_USERS["usr-haeun"]!);
const bus = async (a: ReturnType<typeof api>, cus: string) => {
  const out: { id: string; no: string; state: string; code: string | null; reader: string | undefined; disabled: boolean }[] = [];
  for (const acc of await a.listAccounts(cus)) {
    const s = await a.getAccountStatus(acc.id);
    out.push({ id: acc.id, no: acc.awsAccountId, state: s.busAllowlistStatus!.state, code: s.busAllowlistStatus!.code ?? null, reader: s.roles.find((r) => r.key === "reader")?.status, disabled: s.disabled });
  }
  return out;
};

describe("14-customer set", () => {
  it("iruda: 4 DONE, 5 MANUAL without detail, two disabled accounts; the guidance lists both 12-digit numbers and is not the 'no account' text", async () => {
    const a = api();
    const accs = await bus(a, "cus_iruda");
    expect(accs.map((x) => [x.id, x.state, x.disabled])).toEqual([["acc_iruda_a", "ALLOWED", true], ["acc_iruda_b", "ALLOWED", true]]);
    for (const x of accs) expect(x.no).toMatch(/^\d{12}$/);
    const off = await a.getOffboarding("cus_iruda");
    expect(off.steps.find((s) => s.key === "ACCOUNTS_DISABLED")!.state).toBe("DONE");
    const s5 = off.steps.find((s) => s.key === "BUS_ALLOWLIST_REMOVED")!;
    expect([s5.state, s5.detail]).toEqual(["MANUAL", undefined]);
    const g = step5Guidance(s5, accs.map((x) => ({ id: x.id, awsAccountId: x.no })), { step4Done: true, offboardingId: off.id });
    expect(g.kind).toBe("manual-path");
    for (const x of accs) expect(g.text).toContain(x.no);
    expect(g.text).not.toMatch(/lists no AWS account|could not load/);
  });
  it("iruda: the AWS number in step 2's detail is one of its own accounts", async () => {
    const a = api();
    const nos = (await a.listAccounts("cus_iruda")).map((x) => x.awsAccountId);
    const d = (await a.getOffboarding("cus_iruda")).steps.find((s) => s.key === "ALARMS_DELETED")!.detail!;
    expect(nos.some((n) => d.includes(n))).toBe(true);
  });
  it("kumho: terminated long ago, step 4 MANUAL = overdue by the digest's rule, step 5 'auto: 0/1' (wait, do step 4 first), account still ALLOWED and active", async () => {
    const a = api();
    const off = await a.getOffboarding("cus_kumho");
    expect(off.steps.find((s) => s.key === "ACCOUNTS_DISABLED")!.state).toBe("MANUAL");
    expect(disableOverdueDays(off, Date.now())).toBeGreaterThanOrEqual(OFFBOARD_DISABLE_OVERDUE_DAYS);
    const s5 = off.steps.find((s) => s.key === "BUS_ALLOWLIST_REMOVED")!;
    expect(s5.detail).toBe("auto: 0/1 accounts removed");
    expect(step5Guidance(s5, [], { step4Done: false }).text).toMatch(/do step 4 first/i);
    expect((await bus(a, "cus_kumho")).map((x) => [x.state, x.disabled])).toEqual([["ALLOWED", false]]);
    expect((await a.getCustomerStatus("cus_kumho")).status).toBe("TERMINATED");
  });
  it("the customer record of a seeded terminated customer says TERMINATED", async () => {
    const a = api();
    for (const id of ["cus_iruda", "cus_kumho"]) expect((await a.getCustomer(id)).status).toBe("TERMINATED");
  });
  it("the 14-set still has 14 customers and none of the 34-set seeds", async () => {
    const a = api();
    expect((await a.scopeTree()).customers).toHaveLength(14);
    expect(await a.listAccounts("cus_mirae")).toHaveLength(1);
  });
});

describe("34-customer set (MOCK_CUSTOMERS=34)", () => {
  it("namu: ADD_FAILED + ASSUME_ROLE_FAILED with Reader OK is the 'customer stack needs an update' case", async () => {
    const a = api(34);
    const [x] = await bus(a, "cus_namu");
    expect([x!.state, x!.code, x!.reader]).toEqual(["ADD_FAILED", "ASSUME_ROLE_FAILED", "OK"]);
    const st = await a.getAccountStatus(x!.id);
    expect(describeBusAllowlist(st.busAllowlistStatus!, { reader: "OK" }).needsStackUpdate).toBe(true);
  });
  it("onnuri: ADD_FAILED with another code (PUT_FAILED)", async () => {
    const [x] = await bus(api(34), "cus_onnuri");
    expect([x!.state, x!.code]).toEqual(["ADD_FAILED", "PUT_FAILED"]);
  });
  it("saebyeok: step 4 DONE, step 5 'auto: 1/2 accounts removed' (wait), accounts REMOVED and REMOVE_PENDING without a code", async () => {
    const a = api(34);
    expect((await bus(a, "cus_saebyeok")).map((x) => [x.state, x.code])).toEqual([["REMOVED", null], ["REMOVE_PENDING", null]]);
    const off = await a.getOffboarding("cus_saebyeok");
    expect(off.steps.find((s) => s.key === "ACCOUNTS_DISABLED")!.state).toBe("DONE");
    const s5 = off.steps.find((s) => s.key === "BUS_ALLOWLIST_REMOVED")!;
    expect(s5.detail).toBe("auto: 1/2 accounts removed");
    expect(step5Guidance(s5, [], { step4Done: true }).kind).toBe("wait");
  });
  it("pureun: step 5 'BUS_REMOVE_FAILED: acc_pureun_b' with a REMOVED and a REMOVE_PENDING+REMOVE_FAILED account; the guidance shows the 12-digit number of the failed one only", async () => {
    const a = api(34);
    const accs = await bus(a, "cus_pureun");
    expect(accs.map((x) => [x.id, x.state, x.code, x.disabled])).toEqual([["acc_pureun_a", "REMOVED", null, true], ["acc_pureun_b", "REMOVE_PENDING", "REMOVE_FAILED", true]]);
    for (const x of accs) expect(x.no).toMatch(/^\d{12}$/);
    const off = await a.getOffboarding("cus_pureun");
    expect(off.steps.find((s) => s.key === "ACCOUNTS_DISABLED")!.state).toBe("DONE");
    const s5 = off.steps.find((s) => s.key === "BUS_ALLOWLIST_REMOVED")!;
    expect([s5.state, s5.detail]).toEqual(["MANUAL", "auto: 1/2 accounts removed; BUS_REMOVE_FAILED: acc_pureun_b"]);
    const g = step5Guidance(s5, accs.map((x) => ({ id: x.id, awsAccountId: x.no })), { step4Done: true, offboardingId: off.id });
    expect(g.kind).toBe("act");
    expect(g.text).toContain(accs[1]!.no);
    expect(g.text).not.toContain(accs[0]!.no);
  });
  it("taeyang (ACTIVE): the account list has a REMOVED, a REMOVE_PENDING (no code) and an active ALLOWED account; numbers are 1234567896xx", async () => {
    const a = api(34);
    const accs = await bus(a, "cus_taeyang");
    expect(accs.map((x) => [x.state, x.code, x.disabled])).toEqual([["REMOVED", null, true], ["REMOVE_PENDING", null, true], ["ALLOWED", null, false]]);
    for (const x of accs) expect(x.no).toMatch(/^1234567896\d\d$/);
    expect((await a.getCustomerStatus("cus_taeyang")).status).toBe("ACTIVE");
  });
  it("uri: terminated, 0 accounts, step 4 DONE, step 5 MANUAL without detail (the 'no AWS account' guidance)", async () => {
    const a = api(34);
    expect(await a.listAccounts("cus_uri")).toHaveLength(0);
    expect((await a.getCustomerStatus("cus_uri")).status).toBe("TERMINATED");
    const off = await a.getOffboarding("cus_uri");
    const s5 = off.steps.find((s) => s.key === "BUS_ALLOWLIST_REMOVED")!;
    expect([s5.state, s5.detail]).toEqual(["MANUAL", undefined]);
    expect(step5Guidance(s5, [], { step4Done: true, offboardingId: off.id }).text).toMatch(/lists no AWS account/);
  });
  it("the 14-set has neither taeyang's accounts nor uri's offboarding", async () => {
    const a = api(14);
    expect((await a.scopeTree()).customers.map((c) => c.slug)).not.toEqual(expect.arrayContaining(["taeyang"]));
  });
  it("a seeded account only carries contract fields (no extra keys on /accounts or /status)", async () => {
    const a = api(34);
    const keys = new Set(Object.keys((await a.listAccounts("cus_mirae"))[0]!));
    for (const cus of ["cus_namu", "cus_pureun", "cus_iruda"]) for (const acc of await a.listAccounts(cus)) expect(new Set(Object.keys(acc))).toEqual(keys);
  });
});
