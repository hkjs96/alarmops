/**
 * #393: an ADMIN whose range is narrowed (GET /me mspWide=false) may still edit the steps of a call order inside the customers in range
 * (API-CONTRACT: only MSP-wide changes and MSP-rotation cover/swap need mspWide). The Edit button of the panel stays on.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PagingHealth, PagingPath, RespondersResponse } from "@/lib/api/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }), usePathname: () => "/call-order/mirae", useSearchParams: () => new URLSearchParams() }));
vi.mock("server-only", () => ({}));
vi.mock("./actions", () => ({ saveCallOrder: vi.fn(), removeOwnSteps: vi.fn() }));

import { ShellContext, type ShellApi } from "@/components/ShellContext";
import { CallOrderPanel } from "./CallOrderPanel";
import type { PanelData } from "./CallOrderScreen";

const PATH = {
  path: [{ level: "CUSTOMER", id: "cu_mirae", name: "Mirae Pay", slug: "mirae" }], customer: { id: "cu_mirae", name: "Mirae Pay" }, inheritedFrom: null, own: false,
  style: null, plan: null, edited: false, pagingConfigId: null, version: 0, warning: "NO_CALL_ORDER", steps: [], repeatCount: 1, stopAtMin: 0, sentence: "", customerNotified: [],
} as unknown as PagingPath;
const HEALTH = { level: "UNREACHABLE", problems: [] } as unknown as PagingHealth;
const RESPONDERS = { staff: [], people: [], templateId: null, templateName: null, version: 1 } as unknown as RespondersResponse;
const DATA: PanelData = { scope: { customer: "mirae" }, path: PATH, health: HEALTH, responders: RESPONDERS, rotations: [], staff: [], customerSteps: [], customerRepeat: 1 };

function mount(mspWide: boolean) {
  return render(
    <ShellContext.Provider value={{ user: { id: "u", name: "U", role: "ADMIN", kind: "INTERNAL", mspWide }, sel: {}, customers: [], acks: {}, marks: {}, toast: vi.fn(), clearToast: vi.fn(), setLeaveGuard: vi.fn(), requestLeave: (p: () => void) => p() } as unknown as ShellApi}>
      <CallOrderPanel data={DATA} listHref="/call-order" listQuery="" />
    </ShellContext.Provider>,
  );
}

describe("call order steps and a narrowed ADMIN", () => {
  it("the Edit button is on for an ADMIN whose range is narrowed, as for a wide one", () => {
    for (const wide of [true, false]) {
      const { unmount } = mount(wide);
      const edit = screen.getByTestId("co-edit") as HTMLButtonElement;
      expect(edit.disabled, `mspWide=${wide}`).toBe(false);
      expect(edit.getAttribute("title")).toBeNull();
      unmount();
    }
  });
});
