/** #339 review blocker: an arbitrary code from the server is never printed by the connection panel. */
import { cleanup, render } from "@testing-library/react";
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
const status = (code: string): AccountStatus => ({
  accountId: "acc_a", customerId: "cus_a", awsAccountId: "123456789012",
  roles: [{ key: "reader", required: true, enabled: true, status: "OK", basis: "CHECK" }], lastCheckedAt: "2026-12-01T01:00:00.000Z",
  firstEventAt: null, lastEventAt: null, stackVersion: null, disabled: false,
  busAllowlistStatus: { state: "ADD_FAILED", code, at: "2026-12-01T00:00:00.000Z" },
} as AccountStatus);

describe("ConnectionPanel code echo", () => {
  it.each(["ao-secret-123456", "<b>x</b>drop"])("an unlisted code %j is not in the HTML; OTHER is", (raw) => {
    const { container } = render(<ConnectionPanel customerName="Mirae Pay" account={account} status={status(raw)} central={MOCK_CENTRAL} canWrite onAccount={() => {}} onStatus={() => {}} />);
    expect(container.innerHTML).not.toContain(raw);
    expect(container.textContent).toContain("OTHER");
  });
});

describe("ConnectionPanel disabled account (#359)", () => {
  const dis = { ...status("OTHER"), disabled: true } as AccountStatus;
  it("says the last check was before disabling; the check action is left as it is", () => {
    const { getByTestId } = render(<ConnectionPanel customerName="Mirae Pay" account={{ ...account, disabled: true }} status={dis} central={MOCK_CENTRAL} canWrite onAccount={() => {}} onStatus={() => {}} />);
    expect(getByTestId("last-checked").textContent).toMatch(/^Last checked before disabling: /);
    expect(getByTestId("check-btn").hasAttribute("disabled")).toBe(false);
  });
  it("an account that is not disabled says Last checked", () => {
    const { getByTestId } = render(<ConnectionPanel customerName="Mirae Pay" account={account} status={status("OTHER")} central={MOCK_CENTRAL} canWrite onAccount={() => {}} onStatus={() => {}} />);
    expect(getByTestId("last-checked").textContent).toMatch(/^Last checked \S/);
    expect(getByTestId("last-checked").textContent).not.toContain("before disabling");
  });
});
