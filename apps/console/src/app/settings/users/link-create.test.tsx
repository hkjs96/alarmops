/**
 * Settings › Users › Link: (#280) a failed read of the people, an empty list and a list where nobody can be chosen are different
 * sentences; (#281) "Create a staff member from this sign-in" in the dialog of a staff login (not on your own row, not on a portal user).
 * Assumed: UsersScreen takes `staffError?: boolean`; action createStaffContactForUser(userId, { slackUserId? }) in ./actions.
 * Test ids: us-link-read-error, us-link-empty, us-create-area, us-create-slack, us-create-btn, us-create-error, us-result.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserItem } from "@/lib/api/types";

const h = vi.hoisted(() => ({ create: vi.fn(), link: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh, push: vi.fn(), replace: vi.fn() }), usePathname: () => "/settings/users" }));
vi.mock("./actions", () => ({ addUserAccount: vi.fn(), changeUserAccount: vi.fn(), linkUserContact: h.link, createStaffContactForUser: h.create }));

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

beforeEach(() => { h.create.mockReset(); h.link.mockReset(); h.refresh.mockReset(); });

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
    expect(box.textContent).toContain("Create a staff member from this sign-in");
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
    expect(area.textContent).toContain("Create a staff member from this sign-in");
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
    expect(rowOf("Me Admin").textContent).toContain("You can't link or unlink your own sign-in. Ask another admin.");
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

describe("QA review of #286: wording", () => {
  it("one always-visible line under the title says what linking is for", () => {
    mount(); openRobin();
    expect(screen.getByTestId("us-link-purpose").textContent).toBe("Linking connects this sign-in to a staff member on the People page, so they are recognised when they sign in (their own shifts and contact numbers) and get the summary e-mail copies (they also need a verified company e-mail).");
    expect(screen.getByTestId("us-link-purpose").textContent).not.toMatch(/pages|reach them/);
  });
  it("one term in the dialog: 'staff member' (no 'person' in the title, label, placeholder or hint)", () => {
    mount(); openRobin();
    const d = screen.getByTestId("confirm-dialog");
    expect(d.querySelector("h3")!.textContent).toBe("Link Robin Operator to a staff member");
    expect(d.querySelector('label[for="us-link-select"]')!.textContent).toBe("Staff member");
    expect(screen.getByTestId("us-link-select").textContent).toContain("Choose a staff member…");
    expect(d.textContent).not.toMatch(/\bperson\b/i);
  });
  it("the Slack field says why: without it Slack can't reach them; empty = add it later on People", () => {
    mount(); openRobin();
    expect(screen.getByTestId("us-create-why").textContent).toBe("Without it, Slack pages can't reach them. Leave it empty to add it later on People.");
  });
  it("a taken staff member reads 'already linked to sign-in <name>', not like a self-reference", () => {
    mount({ holders: [{ id: "usr_x", name: "Xavi Login", contactId: "ct_a" }] }); openRobin();
    const opt = Array.from(screen.getByTestId("us-link-select").querySelectorAll("option")).find((o) => o.textContent?.includes("Ann Staff"))!;
    expect(opt.textContent).toBe("Ann Staff — already linked to sign-in Xavi Login");
    expect(opt.hasAttribute("disabled")).toBe(true);
  });
  it("the empty sentence says 'deactivated', not 'inactive'", () => {
    mount({ staff: [] }); openRobin();
    const t = screen.getByTestId("us-link-empty").textContent!;
    expect(t).toContain("deactivated");
    expect(t).not.toContain("inactive");
  });
  it("same e-mail exists: tells what to do when they are greyed out", async () => {
    h.create.mockResolvedValue({ ok: false, code: "ALREADY_EXISTS", message: "x", requestId: "r" });
    mount(); openRobin();
    fireEvent.click(screen.getByTestId("us-create-btn"));
    const t = (await screen.findByTestId("us-create-error")).textContent!;
    expect(t).toContain("If they are greyed out in the list, they already have another sign-in: unlink that sign-in first.");
  });
  it("success without Google: the next step is on People › Mark e-mail verified…, with a link; the names are not repeated as 'acts as'", async () => {
    h.create.mockResolvedValue({ ok: true, data: { contactId: "ct_new", emailVerified: false } });
    mount(); openRobin();
    fireEvent.click(screen.getByTestId("us-create-btn"));
    await waitFor(() => expect(screen.getByTestId("us-result").textContent).toContain("E-mail not verified yet"));
    const r = screen.getByTestId("us-result");
    expect(r.textContent).toContain("Robin Operator is now on People as a staff member and this sign-in acts as them.");
    expect(r.textContent).toContain("Next: confirm the e-mail on People (Mark e-mail verified…) so they receive summary copies.");
    expect(r.querySelector('a[href="/people"]')).not.toBeNull();
    expect(r.textContent).not.toContain("now acts as Robin Operator");
  });
  it("success with Google: no 'Next' step", async () => {
    h.create.mockResolvedValue({ ok: true, data: { contactId: "ct_new", emailVerified: true } });
    mount(); openRobin();
    fireEvent.click(screen.getByTestId("us-create-btn"));
    await waitFor(() => expect(screen.getByTestId("us-result").textContent).toContain("E-mail verified by Google sign-in"));
    expect(screen.getByTestId("us-result").textContent).not.toContain("Next:");
  });
});

describe("QA round 2 of #286: the pick path says the next step too", () => {
  const pickAnn = async (ann: Record<string, unknown>) => {
    h.link.mockResolvedValue({ ok: true, data: {} });
    mount({ staff: [{ id: "ct_a", name: "Ann Staff", kind: "INTERNAL", active: true, ...ann }] }); openRobin();
    fireEvent.change(screen.getByTestId("us-link-select"), { target: { value: "ct_a" } });
    await new Promise((r) => setTimeout(r, 700));
    fireEvent.click(document.querySelector('button[data-role="confirm"]')!);
    await waitFor(() => expect(screen.getByTestId("us-result").textContent).toContain("now acts as Ann Staff"));
    return screen.getByTestId("us-result");
  };
  it("e-mail not verified: 'Next: confirm the e-mail on People (Mark e-mail verified…) …' with an Open People link; 'next page load' comes last", async () => {
    const r = await pickAnn({ emailUnverified: true });
    expect(r.textContent).toContain("Next: confirm the e-mail on People (Mark e-mail verified…) so they receive summary copies.");
    expect(r.textContent!.indexOf("Next:")).toBeLessThan(r.textContent!.indexOf("It applies from their next page load."));
    expect(r.querySelector('a[href="/people"]')).not.toBeNull();
  });
  it("e-mail verified: no 'Next' and no link", async () => {
    const r = await pickAnn({ emailUnverified: false });
    expect(r.textContent).not.toContain("Next:");
    expect(r.querySelector("a")).toBeNull();
  });
  it("unknown: no 'Next' and no link", async () => {
    cleanup();
    const r = await pickAnn({});
    expect(r.textContent).not.toContain("Next:");
    expect(r.querySelector("a")).toBeNull();
  });
});
