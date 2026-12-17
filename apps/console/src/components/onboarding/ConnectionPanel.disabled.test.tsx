/**
 * #367 ConnectionPanel for a disabled account (and the account of a terminated customer): the state is a chip, the check button is off
 * with its reason in words, a 409 ACCOUNT_DISABLED never leaves the old role result on screen, and the kit / ExternalId / next steps
 * are replaced by "Disabled account: no connection work". The bus row of a still-listed account says removal is pending.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountRecord, AccountStatus } from "@/lib/api/types";

const { checkAccountAction } = vi.hoisted(() => ({ checkAccountAction: vi.fn() }));
vi.mock("@/app/customers/onboarding-actions", () => ({ accountStatusAction: vi.fn(), checkAccountAction, setCapabilityAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/customers/mirae/onboarding" }));

import { ConnectionPanel } from "./ConnectionPanel";
import { MOCK_CENTRAL } from "@/lib/server/central";

Element.prototype.scrollIntoView = vi.fn();
afterEach(() => { cleanup(); checkAccountAction.mockReset(); });

const account: AccountRecord = {
  id: "acc_a", customerId: "cus_a", serviceId: null, awsAccountId: "123456789012", alias: null, environment: "PRD", regions: ["ap-northeast-2"],
  externalId: "ao-" + "a".repeat(64), stackVersion: null, disabled: false, lastCheckedAt: null, createdAt: "2026-12-01T00:00:00.000Z",
  alarmWriterEnabled: false, tagWriterEnabled: false, remediatorEnabled: false,
};
const status = (over: Partial<AccountStatus> = {}): AccountStatus => ({
  accountId: "acc_a", customerId: "cus_a", awsAccountId: "123456789012", lastCheckedAt: "2026-12-01T01:00:00.000Z", firstEventAt: null, lastEventAt: null, stackVersion: null, disabled: false,
  roles: [{ key: "reader", required: true, enabled: true, status: "OK", basis: "CHECK" }, { key: "eventForwarder", required: true, enabled: true, status: "UNKNOWN", basis: "EVENTS" }],
  ...over,
} as AccountStatus);
const mount = (s: AccountStatus | null, a: AccountRecord = account) => render(
  <ConnectionPanel customerName="Mirae Pay" account={a} status={s} central={MOCK_CENTRAL} canWrite onAccount={() => {}} onStatus={() => {}} />,
);
const dis = () => mount(status({ disabled: true, busAllowlistStatus: { state: "ALLOWED", code: null, at: "2026-12-01T00:00:00.000Z" } } as Partial<AccountStatus>), { ...account, disabled: true });

describe("disabled account (#367)", () => {
  it("the Check area state is a chip (shape + word), not plain text", () => {
    dis();
    const chip = screen.getByTestId("check-state");
    expect(chip.textContent).toBe("Disabled");
    expect(chip.classList.contains("st")).toBe(true);
    expect(chip.querySelector(".mk")).not.toBeNull();
    expect(screen.getByTestId("check-status").textContent).not.toMatch(/^Disabled\.$/);
  });

  it("the Check connection button is off and the reason is words, linked to the button", () => {
    dis();
    const btn = screen.getByTestId("check-btn");
    expect(btn.hasAttribute("disabled")).toBe(true);
    const why = screen.getByTestId("check-why");
    expect(why.textContent).toMatch(/disabled/i);
    expect(btn.getAttribute("aria-describedby") ?? "").toContain(why.id);
  });

  it("no kit, no ExternalId, no 'What you do next'; the notice replaces them", () => {
    dis();
    expect(screen.queryByTestId("kit-params")).toBeNull();
    expect(screen.queryByTestId("next-steps")).toBeNull();
    expect(document.body.textContent).not.toContain(account.externalId!);
    expect(document.body.textContent).not.toContain("What you do next");
    expect(screen.getByTestId("disabled-note").textContent).toContain("Disabled account: no connection work");
  });

  it("the role table is not shown with the old OK values", () => {
    dis();
    expect(screen.queryByTestId("role-table")).toBeNull();
  });

  it("the account row of the record alone (status not loaded) is also treated as disabled", () => {
    mount(null, { ...account, disabled: true });
    expect(screen.getByTestId("check-btn").hasAttribute("disabled")).toBe(true);
    expect(screen.queryByTestId("kit-params")).toBeNull();
  });

  it("a 409 ACCOUNT_DISABLED on a status that said enabled: the old OK roles go, the line stays, the kit goes", async () => {
    checkAccountAction.mockResolvedValue({ ok: false, code: "ACCOUNT_DISABLED", message: "x", requestId: "r" });
    mount(status());
    expect(screen.getByTestId("role-reader").textContent).toMatch(/OK/);
    fireEvent.click(screen.getByTestId("check-btn"));
    await waitFor(() => expect(screen.getByTestId("check-error").textContent).toMatch(/disabled/i));
    expect(screen.queryByTestId("role-table")).toBeNull();
    expect(screen.queryByTestId("kit-params")).toBeNull();
    expect(screen.getByTestId("check-btn").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("check-state").textContent).toBe("Disabled");
  });

  it("the bus row of a disabled account still on the allow list says removal is pending after step 4", () => {
    dis();
    expect(screen.getByTestId("bus-state").textContent).toMatch(/On the bus allow list/);
    expect(screen.getByTestId("bus-removal-note").textContent).toMatch(/removal pending after step 4: the engine removes it on its next sweep/i);
  });
});

describe("an account that is not disabled is as before (#367)", () => {
  it("button on, kit, next steps and roles shown, no chip, no removal note", () => {
    mount(status());
    expect(screen.getByTestId("check-btn").hasAttribute("disabled")).toBe(false);
    expect(screen.queryByTestId("check-why")).toBeNull();
    expect(screen.queryByTestId("check-state")).toBeNull();
    expect(screen.getByTestId("kit-params")).toBeTruthy();
    expect(screen.getByTestId("next-steps")).toBeTruthy();
    expect(screen.getByTestId("role-table")).toBeTruthy();
    expect(screen.queryByTestId("disabled-note")).toBeNull();
    expect(screen.queryByTestId("bus-removal-note")).toBeNull();
  });
});
