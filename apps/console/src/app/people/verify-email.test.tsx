/**
 * People › MSP staff › "Mark e-mail verified…" (#282; POST /contacts/{id}/verify { channel: "EMAIL", method: "manual", note? }).
 * Assumed: canVerifyEmail(row, admin) in lib/people-view; component VerifyStaffEmail({ id, name, emailMasked }) in ./VerifyEmail;
 * server action markStaffEmailVerified(contactId, note?) in ./actions (ADMIN only; answers { verified: true }); mock verifyContact accepts staff ids.
 * Test ids: pp-verify-btn, pp-verify-note, pp-verify-error.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { canVerifyEmail, noSignInLinked, type PersonRow } from "@/lib/people-view";

const h = vi.hoisted(() => ({ mark: vi.fn(), refresh: vi.fn(), toast: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh, push: vi.fn(), replace: vi.fn() }), usePathname: () => "/people" }));
vi.mock("./actions", () => ({ addStaffContact: vi.fn(), markStaffEmailVerified: (...a: unknown[]) => (h.mark as (...x: unknown[]) => unknown)(...a) }));

import { ShellContext, type ShellApi } from "@/components/ShellContext";

const row = (o: Partial<PersonRow> = {}): PersonRow => ({ id: "ct_jiwoo", name: "Jiwoo Han", emailMasked: "j•••@msp.example", channels: { EMAIL: "UNVERIFIED" }, ...o });

describe("canVerifyEmail: who gets the button", () => {
  it("an admin, an e-mail that is there and not verified", () => expect(canVerifyEmail(row(), true)).toBe(true));
  it("also when the link was sent or expired (still not verified)", () => {
    expect(canVerifyEmail(row({ channels: { EMAIL: "LINK_SENT" } }), true)).toBe(true);
    expect(canVerifyEmail(row({ channels: { EMAIL: "EXPIRED" } }), true)).toBe(true);
  });
  it("not for the others, not when verified, not without an e-mail", () => {
    expect(canVerifyEmail(row(), false)).toBe(false);
    expect(canVerifyEmail(row({ channels: { EMAIL: "VERIFIED" } }), true)).toBe(false);
    expect(canVerifyEmail(row({ channels: { EMAIL: "NOT_SET" }, emailMasked: null }), true)).toBe(false);
    expect(canVerifyEmail(row({ channels: {}, emailMasked: null }), true)).toBe(false);
  });
});

describe("QA round 2: the notice after a success follows whether a sign-in is linked", () => {
  beforeEach(() => { h.mark.mockReset(); h.toast.mockReset(); });
  const run = async (linked: boolean | undefined) => {
    h.mark.mockResolvedValue({ ok: true, data: { verified: true } });
    const { VerifyStaffEmail } = await import("./VerifyEmail");
    render(
      <ShellContext.Provider value={{ user: { id: "usr_me", name: "Me", role: "ADMIN" }, toast: h.toast, clearToast: vi.fn() } as unknown as ShellApi}>
        <VerifyStaffEmail id="ct_jiwoo" name="Jiwoo Han" emailMasked="j•••@msp.example" signInLinked={linked} />
      </ShellContext.Provider>,
    );
    fireEvent.click(screen.getByTestId("pp-verify-btn"));
    await new Promise((r) => setTimeout(r, 700));
    fireEvent.click(document.querySelector('button[data-role="confirm"]')!);
    await waitFor(() => expect(h.toast).toHaveBeenCalled());
    return h.toast.mock.calls[0]! as [string, { href?: string } | undefined];
  };
  it("linked: 'Summary copies now apply, if their sign-in is active and the address is on the company domain.' and no 'also need a sign-in' nor a Settings link", async () => {
    const [text, action] = await run(true);
    expect(text).toContain("Summary copies now apply, if their sign-in is active and the address is on the company domain.");
    expect(text).not.toContain("also need a sign-in linked");
    expect(action).toBeUndefined();
  });
  it("not linked (and unknown): the old sentence with the link to Settings › Users", async () => {
    const [text, action] = await run(false);
    expect(text).toContain("For summary copies they also need a sign-in linked to them (Settings › Users).");
    expect(action).toMatchObject({ href: "/settings/users" });
  });
});

describe("QA P2: noSignInLinked (needs GET /users; unknown = no statement)", () => {
  it("true only when the linked ids are known and this person is not among them", () => {
    expect(noSignInLinked(row(), new Set(["ct_haeun"]))).toBe(true);
    expect(noSignInLinked(row(), new Set(["ct_jiwoo"]))).toBe(false);
    expect(noSignInLinked(row(), undefined)).toBe(false);
  });
});

describe("the dialog", () => {
  beforeEach(() => { h.mark.mockReset(); h.refresh.mockReset(); h.toast.mockReset(); });
  const mount = async () => {
    const { VerifyStaffEmail } = await import("./VerifyEmail");
    return render(
      <ShellContext.Provider value={{ user: { id: "usr_me", name: "Me", role: "ADMIN" }, toast: h.toast, clearToast: vi.fn() } as unknown as ShellApi}>
        <VerifyStaffEmail id="ct_jiwoo" name="Jiwoo Han" emailMasked="j•••@msp.example" />
      </ShellContext.Provider>,
    );
  };
  it("shows the name, the masked address and the warning; the note is optional", async () => {
    await mount();
    fireEvent.click(screen.getByTestId("pp-verify-btn"));
    const d = screen.getByTestId("confirm-dialog");
    expect(screen.getByTestId("pp-verify-btn").textContent).toBe("Mark e-mail verified…");
    expect(d.textContent).toContain("Jiwoo Han");
    expect(d.textContent).toContain("j•••@msp.example");
    expect(d.textContent).toContain("Only do this if you know this address belongs to this person.");
    expect(screen.getByTestId("pp-verify-note")).toBeTruthy();
  });
  it("QA P1: the words are the real rule: sends nothing; copies need a linked sign-in, a verified e-mail and the company domain; the note is saved in the audit log", async () => {
    await mount();
    fireEvent.click(screen.getByTestId("pp-verify-btn"));
    const t = screen.getByTestId("confirm-dialog").textContent!;
    expect(t).toContain("This sends nothing.");
    expect(t).toContain("Summary e-mail copies go to staff whose sign-in is linked to this person (Settings › Users › Link…) and active, whose e-mail is verified and on the company domain.");
    expect(t).not.toContain("Verified staff e-mail addresses receive copies");
    expect(t).toContain("audit log");
  });
  it("QA P1: the notice after a success tells that a linked sign-in is also needed, with a link to Settings › Users", async () => {
    h.mark.mockResolvedValue({ ok: true, data: { verified: true } });
    await mount();
    fireEvent.click(screen.getByTestId("pp-verify-btn"));
    await new Promise((r) => setTimeout(r, 700));
    fireEvent.click(document.querySelector('button[data-role="confirm"]')!);
    await waitFor(() => expect(h.toast).toHaveBeenCalled());
    const [text, action] = h.toast.mock.calls[0]!;
    expect(text).toContain("For summary copies they also need a sign-in linked to them (Settings › Users).");
    expect(action).toMatchObject({ href: "/settings/users" });
  });
  it("confirm sends the id and the note; the dialog closes, the page is read again, the notice says so", async () => {
    h.mark.mockResolvedValue({ ok: true, data: { verified: true } });
    await mount();
    fireEvent.click(screen.getByTestId("pp-verify-btn"));
    fireEvent.change(screen.getByTestId("pp-verify-note"), { target: { value: "Asked in person" } });
    await new Promise((r) => setTimeout(r, 700));
    fireEvent.click(document.querySelector('button[data-role="confirm"]')!);
    await waitFor(() => expect(screen.queryByTestId("confirm-dialog")).toBeNull());
    expect(h.mark).toHaveBeenCalledWith("ct_jiwoo", "Asked in person");
    expect(h.refresh).toHaveBeenCalled();
    expect(h.toast.mock.calls[0]![0]).toContain("Jiwoo Han");
  });
  it("a refusal stays in the dialog as an alert", async () => {
    h.mark.mockResolvedValue({ ok: false, code: "FORBIDDEN", message: "no", requestId: "r" });
    await mount();
    fireEvent.click(screen.getByTestId("pp-verify-btn"));
    await new Promise((r) => setTimeout(r, 700));
    fireEvent.click(document.querySelector('button[data-role="confirm"]')!);
    expect((await screen.findByTestId("pp-verify-error")).getAttribute("role")).toBe("alert");
    expect(screen.queryByTestId("confirm-dialog")).not.toBeNull();
  });
});

