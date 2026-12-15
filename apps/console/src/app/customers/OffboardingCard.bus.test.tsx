/**
 * #339 OffboardingCard: step 4 warning, step 5 guidance, the overdue marker.
 * Assumed: [data-testid=ob-step-ACCOUNTS_DISABLED] shows an overdue chip [data-testid=ob-overdue] (class st + trig/warn, a Mark, text
 * "Overdue" and the days, e.g. "Overdue 16 days"); step 5 renders step5Guidance().text in [data-testid=ob-guidance] next to the raw
 * detail in [data-testid=ob-detail]. The Mark-done confirm dialog repeats the step 4 / step 5 warning.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Offboarding, OffboardStep } from "@/lib/api/types";
import { OFFBOARD_DISABLE_OVERDUE_DAYS as N } from "@alarmops/core";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/customers/mirae" }));
vi.mock("./actions", () => ({ markOffboardingStep: vi.fn() }));

import { ShellContext, type ShellApi } from "@/components/ShellContext";
import { OffboardingCard } from "./OffboardingCard";

const DAY = 86_400_000;
const START = Date.parse("2026-12-01T00:00:00.000Z");
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(START + 2 * DAY); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const step = (key: OffboardStep["key"], state: OffboardStep["state"], detail?: string): OffboardStep => ({ key, state, ...(detail ? { detail } : {}) });
const off = (s4: OffboardStep["state"], s5: OffboardStep): Offboarding => ({
  id: "off1", startedAt: new Date(START).toISOString(), completedAt: null, reason: "contract ended", residual: { count: 0 },
  steps: [step("PAGING_STOPPED", "DONE"), step("ALARMS_DELETED", "DONE"), step("CUSTOMER_STACK_REMOVED", "DONE"), step("ACCOUNTS_DISABLED", s4), s5],
});
const mount = (o: Offboarding, role: "ADMIN" | "OPERATOR" = "ADMIN", accounts?: { id: string; awsAccountId: string }[] | null) => render(
  <ShellContext.Provider value={{ user: { id: "u", name: "U", role }, toast: vi.fn(), clearToast: vi.fn() } as unknown as ShellApi}>
    <OffboardingCard customerId="cus_a" customerName="Mirae Pay" off={o} accounts={accounts} />
  </ShellContext.Provider>,
);
const row = (k: string) => screen.getByTestId(`ob-step-${k}`);
const dialog = () => document.querySelector("dialog, [role=dialog], [role=alertdialog]") as HTMLElement;

describe("step 4 ACCOUNTS_DISABLED", () => {
  it("the row says all accounts of this customer are disabled and that this cannot be undone", () => {
    mount(off("MANUAL", step("BUS_ALLOWLIST_REMOVED", "PENDING")));
    const t = row("ACCOUNTS_DISABLED").textContent ?? "";
    expect(t).toMatch(/all .*accounts/i);
    expect(t).toMatch(/disabled|disable/i);
    expect(t).toMatch(/cannot be undone|can't be undone|not be undone|irreversible/i);
  });

  it("its Mark done confirmation repeats the warning", () => {
    mount(off("MANUAL", step("BUS_ALLOWLIST_REMOVED", "PENDING")));
    fireEvent.click(screen.getByTestId("ob-mark-ACCOUNTS_DISABLED"));
    const t = dialog().textContent ?? "";
    expect(t).toMatch(/all .*accounts/i);
    expect(t).toMatch(/cannot be undone|can't be undone|not be undone|irreversible/i);
  });
});

describe("step 5 BUS_ALLOWLIST_REMOVED", () => {
  it("shows the guidance together with the raw detail", () => {
    const detail = "auto: 1/2 accounts removed; BUS_REMOVE_FAILED: acc_b";
    mount(off("DONE", step("BUS_ALLOWLIST_REMOVED", "MANUAL", detail)));
    const r = row("BUS_ALLOWLIST_REMOVED");
    expect(within(r).getByTestId("ob-detail").textContent).toContain(detail);
    const g = within(r).getByTestId("ob-guidance").textContent ?? "";
    expect(g).toMatch(/acc_b/);
    expect(g).toMatch(/action=remove/);
    expect(g).toMatch(/describe-event-bus/);
  });

  it("BUS_REMOVE_FAILED with accounts passed: the guidance shows the 12-digit AWS number, not the fallback", () => {
    mount(off("DONE", step("BUS_ALLOWLIST_REMOVED", "MANUAL", "auto: 1/2 accounts removed; BUS_REMOVE_FAILED: acc_b")), "ADMIN", [{ id: "acc_b", awsAccountId: "222222222222" }]);
    const g = within(row("BUS_ALLOWLIST_REMOVED")).getByTestId("ob-guidance").textContent ?? "";
    expect(g).toContain("222222222222");
    expect(g).not.toMatch(/could not load/i);
    expect(g).not.toMatch(/not AWS account numbers/i);
  });

  it("BUS_REMOVE_FAILED with accounts null: the fallback says the 12-digit numbers could not be loaded", () => {
    mount(off("DONE", step("BUS_ALLOWLIST_REMOVED", "MANUAL", "auto: 1/2 accounts removed; BUS_REMOVE_FAILED: acc_b")), "ADMIN", null);
    const g = within(row("BUS_ALLOWLIST_REMOVED")).getByTestId("ob-guidance").textContent ?? "";
    expect(g).toMatch(/could not load this customer's 12-digit account numbers/);
    expect(g).not.toMatch(/\d{12}/);
  });

  it("waiting detail: the guidance says it becomes Done by itself and not to press Mark done now", () => {
    mount(off("MANUAL", step("BUS_ALLOWLIST_REMOVED", "MANUAL", "auto: 0/2 accounts removed")));
    const g = within(row("BUS_ALLOWLIST_REMOVED")).getByTestId("ob-guidance").textContent ?? "";
    expect(g).toMatch(/Done (by itself|automatically)|automatically/i);
    expect(g).toMatch(/do not .*Mark done/i);
  });

  it("no detail: the manual-path guidance; DONE: no guidance at all", () => {
    mount(off("DONE", step("BUS_ALLOWLIST_REMOVED", "MANUAL")));
    expect(within(row("BUS_ALLOWLIST_REMOVED")).getByTestId("ob-guidance").textContent).toMatch(/describe-event-bus/);
    cleanup();
    mount(off("DONE", step("BUS_ALLOWLIST_REMOVED", "DONE", "auto: 2 accounts removed")));
    expect(within(row("BUS_ALLOWLIST_REMOVED")).queryByTestId("ob-guidance")).toBeNull();
  });

  it("step 4 DONE: the waiting and manual-path guidance do not say to finish step 4 first; step 4 MANUAL: the waiting one does", () => {
    mount(off("DONE", step("BUS_ALLOWLIST_REMOVED", "MANUAL", "auto: 1/2 accounts removed")));
    expect(within(row("BUS_ALLOWLIST_REMOVED")).getByTestId("ob-guidance").textContent).not.toMatch(/step 4 first|finish step 4/i);
    cleanup();
    mount(off("DONE", step("BUS_ALLOWLIST_REMOVED", "MANUAL")), "ADMIN", []);
    const g = within(row("BUS_ALLOWLIST_REMOVED")).getByTestId("ob-guidance").textContent ?? "";
    expect(g).not.toMatch(/step 4 is done first|finish step 4/i);
    expect(g).toMatch(/lists no AWS account/);
    cleanup();
    mount(off("MANUAL", step("BUS_ALLOWLIST_REMOVED", "MANUAL", "auto: 0/1 accounts removed")));
    expect(within(row("BUS_ALLOWLIST_REMOVED")).getByTestId("ob-guidance").textContent).toMatch(/do step 4 first/i);
  });

  it("the offboarding checklist does not use the wizard stepper's class names (.ob-step, .ob-steps), whose later CSS rules turned the rows into inline-flex", () => {
    mount(off("DONE", step("BUS_ALLOWLIST_REMOVED", "MANUAL")));
    expect(document.querySelector(".ob-step, .ob-steps")).toBeNull();
    expect(document.querySelectorAll("li.off-step")).toHaveLength(5);
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toMatch(/\.off-step \{ display: grid;/);
    expect(css).toMatch(/@media \(max-width: 760px\) \{\s*\.off-step \{ grid-template-columns: minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.off-main \{ min-width: 0;/);
  });

  it("its Mark done confirmation warns that the engine does not change Done again", () => {
    mount(off("DONE", step("BUS_ALLOWLIST_REMOVED", "MANUAL", "auto: 1/2 accounts removed; BUS_REMOVE_FAILED: acc_b")));
    fireEvent.click(screen.getByTestId("ob-mark-BUS_ALLOWLIST_REMOVED"));
    expect(dialog().textContent).toMatch(/engine/i);
    expect(dialog().textContent).toMatch(/not (change|set|reopen).{0,40}(Done )?again|never changes? .{0,20}again/i);
  });

  it("the Mark done button stays (e2e: ob-mark-BUS_ALLOWLIST_REMOVED is clicked at 390 px, min height 44 px by class .btn.sm.off-mark)", () => {
    mount(off("DONE", step("BUS_ALLOWLIST_REMOVED", "MANUAL")));
    const b = screen.getByTestId("ob-mark-BUS_ALLOWLIST_REMOVED");
    expect(b.className).toContain("off-mark");
    expect(b.textContent).toMatch(/Mark done/);
  });
});

describe("step 4 overdue marker", () => {
  const overdue = (days: number) => { vi.setSystemTime(START + days * DAY); mount(off("MANUAL", step("BUS_ALLOWLIST_REMOVED", "PENDING"))); };

  it(`after ${N} days: a chip with a shape and the words 'Overdue' and the day count`, () => {
    overdue(N + 2);
    const chip = within(row("ACCOUNTS_DISABLED")).getByTestId("ob-overdue");
    expect(chip.textContent).toMatch(/Overdue/);
    expect(chip.textContent).toContain(String(N + 2));
    expect(chip.querySelector(".mk")).not.toBeNull();
    expect(chip.classList.contains("fail")).toBe(false);
  });

  it("exactly N days counts; N days minus one minute does not", () => {
    vi.setSystemTime(START + N * DAY - 60_000); mount(off("MANUAL", step("BUS_ALLOWLIST_REMOVED", "PENDING")));
    expect(screen.queryByTestId("ob-overdue")).toBeNull();
    cleanup();
    overdue(N);
    expect(screen.getByTestId("ob-overdue").textContent).toContain(String(N));
  });

  it("not shown when step 4 is DONE or the offboarding is complete", () => {
    vi.setSystemTime(START + (N + 5) * DAY);
    mount(off("DONE", step("BUS_ALLOWLIST_REMOVED", "PENDING")));
    expect(screen.queryByTestId("ob-overdue")).toBeNull();
    cleanup();
    mount({ ...off("MANUAL", step("BUS_ALLOWLIST_REMOVED", "PENDING")), completedAt: new Date(START + DAY).toISOString() });
    expect(screen.queryByTestId("ob-overdue")).toBeNull();
  });

  it("every state chip of the card has a shape and words; the failure-looking ones use 'trig', never 'fail'", () => {
    overdue(N + 1);
    for (const el of Array.from(document.querySelectorAll(".st"))) {
      expect(el.querySelector(".mk"), el.outerHTML).not.toBeNull();
      expect((el.textContent ?? "").trim().length).toBeGreaterThan(1);
      expect(el.classList.contains("fail"), el.outerHTML).toBe(false);
    }
  });
});

describe("Mark done stays Admin only", () => {
  it("an Operator sees the buttons disabled with the Admin reason", () => {
    mount(off("MANUAL", step("BUS_ALLOWLIST_REMOVED", "MANUAL")), "OPERATOR");
    expect((screen.getByTestId("ob-mark-ACCOUNTS_DISABLED") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("ob-mark-BUS_ALLOWLIST_REMOVED") as HTMLButtonElement).disabled).toBe(true);
    expect(document.body.textContent).toContain("needs the Admin role");
  });
});

describe("the overdue chip wraps on a phone (it was 9 px wider than 390 px)", () => {
  it("has the wrapping class and still a shape and words", () => {
    mount(off("MANUAL", step("BUS_ALLOWLIST_REMOVED", "PENDING")));
    vi.setSystemTime(START + (N + 2) * DAY);
    cleanup();
    mount(off("MANUAL", step("BUS_ALLOWLIST_REMOVED", "PENDING")));
    const chip = screen.getByTestId("ob-overdue");
    expect(chip.className).toContain("off-overdue");
    expect(chip.textContent).toMatch(/Overdue/);
    expect(chip.querySelector("svg, [data-shape], .mk")).not.toBeNull();
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toMatch(/\.st\.off-overdue \{[^}]*white-space: normal/);
    expect(css).toMatch(/\.st\.off-overdue \{[^}]*font-size: 13px/);
  });
});
