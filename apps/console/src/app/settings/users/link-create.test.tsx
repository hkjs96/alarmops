/**
 * Settings › Users › Link: (#280) a failed read of the people, an empty list and a list where nobody can be chosen are different
 * sentences; (#281) "Create a staff member from this login" in the dialog of a staff login (not on your own row, not on a portal user).
 * Assumed: UsersScreen takes `staffError?: boolean`; action createStaffContactForUser(userId, { slackUserId? }) in ./actions.
 * Test ids: us-link-read-error, us-link-empty, us-create-area, us-create-slack, us-create-btn, us-create-error, us-result.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserItem } from "@/lib/api/types";

const h = vi.hoisted(() => ({ create: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh, push: vi.fn(), replace: vi.fn() }), usePathname: () => "/settings/users" }));
vi.mock("./actions", () => ({ addUserAccount: vi.fn(), changeUserAccount: vi.fn(), linkUserContact: vi.fn(), createStaffContactForUser: h.create }));

import { ShellContext, type ShellApi } from "@/components/ShellContext";
import { UsersScreen } from "./UsersScreen";

const base: UserItem = { id: "usr_robin", name: "Robin Operator", kind: "INTERNAL", customerId: null, role: "OPERATOR", status: "ACTIVE", emailMasked: "r•••@msp.example", googleBound: false, lastLoginAt: null, createdAt: "2026-10-01T00:00:00Z", contactId: null, contactName: null };
const ME: UserItem = { ...base, id: "usr_me", name: "Me Admin", role: "ADMIN", emailMasked: "m•••@msp.example" };
const PORTAL: UserItem = { ...base, id: "usr_portal", name: "Yuna Seo", kind: "CUSTOMER", customerId: "cus_a", role: "VIEWER", emailMasked: "y•••@mirae.example" };
const Screen = UsersScreen as unknown as (p: Record<string, unknown>) => React.JSX.Element;
const mount = (o: Record<string, unknown> = {}) => render(
  <ShellContext.Provider value={{ user: { id: "usr_me", name: "Me", role: "ADMIN" }, toast: vi.fn(), clearToast: vi.fn() } as unknown as ShellApi}>
    <Screen users={[ME, base, PORTAL]} customers={[{ id: "cus_a", name: "Mirae Pay", status: "ACTIVE" }]} staff={[{ id: "ct_a", name: "Ann Staff", kind: "INTERNAL", active: true }]} holders={[]} meId="usr_me" activeAdmins={2} fenceDomains={[]}
      filters={{ kind: "", customerId: "", status: "", role: "" }} {...o} />
  </ShellContext.Provider>,
);
const rowOf = (name: string) => screen.getAllByTestId("us-row").find((r) => r.textContent?.includes(name))!;
const openRobin = () => fireEvent.click(rowOf("Robin Operator").querySelector('[data-testid="us-act-link"]')!);

beforeEach(() => { h.create.mockReset(); h.refresh.mockReset(); });

describe("#280 the states of the people list", () => {
  it("read failed: the reload sentence, not the empty one", () => {
    mount({ staff: [], staffError: true }); openRobin();
    expect(screen.getByTestId("us-link-read-error").textContent).toContain("The people could not be read");
    expect(screen.queryByTestId("us-link-empty")).toBeNull();
  });
  it("empty list: 'No MSP staff member can be chosen yet.', the create hint and a People link; never the read-failed sentence", () => {
    mount({ staff: [], staffError: false }); openRobin();
    const box = screen.getByTestId("us-link-empty");
    expect(box.textContent).toContain("No MSP staff member can be chosen yet.");
    expect(box.textContent).toContain("Create a staff member from this login");
    expect(box.querySelector('a[href="/people"]')).not.toBeNull();
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });
  it("everybody is already linked or inactive: the same empty sentence", () => {
    mount({ staff: [{ id: "ct_a", name: "Ann Staff", kind: "INTERNAL", active: true }, { id: "ct_b", name: "Old Staff", kind: "INTERNAL", active: false }], holders: [{ id: "usr_x", name: "Xavi", contactId: "ct_a" }] }); openRobin();
    expect(screen.getByTestId("us-link-empty").textContent).toContain("No MSP staff member can be chosen yet.");
  });
  it("somebody can be chosen: neither sentence", () => {
    mount(); openRobin();
    expect(screen.queryByTestId("us-link-empty")).toBeNull();
    expect(screen.queryByTestId("us-link-read-error")).toBeNull();
  });
});

describe("#281 create a staff member from this login", () => {
  it("shows the login's name and masked e-mail, the Slack id format help and the button; the picker stays", () => {
    mount(); openRobin();
    const area = screen.getByTestId("us-create-area");
    expect(area.textContent).toContain("Create a staff member from this login");
    expect(area.textContent).toContain("Robin Operator");
    expect(area.textContent).toContain("r•••@msp.example");
    expect(area.textContent).toContain("Copy member ID");
    expect(screen.getByTestId("us-create-btn").textContent).toBe("Create and link");
    expect(screen.getByTestId("us-link-select")).toBeTruthy();
  });
  it("not on your own row (Link… stays off with its note) and not for a portal user", () => {
    mount();
    const own = rowOf("Me Admin").querySelector('[data-testid="us-act-link"]')!;
    expect(own.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(own);
    expect(screen.queryByTestId("us-create-area")).toBeNull();
    expect(rowOf("Me Admin").textContent).toContain("You can't link or unlink your own login. Ask another admin.");
    expect(rowOf("Yuna Seo").querySelector('[data-testid="us-act-link"]')).toBeNull();
  });
  it("a login that is already linked (Change…) has no create area", () => {
    mount({ users: [ME, { ...base, contactId: "ct_a", contactName: "Ann Staff" }] }); openRobin();
    expect(screen.queryByTestId("us-create-area")).toBeNull();
  });
  it("a Slack id that does not start with U is refused in the dialog; nothing is sent", () => {
    mount(); openRobin();
    fireEvent.change(screen.getByTestId("us-create-slack"), { target: { value: "bob" } });
    fireEvent.click(screen.getByTestId("us-create-btn"));
    expect(h.create).not.toHaveBeenCalled();
    expect(screen.getByTestId("us-create-error").textContent).toContain("U");
  });
  it("success, verified by Google: the dialog closes and the notice says so", async () => {
    h.create.mockResolvedValue({ ok: true, data: { contactId: "ct_new", emailVerified: true } });
    mount(); openRobin();
    fireEvent.change(screen.getByTestId("us-create-slack"), { target: { value: " U01ABCDEF " } });
    fireEvent.click(screen.getByTestId("us-create-btn"));
    await waitFor(() => expect(screen.queryByTestId("us-create-area")).toBeNull());
    expect(h.create).toHaveBeenCalledWith("usr_robin", { slackUserId: "U01ABCDEF" });
    expect(screen.getByTestId("us-result").textContent).toContain("E-mail verified by Google sign-in");
    expect(h.refresh).toHaveBeenCalled();
  });
  it("success without Google: 'E-mail not verified yet'; no Slack id sends an empty body", async () => {
    h.create.mockResolvedValue({ ok: true, data: { contactId: "ct_new", emailVerified: false } });
    mount(); openRobin();
    fireEvent.click(screen.getByTestId("us-create-btn"));
    await waitFor(() => expect(screen.getByTestId("us-result").textContent).toContain("E-mail not verified yet"));
    expect(h.create).toHaveBeenCalledWith("usr_robin", {});
  });
  it("409 ALREADY_EXISTS: stays open, says 'Link that one instead' with a People link", async () => {
    h.create.mockResolvedValue({ ok: false, code: "ALREADY_EXISTS", message: "A staff member with this e-mail already exists. Link that one instead.", requestId: "r" });
    mount(); openRobin();
    fireEvent.click(screen.getByTestId("us-create-btn"));
    const e = await screen.findByTestId("us-create-error");
    expect(e.textContent).toContain("Link that one instead");
    expect(e.querySelector('a[href="/people"]')).not.toBeNull();
    expect(screen.getByTestId("us-create-area")).toBeTruthy();
  });
  it("409 ALREADY_EXISTS on the Slack field: says the Slack user is taken", async () => {
    h.create.mockResolvedValue({ ok: false, code: "ALREADY_EXISTS", message: "x", requestId: "r", details: { fields: [{ field: "slackUserId", message: "taken" }] } });
    mount(); openRobin();
    fireEvent.click(screen.getByTestId("us-create-btn"));
    expect((await screen.findByTestId("us-create-error")).textContent).toContain("Slack");
  });
  it("USER_INACTIVE is worded plainly", async () => {
    h.create.mockResolvedValue({ ok: false, code: "USER_INACTIVE", message: "x", requestId: "r" });
    mount(); openRobin();
    fireEvent.click(screen.getByTestId("us-create-btn"));
    expect((await screen.findByTestId("us-create-error")).textContent).toMatch(/disabled|inactive/i);
  });
});
