/**
 * Settings › Users › Add user (#281, POST /users { staffContact }) and the "Not linked" warning in the list.
 * Assumed: addUserAccount takes `staffContact?: { slackUserId?: string }` for staff; UserItem.contactActive; helper notLinkedWarning(user) in lib/users.
 * Test ids: us-staffcontact (checkbox), us-staffcontact-why, us-staffcontact-slack, us-add-error, us-notlinked.
 * Facts behind the warning words (services/monitor/src/digest.ts pickEmailRecipients, recipients.ts resolveTargets): the summary e-mail copy goes only to an active
 * staff Contact that an ACTIVE login is linked to; the watcher's fallback to admins is the same (an admin without such a Contact is skipped). A Contact placed
 * directly in an MSP rotation can still be paged, whatever a login says, so the words never say "no alerts".
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserItem } from "@/lib/api/types";
import { notLinkedWarning } from "@/lib/users";

const h = vi.hoisted(() => ({ add: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh, push: vi.fn(), replace: vi.fn() }), usePathname: () => "/settings/users" }));
vi.mock("./actions", () => ({ addUserAccount: h.add, changeUserAccount: vi.fn(), linkUserContact: vi.fn(), createStaffContactForUser: vi.fn() }));

import { ShellContext, type ShellApi } from "@/components/ShellContext";
import { UsersScreen } from "./UsersScreen";

const U = (o: Partial<UserItem>): UserItem => ({ id: "usr_x", name: "Robin Operator", kind: "INTERNAL", customerId: null, role: "OPERATOR", status: "ACTIVE", emailMasked: "r•••@msp.example", googleBound: false, lastLoginAt: null, createdAt: "2026-10-01T00:00:00Z", contactId: null, contactName: null, contactActive: false, ...o });
const Screen = UsersScreen as unknown as (p: Record<string, unknown>) => React.JSX.Element;
const mount = (users: UserItem[] = [U({})]) => render(
  <ShellContext.Provider value={{ user: { id: "usr_me", name: "Me", role: "ADMIN" }, toast: vi.fn(), clearToast: vi.fn() } as unknown as ShellApi}>
    <Screen users={users} customers={[{ id: "cus_a", name: "Mirae Pay", status: "ACTIVE" }]} staff={[]} holders={[]} meId="usr_me" activeAdmins={2} fenceDomains={["msp.example"]} filters={{ kind: "", customerId: "", status: "", role: "" }} />
  </ShellContext.Provider>,
);
const openAdd = () => fireEvent.click(screen.getByTestId("us-add"));
const fillStaff = () => {
  fireEvent.change(screen.getByTestId("us-name-in"), { target: { value: "New Hire" } });
  fireEvent.change(screen.getByTestId("us-email-in"), { target: { value: "new.hire@msp.example" } });
  fireEvent.click(screen.getByTestId("us-newrole-OPERATOR"));
};
beforeEach(() => { h.add.mockReset(); h.refresh.mockReset(); });

describe("Add user: also add them as a staff member", () => {
  it("staff: a checkbox, on by default, with the reason and the Slack id (same help as the Link dialog)", () => {
    mount(); openAdd();
    const box = screen.getByTestId("us-staffcontact") as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.closest("label")!.textContent).toContain("Also add them as a staff member on People (recommended)");
    // no role chosen yet: the admin-only sentence is not there
    expect(screen.getByTestId("us-staffcontact-why").textContent).toBe("Without it they get no summary e-mail, and they are not on People at all, so they can't be put on a shift. You can also do it later with Link… in this list.");
    expect(screen.getByTestId("us-staffcontact-slack")).toBeTruthy();
    expect(screen.getByTestId("us-add-form").textContent).toContain("Copy member ID");
    expect(screen.getByTestId("us-add-form").textContent).toContain("Without it, Slack pages can't reach them.");
  });
  it("portal user: none of it", () => {
    mount(); openAdd();
    fireEvent.click(screen.getByTestId("us-kind-portal"));
    expect(screen.queryByTestId("us-staffcontact")).toBeNull();
    expect(screen.queryByTestId("us-staffcontact-slack")).toBeNull();
  });
  it("on, no Slack id: staffContact {} is sent", async () => {
    h.add.mockResolvedValue({ ok: true, data: { name: "New Hire", role: "OPERATOR", kind: "INTERNAL" } });
    mount(); openAdd(); fillStaff();
    fireEvent.click(screen.getByTestId("us-submit"));
    await waitFor(() => expect(h.add).toHaveBeenCalledTimes(1));
    expect(h.add).toHaveBeenLastCalledWith({ email: "new.hire@msp.example", name: "New Hire", kind: "INTERNAL", role: "OPERATOR", staffContact: {} });
  });
  it("on, with a Slack id: { slackUserId } (trimmed)", async () => {
    h.add.mockResolvedValue({ ok: true, data: { name: "New Hire", role: "OPERATOR", kind: "INTERNAL" } });
    mount(); openAdd(); fillStaff();
    fireEvent.change(screen.getByTestId("us-staffcontact-slack"), { target: { value: " U01ABCDEF " } });
    fireEvent.click(screen.getByTestId("us-submit"));
    await waitFor(() => expect(h.add).toHaveBeenCalledTimes(1));
    expect(h.add.mock.calls[0]![0]).toMatchObject({ staffContact: { slackUserId: "U01ABCDEF" } });
  });
  it("off: nothing about staffContact is sent (as before) and the Slack field is gone", async () => {
    h.add.mockResolvedValue({ ok: true, data: { name: "New Hire", role: "OPERATOR", kind: "INTERNAL" } });
    mount(); openAdd(); fillStaff();
    fireEvent.click(screen.getByTestId("us-staffcontact"));
    expect(screen.queryByTestId("us-staffcontact-slack")).toBeNull();
    fireEvent.click(screen.getByTestId("us-submit"));
    await waitFor(() => expect(h.add).toHaveBeenCalled());
    expect(h.add.mock.calls[0]![0]).toEqual({ email: "new.hire@msp.example", name: "New Hire", kind: "INTERNAL", role: "OPERATOR" });
  });
  it("a Slack id that is not a member id is refused in the form; nothing is sent", () => {
    mount(); openAdd(); fillStaff();
    fireEvent.change(screen.getByTestId("us-staffcontact-slack"), { target: { value: "bob" } });
    fireEvent.click(screen.getByTestId("us-submit"));
    expect(h.add).not.toHaveBeenCalled();
    expect(screen.getByTestId("us-add-error").textContent).toContain("starts with U");
  });
  it("409 on email: says nobody was added, finds that person on People and links with Link…; the form stays", async () => {
    h.add.mockResolvedValue({ ok: false, code: "ALREADY_EXISTS", message: "A staff member with this e-mail already exists. Link that one instead.", requestId: "r", details: { fields: [{ field: "email", message: "m" }] } });
    mount(); openAdd(); fillStaff();
    fireEvent.click(screen.getByTestId("us-submit"));
    const e = await screen.findByTestId("us-add-error");
    expect(e.textContent).toContain("A staff member with this e-mail already exists. Nobody was added.");
    expect(e.textContent).toContain("Find them on People, add the user without “Also add them as a staff member”, then use Link… in this list.");
    expect(e.querySelector('a[href="/people"]')).not.toBeNull();
  });
  it("409 on the Slack id: says the Slack user is taken; the plain user-exists message keeps its old words", async () => {
    h.add.mockResolvedValue({ ok: false, code: "ALREADY_EXISTS", message: "x", requestId: "r", details: { fields: [{ field: "slackUserId", message: "m" }] } });
    mount(); openAdd(); fillStaff();
    fireEvent.click(screen.getByTestId("us-submit"));
    expect((await screen.findByTestId("us-add-error")).textContent).toContain("Slack");
    expect((await screen.findByTestId("us-add-error")).textContent).toContain("Nobody was added.");
  });
});

describe("QA round 2 of #290", () => {
  it("'not an alert fallback for admins' only when the Admin role is chosen", () => {
    mount(); openAdd();
    fireEvent.click(screen.getByTestId("us-newrole-OPERATOR"));
    expect(screen.getByTestId("us-staffcontact-why").textContent).not.toContain("alert fallback");
    fireEvent.click(screen.getByTestId("us-newrole-ADMIN"));
    expect(screen.getByTestId("us-staffcontact-why").textContent).toBe("Without it they get no summary e-mail and are not an alert fallback for admins, and they are not on People at all, so they can't be put on a shift. You can also do it later with Link… in this list.");
  });
  it("the result ends with what to do for the summary copies: confirm the e-mail on People and check the company domain", async () => {
    h.add.mockResolvedValue({ ok: true, data: { name: "New Hire", role: "OPERATOR", kind: "INTERNAL" } });
    mount(); openAdd(); fillStaff();
    fireEvent.click(screen.getByTestId("us-submit"));
    await waitFor(() => expect(screen.getByTestId("us-result").textContent).toContain("Also added to People as a staff member."));
    expect(screen.getByTestId("us-result").textContent).toContain("Also added to People as a staff member. For summary e-mail copies, confirm their e-mail on People (Mark e-mail verified…) and make sure it is on the company domain.");
  });
});

describe("the list: Not linked", () => {
  it("notLinkedWarning: only for an ACTIVE staff login; none or a deactivated contact warns, a linked active one does not", () => {
    expect(notLinkedWarning(U({}))).toMatch(/^No staff member linked: /);
    expect(notLinkedWarning(U({ contactId: "ct_a", contactName: "A", contactActive: false }))).toMatch(/^Linked staff member is deactivated: /);
    expect(notLinkedWarning(U({ contactId: "ct_a", contactName: "A", contactActive: true }))).toBeNull();
    expect(notLinkedWarning(U({ contactId: "ct_a", contactName: "A", contactActive: undefined }))).toBeNull(); // an older server: no claim
    expect(notLinkedWarning(U({ status: "DISABLED" }))).toBeNull();
    expect(notLinkedWarning(U({ status: "PENDING" }))).toBeNull();
    expect(notLinkedWarning(U({ kind: "CUSTOMER", customerId: "cus_a", role: "VIEWER" }))).toBeNull();
  });
  it("the words are exact: summary e-mail and the admin fallback, never 'no alerts'; a non-admin is not told about the fallback", () => {
    expect(notLinkedWarning(U({ role: "ADMIN" }))).toBe("No staff member linked: no summary e-mail, and not an alert fallback for admins. Use Link… to fix this.");
    expect(notLinkedWarning(U({ role: "OPERATOR" }))).toBe("No staff member linked: no summary e-mail. Use Link… to fix this.");
    expect(notLinkedWarning(U({ role: "ADMIN" }))).not.toMatch(/no alerts/i);
  });
  it("shown in the Acts as cell of an active staff row with a shape and words; not on a linked row, a disabled row or a portal row", () => {
    mount([
      U({ id: "u1", name: "Robin Operator" }),
      U({ id: "u2", name: "Ann Linked", contactId: "ct_a", contactName: "Ann Linked", contactActive: true }),
      U({ id: "u3", name: "Dana Off", status: "DISABLED" }),
      U({ id: "u4", name: "Yuna Seo", kind: "CUSTOMER", customerId: "cus_a", role: "VIEWER" }),
    ]);
    const rows = screen.getAllByTestId("us-row");
    const cell = (n: string) => rows.find((r) => r.textContent?.includes(n))!;
    expect(cell("Robin Operator").querySelector('[data-testid="us-notlinked"]')!.textContent).toContain("No staff member linked: no summary e-mail.");
    expect(cell("Robin Operator").querySelector('[data-testid="us-notlinked"] [aria-hidden="true"]')).not.toBeNull();
    for (const n of ["Ann Linked", "Dana Off", "Yuna Seo"]) expect(cell(n).querySelector('[data-testid="us-notlinked"]')).toBeNull();
  });
});
