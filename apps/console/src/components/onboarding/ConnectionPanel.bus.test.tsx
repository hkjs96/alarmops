/**
 * #339 ConnectionPanel: the bus allow-list state and the "What you do next" order (D-68: the central function adds the account
 * after Check connection; the manual bus-allowlist workflow is the emergency / pilot / old-stack path).
 * Assumed: ConnectionPanel reads `status.busAllowlistStatus` (falls back to `account.busAllowlistStatus`) and shows it in
 * [data-testid=bus-state] as a StateChip (st + ob-st + tone class). `next-steps` stays an <ol>; the manual inputs
 * (`allowlist-inputs`, `al-action` with value "add") sit inside a nested <details>/<ul> under an emergency item.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountRecord, AccountStatus } from "@/lib/api/types";

vi.mock("@/app/customers/onboarding-actions", () => ({ accountStatusAction: vi.fn(), checkAccountAction: vi.fn(), setCapabilityAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/customers/mirae/onboarding" }));

import { ConnectionPanel } from "./ConnectionPanel";
import { MOCK_CENTRAL } from "@/lib/server/central";

afterEach(cleanup);

const account: AccountRecord = {
  id: "acc_a", customerId: "cus_a", serviceId: null, awsAccountId: "123456789012", alias: null, environment: "PRD", regions: ["ap-northeast-2"],
  externalId: "ao-" + "a".repeat(64), stackVersion: null, disabled: false, lastCheckedAt: null, createdAt: "2026-12-01T00:00:00.000Z",
  alarmWriterEnabled: false, tagWriterEnabled: false, remediatorEnabled: false,
};
const roles = (reader: "OK" | "DENIED"): AccountStatus["roles"] => [
  { key: "reader", required: true, enabled: true, status: reader, basis: "CHECK" },
  { key: "eventForwarder", required: true, enabled: true, status: "UNKNOWN", basis: "EVENTS" },
];
const status = (bus: unknown, reader: "OK" | "DENIED" = "OK"): AccountStatus => ({
  accountId: "acc_a", customerId: "cus_a", awsAccountId: "123456789012", roles: roles(reader), lastCheckedAt: "2026-12-01T01:00:00.000Z",
  firstEventAt: null, lastEventAt: null, stackVersion: null, disabled: false, ...(bus === undefined ? {} : { busAllowlistStatus: bus }),
} as AccountStatus);
const mount = (s: AccountStatus | null, a: AccountRecord = account) => render(
  <ConnectionPanel customerName="Mirae Pay" account={a} status={s} central={MOCK_CENTRAL} canWrite onAccount={() => {}} onStatus={() => {}} />,
);

describe("What you do next", () => {
  it("order: send the kit, customer creates the stack, Check connection, confirm the automatic add", () => {
    mount(status(undefined));
    const items = Array.from(screen.getByTestId("next-steps").querySelectorAll(":scope > li")).map((li) => li.textContent ?? "");
    const at = (re: RegExp) => items.findIndex((t) => re.test(t));
    const kit = at(/send the kit/i), stack = at(/create the stack/i), check = at(/check connection/i), add = at(/acct-|allow-?list/i);
    expect(kit).toBe(0);
    expect(stack).toBeGreaterThanOrEqual(0);
    expect(check).toBeGreaterThan(stack >= 0 && stack !== kit ? stack : kit);
    expect(add).toBeGreaterThan(check);
  });

  it("the first item is not the manual bus-allowlist add, and the old 'before the customer creates the stack' wording is gone", () => {
    mount(status(undefined));
    const first = screen.getByTestId("next-steps").querySelector(":scope > li")!;
    expect(first.textContent).not.toMatch(/bus-allowlist/);
    expect(first.querySelector('[data-testid="allowlist-inputs"]')).toBeNull();
    expect(screen.getByTestId("next-steps").textContent).not.toContain("before the customer creates the stack");
  });

  it("the manual inputs (action=add ...) live inside an emergency / pilot / old-stack sub item, not at the top level", () => {
    mount(status(undefined));
    const inputs = screen.getByTestId("allowlist-inputs");
    let top: HTMLElement | null = inputs;
    while (top && top.parentElement !== screen.getByTestId("next-steps")) top = top.parentElement;
    expect(top, "inputs are inside a top level item").not.toBeNull();
    expect(top!.textContent).toMatch(/emergency|pilot|old stack|older stack/i);
    expect(inputs.parentElement).not.toBe(screen.getByTestId("next-steps"));
    expect(screen.getByTestId("next-steps").textContent).toContain("bus-allowlist");
    expect(screen.getByTestId("al-action-value").textContent).toBe("add");
  });
});

describe("the bus state chip", () => {
  it("no busAllowlistStatus anywhere: Unknown, mute tone, dash, no exception", () => {
    mount(status(undefined));
    const chip = screen.getByTestId("bus-state");
    expect(chip.textContent).toMatch(/unknown/i);
    expect(chip.getAttribute("data-tone")).toBe("off");
    expect(chip.className).toContain("mute");
    expect(chip.querySelector(".mk.dash")).not.toBeNull();
  });

  it("no status object at all (never checked) is also Unknown", () => {
    mount(null);
    expect(screen.getByTestId("bus-state").textContent).toMatch(/unknown/i);
  });

  it.each([
    ["ALLOWED", null], ["ADD_FAILED", "PUT_FAILED"], ["REMOVE_PENDING", null], ["REMOVED", null], ["NONE", null],
  ])("%s: the chip has a shape and words; a fail tone uses the 'trig' class and never 'fail'", (state, code) => {
    mount(status({ state, code, at: state === "NONE" ? null : "2026-12-01T00:00:00.000Z" }));
    const chip = screen.getByTestId("bus-state");
    expect(chip.querySelector(".mk")).not.toBeNull();
    expect((chip.textContent ?? "").trim().length).toBeGreaterThan(2);
    expect(chip.classList.contains("fail")).toBe(false);
    if (chip.getAttribute("data-tone") === "fail") expect(chip.classList.contains("trig")).toBe(true);
    for (const el of Array.from(document.querySelectorAll(".st"))) expect(el.classList.contains("fail"), el.outerHTML).toBe(false);
  });

  it("ADD_FAILED + ASSUME_ROLE_FAILED with Reader OK points to GO-LIVE 7-3; with Reader DENIED it does not", () => {
    mount(status({ state: "ADD_FAILED", code: "ASSUME_ROLE_FAILED", at: "2026-12-01T00:00:00.000Z" }, "OK"));
    expect(document.body.textContent).toMatch(/7-3/);
    cleanup();
    mount(status({ state: "ADD_FAILED", code: "ASSUME_ROLE_FAILED", at: "2026-12-01T00:00:00.000Z" }, "DENIED"));
    expect(document.body.textContent).not.toMatch(/GO-LIVE 7-3/);
    expect(document.body.textContent).toMatch(/ExternalId/);
  });

  it("NONE never says 'not allowed'", () => {
    mount(status({ state: "NONE", code: null, at: null }));
    expect(screen.getByTestId("bus-state").closest("[data-testid=conn-panel]")!.textContent).not.toMatch(/not allowed|허용 안 됨/i);
  });

  it("a status without `roles` does not break the panel", () => {
    const s = status({ state: "ADD_FAILED", code: "ASSUME_ROLE_FAILED", at: "2026-12-01T00:00:00.000Z" }) as unknown as Record<string, unknown>;
    delete s.roles;
    expect(() => mount(s as unknown as AccountStatus)).not.toThrow();
  });
});
