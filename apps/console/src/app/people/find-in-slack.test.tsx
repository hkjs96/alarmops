/**
 * People › MSP staff › "Find in Slack…" (#398; POST /staff/{id}/slack-lookup through the server action findStaffInSlack).
 * Assumed: component FindStaffInSlack({ id, name }) in ./FindInSlack; server action findStaffInSlack(contactId) in ./actions answering { ok, data: { result, reason } } or an ActionFailure;
 * test ids pp-slack-find-btn (the button) and pp-slack-find-result (the line inside the dialog: a reason or an error, role alert); words from lib/slack-lookup (slackLookupText) and lib/msp-wide.
 * Expected from API-CONTRACT: LINKED = the link is saved; NOT_LINKED has a reason code and the dialog stays open with its words; 503 BUSY after the DM stage = a DM may already have
 * gone out, the link was not saved (and it is NOT sent again by the console); 429 RATE_LIMITED has retryAfterSec; 503 NOT_CONFIGURED; 403 FORBIDDEN / ROLE_REQUIRED.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { slackLookupText } from "@/lib/slack-lookup";
import { MSP_WIDE_FORBIDDEN } from "@/lib/msp-wide";

const h = vi.hoisted(() => ({ find: vi.fn(), refresh: vi.fn(), toast: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh, push: vi.fn(), replace: vi.fn() }), usePathname: () => "/people" }));
vi.mock("./actions", () => ({
  addStaffContact: vi.fn(), markStaffEmailVerified: vi.fn(), markStaffSlackVerified: vi.fn(), updateStaffContact: vi.fn(),
  findStaffInSlack: (...a: unknown[]) => (h.find as (...x: unknown[]) => unknown)(...a),
}));

import { ShellContext, type ShellApi } from "@/components/ShellContext";

const mount = async () => {
  const { FindStaffInSlack } = await import("./FindInSlack");
  return render(
    <ShellContext.Provider value={{ user: { id: "usr_me", name: "Me", role: "ADMIN" }, toast: h.toast, clearToast: vi.fn() } as unknown as ShellApi}>
      <FindStaffInSlack id="ct_eunji" name="Eunji Kwon" />
    </ShellContext.Provider>,
  );
};
const confirm = async () => {
  await new Promise((r) => setTimeout(r, 700)); // the confirm button of a dialog is held back for a moment
  fireEvent.click(document.querySelector('button[data-role="confirm"]')!);
};
const fail = (code: string, extra: Record<string, unknown> = {}) => ({ ok: false, code, message: "server words that must not be shown", requestId: "r1", ...extra });

beforeEach(() => { h.find.mockReset(); h.refresh.mockReset(); h.toast.mockReset(); });

describe("the button and the dialog", () => {
  it("the button opens a confirmation first: it names the person, says one Slack DM is sent, and nothing is sent before the person confirms", async () => {
    await mount();
    expect(screen.getByTestId("pp-slack-find-btn").textContent).toMatch(/Find in Slack/);
    expect(h.find).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("pp-slack-find-btn"));
    const d = screen.getByTestId("confirm-dialog").textContent!;
    expect(d).toContain("Eunji Kwon");
    expect(d).toMatch(/\bDM\b/);
    expect(d).toMatch(/\b(one|1)\b/i);
    expect(h.find).not.toHaveBeenCalled();
  });
  it("cancelling sends nothing", async () => {
    await mount();
    fireEvent.click(screen.getByTestId("pp-slack-find-btn"));
    await new Promise((r) => setTimeout(r, 700)); // a second press at the same spot is ignored for a moment
    fireEvent.click(document.querySelector('button[data-role="cancel"]')!);
    await waitFor(() => expect(screen.queryByTestId("confirm-dialog")).toBeNull());
    expect(h.find).not.toHaveBeenCalled();
  });
  it("confirm calls the action once with the contact id", async () => {
    h.find.mockResolvedValue({ ok: true, data: { result: "LINKED", reason: null } });
    await mount();
    fireEvent.click(screen.getByTestId("pp-slack-find-btn"));
    await confirm();
    await waitFor(() => expect(h.find).toHaveBeenCalledTimes(1));
    expect(h.find).toHaveBeenCalledWith("ct_eunji");
  });
});

describe("the answer", () => {
  it("LINKED: the dialog closes, a notice names the person, the page is read again", async () => {
    h.find.mockResolvedValue({ ok: true, data: { result: "LINKED", reason: null } });
    await mount();
    fireEvent.click(screen.getByTestId("pp-slack-find-btn"));
    await confirm();
    await waitFor(() => expect(screen.queryByTestId("confirm-dialog")).toBeNull());
    expect(h.toast).toHaveBeenCalledTimes(1);
    expect(h.toast.mock.calls[0]![0]).toContain("Eunji Kwon");
    expect(h.toast.mock.calls[0]![0]).toMatch(/Slack/);
    expect(h.refresh).toHaveBeenCalled();
  });
  it.each(["users_not_found", "missing_scope", "not_eligible", "already_linked", "rate_limited", "slack_error", "dm_failed", "timeout", "not_configured"])(
    "NOT_LINKED (%s): the dialog stays open and says the reason in the words of slackLookupText; no refresh, no success notice", async (reason) => {
      h.find.mockResolvedValue({ ok: true, data: { result: "NOT_LINKED", reason } });
      await mount();
      fireEvent.click(screen.getByTestId("pp-slack-find-btn"));
      await confirm();
      const line = await screen.findByTestId("pp-slack-find-result");
      expect(line.textContent).toContain(slackLookupText(reason));
      expect(screen.queryByTestId("confirm-dialog")).not.toBeNull();
      expect(h.toast).not.toHaveBeenCalled();
      expect(h.refresh).not.toHaveBeenCalled();
    });
  it("NOT_LINKED with a code the console does not know: the general sentence, not the code", async () => {
    h.find.mockResolvedValue({ ok: true, data: { result: "NOT_LINKED", reason: "brand_new_code" } });
    await mount();
    fireEvent.click(screen.getByTestId("pp-slack-find-btn"));
    await confirm();
    const line = await screen.findByTestId("pp-slack-find-result");
    expect(line.textContent).toContain(slackLookupText("brand_new_code"));
    expect(line.textContent).not.toContain("brand_new_code");
  });
  it("the timeout reason says a DM may already have gone out and never 'Nothing was changed'", async () => {
    h.find.mockResolvedValue({ ok: true, data: { result: "NOT_LINKED", reason: "timeout" } });
    await mount();
    fireEvent.click(screen.getByTestId("pp-slack-find-btn"));
    await confirm();
    const t = (await screen.findByTestId("pp-slack-find-result")).textContent!;
    expect(t).toMatch(/\bDM\b/);
    expect(t).toMatch(/\bmay\b/i);
    expect(t).not.toContain("Nothing was changed");
  });
});

describe("a refused request", () => {
  const show = async (r: unknown) => {
    h.find.mockResolvedValue(r);
    await mount();
    fireEvent.click(screen.getByTestId("pp-slack-find-btn"));
    await confirm();
    const line = await screen.findByTestId("pp-slack-find-result");
    expect(screen.queryByTestId("confirm-dialog")).not.toBeNull();
    expect(h.find).toHaveBeenCalledTimes(1); // the console never sends it again by itself
    return line;
  };
  it("503 BUSY: a DM may already have been sent, the link was not saved, try again after a moment; never 'Nothing was changed'", async () => {
    const line = await show(fail("BUSY", { details: { retryAfterSec: 1 } }));
    const t = line.textContent!;
    expect(line.getAttribute("role")).toBe("alert");
    expect(t).toMatch(/\bDM\b/);
    expect(t).toMatch(/\bmay\b/i);
    expect(t).toMatch(/\b(one|1)\b/i);
    expect(t).toMatch(/not (been )?(saved|linked|stored)/i);
    expect(t).toMatch(/try again/i);
    expect(t).not.toContain("Nothing was changed");
    expect(t).not.toContain("server words");
  });
  it("429 RATE_LIMITED: says how many seconds to wait", async () => {
    const t = (await show(fail("RATE_LIMITED", { details: { retryAfterSec: 45 } }))).textContent!;
    expect(t).toContain("45");
    expect(t).toMatch(/second/i);
  });
  it("503 NOT_CONFIGURED: says it is not configured", async () => {
    const t = (await show(fail("NOT_CONFIGURED"))).textContent!;
    expect(t).toMatch(/not (set up|configured)/i);
    expect(t).not.toContain("server words");
  });
  it.each(["FORBIDDEN", "ROLE_REQUIRED"])("403 %s: the MSP-wide sentence", async (code) => {
    expect((await show(fail(code))).textContent).toContain(MSP_WIDE_FORBIDDEN);
  });
});
