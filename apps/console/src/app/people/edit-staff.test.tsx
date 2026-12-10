/**
 * People › MSP staff › "Edit…" and "Mark Slack verified…" (#306; PATCH /contacts/{id}, POST /contacts/{id}/verify { channel: "SLACK", method: "manual", note? }).
 * Assumed: component EditStaff({ person }: { person: PersonRow }) in ./EditStaff (button "Edit…" opens a ConfirmDialog; a value that is there is shown masked,
 * Slack as "Set"/"Not set"; a Remove checkbox for each channel that has a value); component VerifyStaffSlack({ id, name }) in ./VerifySlack (button "Mark Slack verified…");
 * server actions updateStaffContact(id, { name?, email?, phone?, slackUserId?, remove? }) and markStaffSlackVerified(id, note?) in ./actions.
 * Test ids: pp-edit-btn, pp-edit-name, pp-edit-email, pp-edit-phone, pp-edit-slack (inputs); pp-edit-remove-email, pp-edit-remove-phone, pp-edit-remove-slack (checkboxes);
 * pp-edit-warning; pp-edit-slack-error, pp-edit-phone-error (beside the field); pp-edit-error (the rest); pp-slack-verify-btn, pp-slack-verify-note, pp-slack-verify-error.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PersonRow } from "@/lib/people-view";

const h = vi.hoisted(() => ({ update: vi.fn(), mark: vi.fn(), refresh: vi.fn(), toast: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh, push: vi.fn(), replace: vi.fn() }), usePathname: () => "/people" }));
vi.mock("./actions", () => ({
  addStaffContact: vi.fn(), markStaffEmailVerified: vi.fn(),
  updateStaffContact: (...a: unknown[]) => (h.update as (...x: unknown[]) => unknown)(...a),
  markStaffSlackVerified: (...a: unknown[]) => (h.mark as (...x: unknown[]) => unknown)(...a),
}));

import { ShellContext, type ShellApi } from "@/components/ShellContext";

const sora = (o: Partial<PersonRow> = {}): PersonRow => ({
  id: "ct_sora", name: "Sora Yoon", emailMasked: "s•••@msp.example", phoneMasked: "010-••••-5555",
  channels: { SLACK: "VERIFIED", EMAIL: "VERIFIED", SMS: "UNVERIFIED", VOICE: "UNVERIFIED" }, ...o,
});
const eunji = (): PersonRow => ({ id: "ct_eunji", name: "Eunji Kwon", emailMasked: "e•••@msp.example", phoneMasked: null, channels: { EMAIL: "VERIFIED" } });

const shell = (ui: React.ReactNode) => (
  <ShellContext.Provider value={{ user: { id: "usr_me", name: "Me", role: "ADMIN" }, toast: h.toast, clearToast: vi.fn() } as unknown as ShellApi}>{ui}</ShellContext.Provider>
);
const mountEdit = async (p: PersonRow) => {
  const { EditStaff } = await import("./EditStaff");
  const r = render(shell(<EditStaff person={p} />));
  fireEvent.click(screen.getByTestId("pp-edit-btn"));
  return r;
};
const confirm = async () => {
  await new Promise((r) => setTimeout(r, 700));
  fireEvent.click(document.querySelector('button[data-role="confirm"]')!);
};
const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });

beforeEach(() => { h.update.mockReset(); h.mark.mockReset(); h.refresh.mockReset(); h.toast.mockReset(); });

describe("EditStaff: the warning before saving", () => {
  it("a verified Slack and a value typed in the Slack field: the warning says Slack will need action", async () => {
    await mountEdit(sora());
    expect(screen.queryByTestId("pp-edit-warning")).toBeNull();
    type("pp-edit-slack", "U0FXSORA01");
    expect(screen.getByTestId("pp-edit-warning").textContent).toContain("Slack: Needs action: not verified");
  });
  it("no input: no warning, also after the field was filled and emptied", async () => {
    await mountEdit(sora());
    type("pp-edit-slack", "U0FXSORA01");
    type("pp-edit-slack", "");
    expect(screen.queryByTestId("pp-edit-warning")).toBeNull();
  });
});

describe("EditStaff: what the dialog shows after a refusal", () => {
  it("ALREADY_EXISTS without details: the error is beside the Slack field; the dialog and the input stay", async () => {
    h.update.mockResolvedValue({ ok: false, code: "ALREADY_EXISTS", message: "This Slack user is already a contact.", requestId: "r" });
    await mountEdit(eunji());
    type("pp-edit-slack", "U0E2EEUNJI7");
    await confirm();
    const e = await screen.findByTestId("pp-edit-slack-error");
    expect((e.textContent ?? "").trim().length).toBeGreaterThan(0);
    expect(screen.queryByTestId("confirm-dialog")).not.toBeNull();
    expect((screen.getByTestId("pp-edit-slack") as HTMLInputElement).value).toBe("U0E2EEUNJI7");
    expect(h.update).toHaveBeenCalledTimes(1);
  });
  it("VALIDATION_FAILED on field phone: the error is beside the phone field", async () => {
    h.update.mockResolvedValue({ ok: false, code: "VALIDATION_FAILED", message: "Validation failed.", requestId: "r", details: { fields: [{ field: "phone", message: "phone is not valid." }] } });
    await mountEdit(sora());
    type("pp-edit-phone", "abc");
    await confirm();
    expect((await screen.findByTestId("pp-edit-phone-error")).textContent).toContain("phone is not valid.");
    expect(screen.queryByTestId("confirm-dialog")).not.toBeNull();
  });
  it("FORBIDDEN: pp-edit-error says only an admin with access to all customers can do this", async () => {
    h.update.mockResolvedValue({ ok: false, code: "FORBIDDEN", message: "no", requestId: "r" });
    await mountEdit(sora());
    type("pp-edit-slack", "U0FXSORA01");
    await confirm();
    expect((await screen.findByTestId("pp-edit-error")).textContent).toContain("Only an admin with access to all customers");
  });
});

describe("EditStaff: the last way to reach a person", () => {
  it("every channel with a value marked Remove and no new value: the action is not called, the dialog says to keep one", async () => {
    await mountEdit(sora());
    for (const k of ["email", "phone", "slack"]) fireEvent.click(screen.getByTestId(`pp-edit-remove-${k}`));
    await confirm();
    expect((await screen.findByTestId("pp-edit-error")).textContent).toContain("Keep at least one way to reach them");
    expect(h.update).not.toHaveBeenCalled();
  });
  it("a new value for one of them is enough: the action is called with remove for the other two", async () => {
    h.update.mockResolvedValue({ ok: true, data: { verificationReset: ["SLACK"] } });
    await mountEdit(sora());
    for (const k of ["email", "phone"]) fireEvent.click(screen.getByTestId(`pp-edit-remove-${k}`));
    type("pp-edit-slack", "U0FXSORA01");
    await confirm();
    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    const [id, body] = h.update.mock.calls[0] as [string, { slackUserId?: string; remove?: string[] }];
    expect(id).toBe("ct_sora");
    expect(body.slackUserId).toBe("U0FXSORA01");
    expect([...(body.remove ?? [])].sort()).toEqual(["email", "phone"]);
  });
});

describe("what the HTML holds (D-35)", () => {
  it("EditStaff and VerifyStaffSlack: the masked values and 'Set' or 'Not set', never an original value", async () => {
    await mountEdit(sora());
    const { VerifyStaffSlack } = await import("./VerifySlack");
    render(shell(<VerifyStaffSlack id="ct_sora" name="Sora Yoon" />));
    fireEvent.click(screen.getByTestId("pp-slack-verify-btn"));
    const html = document.body.innerHTML;
    for (const secret of ["U0FXSORA00", "sora@msp.example"]) expect(html, secret).not.toContain(secret);
    expect(html).not.toMatch(/010-5555-\d{4}/);
    expect(html).toContain("s•••@msp.example");
    expect(html).toContain("010-••••-5555");
    expect(html).toContain("Set");
  });
  it("a person without a phone reads 'Not set'", async () => {
    await mountEdit(eunji());
    expect(screen.getByTestId("confirm-dialog").textContent).toContain("Not set");
    expect(document.body.innerHTML).toContain("e•••@msp.example");
  });
});

describe("VerifyStaffSlack", () => {
  const mount = async () => {
    const { VerifyStaffSlack } = await import("./VerifySlack");
    return render(shell(<VerifyStaffSlack id="ct_eunji" name="Eunji Kwon" />));
  };
  it("the button reads 'Mark Slack verified…'; confirm sends the id and the note; the page is read again", async () => {
    h.mark.mockResolvedValue({ ok: true, data: { verified: true } });
    await mount();
    expect(screen.getByTestId("pp-slack-verify-btn").textContent).toBe("Mark Slack verified…");
    fireEvent.click(screen.getByTestId("pp-slack-verify-btn"));
    fireEvent.change(screen.getByTestId("pp-slack-verify-note"), { target: { value: "Asked in person" } });
    await confirm();
    await waitFor(() => expect(screen.queryByTestId("confirm-dialog")).toBeNull());
    expect(h.mark).toHaveBeenCalledWith("ct_eunji", "Asked in person");
    expect(h.refresh).toHaveBeenCalled();
  });
  it("a refusal stays in the dialog as an alert", async () => {
    h.mark.mockResolvedValue({ ok: false, code: "FORBIDDEN", message: "no", requestId: "r" });
    await mount();
    fireEvent.click(screen.getByTestId("pp-slack-verify-btn"));
    await confirm();
    expect((await screen.findByTestId("pp-slack-verify-error")).getAttribute("role")).toBe("alert");
    expect(screen.queryByTestId("confirm-dialog")).not.toBeNull();
  });
});
