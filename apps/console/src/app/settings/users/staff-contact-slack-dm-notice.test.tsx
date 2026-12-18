/**
 * Settings › Users (#398): "Create and link" (POST /users/{id}/staff-contact) with a verified company e-mail (`emailVerified: true`) is one of the two places where the API
 * tries the automatic Slack link by itself (API-CONTRACT 직원 Slack 자동 연결, ① POST /users/{id}/staff-contact): it may send ONE Slack DM to that person. The notice after the
 * success says so, so the admin is not surprised. Not verified (no Google sign-in yet): no attempt, no DM, so no such sentence. The other path (Add user + staffContact)
 * creates an unverified e-mail, so it never sends a DM and its words stay exactly as they are.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserItem } from "@/lib/api/types";

const h = vi.hoisted(() => ({ create: vi.fn(), add: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh, push: vi.fn(), replace: vi.fn() }), usePathname: () => "/settings/users" }));
vi.mock("./actions", () => ({ addUserAccount: h.add, changeUserAccount: vi.fn(), linkUserContact: vi.fn(), createStaffContactForUser: h.create }));

import { ShellContext, type ShellApi } from "@/components/ShellContext";
import { UsersScreen } from "./UsersScreen";

const base: UserItem = { id: "usr_robin", name: "Robin Operator", kind: "INTERNAL", customerId: null, role: "OPERATOR", status: "ACTIVE", emailMasked: "r•••@msp.example", googleBound: true, lastLoginAt: null, createdAt: "2026-10-01T00:00:00Z", contactId: null, contactName: null };
const ME: UserItem = { ...base, id: "usr_me", name: "Me Admin", role: "ADMIN", emailMasked: "m•••@msp.example" };
const Screen = UsersScreen as unknown as (p: Record<string, unknown>) => React.JSX.Element;
const mount = () => render(
  <ShellContext.Provider value={{ user: { id: "usr_me", name: "Me", role: "ADMIN" }, toast: vi.fn(), clearToast: vi.fn() } as unknown as ShellApi}>
    <Screen users={[ME, base]} customers={[{ id: "cus_a", name: "Mirae Pay", status: "ACTIVE" }]} staff={[]} holders={[]} meId="usr_me" activeAdmins={2} fenceDomains={["msp.example"]} filters={{ kind: "", customerId: "", status: "", role: "" }} />
  </ShellContext.Provider>,
);
const createFromRobin = () => {
  fireEvent.click(screen.getAllByTestId("us-row").find((r) => r.textContent?.includes("Robin Operator"))!.querySelector('[data-testid="us-act-link"]')!);
  fireEvent.click(screen.getByTestId("us-create-btn"));
};
beforeEach(() => { h.create.mockReset(); h.add.mockReset(); h.refresh.mockReset(); });
afterEach(cleanup);

describe("Create and link: the notice after a success", () => {
  it("verified e-mail: keeps the Google-verified sentence and adds that one Slack DM may be sent to the person, by itself", async () => {
    h.create.mockResolvedValue({ ok: true, data: { contactId: "ct_new", emailVerified: true } });
    mount(); createFromRobin();
    await waitFor(() => expect(screen.getByTestId("us-result").textContent).toContain("E-mail verified by Google sign-in"));
    const t = screen.getByTestId("us-result").textContent!;
    expect(t).toContain("Robin Operator is now on People as a staff member and this sign-in acts as them.");
    expect(t).toMatch(/Slack/);
    expect(t).toMatch(/\bDM\b/);
    expect(t).toMatch(/\b(one|1)\b/i);
    expect(t).toMatch(/\bmay\b/i);
  });
  it("e-mail not verified: the old words unchanged, and no Slack DM sentence (no attempt is made)", async () => {
    h.create.mockResolvedValue({ ok: true, data: { contactId: "ct_new", emailVerified: false } });
    mount(); createFromRobin();
    await waitFor(() => expect(screen.getByTestId("us-result").textContent).toContain("E-mail not verified yet"));
    const t = screen.getByTestId("us-result").textContent!;
    expect(t).toContain("Robin Operator is now on People as a staff member and this sign-in acts as them. E-mail not verified yet. Next: confirm the e-mail on People (Mark e-mail verified…) so they receive summary copies.");
    expect(t).not.toMatch(/\bDM\b/);
  });
});

describe("Add user with 'Also add them as a staff member': words unchanged (the e-mail is not verified, so no DM)", () => {
  it("the notice is the existing one and does not mention Slack DMs", async () => {
    h.add.mockResolvedValue({ ok: true, data: { name: "New Hire", role: "OPERATOR", kind: "INTERNAL" } });
    mount();
    fireEvent.click(screen.getByTestId("us-add"));
    fireEvent.change(screen.getByTestId("us-name-in"), { target: { value: "New Hire" } });
    fireEvent.change(screen.getByTestId("us-email-in"), { target: { value: "new.hire@msp.example" } });
    fireEvent.click(screen.getByTestId("us-newrole-OPERATOR"));
    fireEvent.click(screen.getByTestId("us-submit"));
    await waitFor(() => expect(screen.getByTestId("us-result").textContent).toContain("New Hire was added as"));
    const t = screen.getByTestId("us-result").textContent!;
    expect(t).toContain("Also added to People as a staff member. For summary e-mail copies, confirm their e-mail on People (Mark e-mail verified…) and make sure it is on the company domain.");
    expect(t).not.toMatch(/\bDM\b/);
  });
});
