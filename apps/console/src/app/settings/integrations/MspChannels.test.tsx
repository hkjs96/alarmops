/**
 * Settings › Integrations › MSP Slack channels (#39): the states the screen shows. Actions are mocked; the words come from lib/msp-channels.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MspChannel } from "@/lib/api/types";

const act = vi.hoisted(() => ({ add: vi.fn(), update: vi.fn(), test: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: act.refresh, push: vi.fn(), replace: vi.fn() }), usePathname: () => "/settings/integrations" }));
vi.mock("./actions", () => ({ addMspChannel: act.add, updateMspChannel: act.update, sendMspChannelTest: act.test }));

import { MspChannels } from "./MspChannels";

const ch = (o: Partial<MspChannel> & { id: string }): MspChannel => ({ scope: "MSP", kind: "SLACK_BOT", slackChannelId: "C0123ABCDEF", enabled: false, verifiedAt: null, ...o });
const NEW = ch({ id: "n1", slackChannelId: "C1NEWNEWNEW" });
const LIVE = ch({ id: "l1", slackChannelId: "C2LIVELIVE1", enabled: true, verifiedAt: "2026-11-18T01:02:03Z" });
const mount = (channels: MspChannel[], error: string | null = null) => render(<MspChannels channels={channels} error={error} />);
const row = (id: string) => document.querySelector(`[data-testid="mc-row"][data-channel="${id}"]`) as HTMLElement;
// The result line is always in the DOM (empty until the action returns), so wait for its text, not for the element.
const testResult = (id: string, text: RegExp) => waitFor(() => { const r = within(row(id)).getByTestId("mc-test-result"); expect(r).toHaveTextContent(text); return r; });

beforeEach(() => { Object.values(act).forEach((f) => f.mockReset()); });
afterEach(cleanup);

describe("list states", () => {
  it("empty: says there is no MSP destination and offers the add form", () => {
    mount([]);
    expect(screen.getByTestId("mc-empty")).toHaveTextContent(/no msp channel/i);
    expect(screen.getByTestId("mc-add")).toBeEnabled();
  });
  it("a load error is a line with a way to retry, not an empty list", () => {
    mount([], "Could not load the channels. Try again.");
    expect(screen.getByTestId("mc-error")).toHaveTextContent("Could not load");
    expect(screen.queryByTestId("mc-empty")).toBeNull();
  });
  it("a verified and enabled row: shape + text for the state, 'Verified at' with the KST time", () => {
    mount([LIVE]);
    const r = row("l1");
    expect(within(r).getByTestId("mc-state")).toHaveTextContent("●Enabled");
    expect(within(r).getByTestId("mc-verified")).toHaveTextContent("Verified at 2026-11-18 10:02:03 KST");
    expect(within(r).getByTestId("mc-id")).toHaveTextContent("C2LIVELIVE1");
    expect(within(r).queryByTestId("mc-enable")).toBeNull();
    expect(within(r).getByTestId("mc-disable")).toBeEnabled();
  });
  it("a new row: Disabled, 'Not verified', and Enable is unavailable with the reason written next to it", () => {
    mount([NEW]);
    const r = row("n1");
    expect(within(r).getByTestId("mc-state")).toHaveTextContent("○Disabled");
    expect(within(r).getByTestId("mc-verified")).toHaveTextContent("Not verified");
    const enable = within(r).getByTestId("mc-enable");
    expect(enable).toHaveAttribute("aria-disabled", "true");
    expect(enable).toHaveAccessibleDescription(/send a test message first/i);
    expect(within(r).getByTestId("mc-why")).toHaveTextContent(/send a test message first/i);
    fireEvent.click(enable);
    expect(screen.queryByTestId("confirm-dialog")).toBeNull(); // nothing opens
  });
  it("says that members must be staff Admin/Operator only and that nothing goes out until a channel is enabled", () => {
    mount([NEW]);
    expect(screen.getByTestId("mc-members-note")).toHaveTextContent(/members.*admins and operators only/i);
    expect(screen.getByTestId("mc-members-note")).toHaveTextContent(/until a channel is enabled/i);
  });
  it("at the cap of 10 the add button is off and says why", () => {
    mount(Array.from({ length: 10 }, (_, i) => ch({ id: `x${i}`, slackChannelId: `C00000000${String(i).padStart(2, "0")}` })));
    expect(screen.getByTestId("mc-add")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("mc-cap")).toHaveTextContent(/10/);
  });
});

describe("add", () => {
  it("shows the format hint and refuses a bad ID in words without calling the action", async () => {
    mount([]);
    fireEvent.click(screen.getByTestId("mc-add"));
    expect(screen.getByTestId("mc-id-hint")).toHaveTextContent(/starts with C.*G/i);
    fireEvent.change(screen.getByTestId("mc-id-in"), { target: { value: "#general" } });
    fireEvent.click(screen.getByTestId("mc-submit"));
    expect(screen.getByTestId("mc-id-bad")).toHaveTextContent(/C or G/);
    expect(screen.getByTestId("mc-id-in")).toHaveAttribute("aria-invalid", "true");
    expect(act.add).not.toHaveBeenCalled();
  });
  it("a good ID is sent trimmed; the result line says it is off and not verified yet, and the list reloads", async () => {
    act.add.mockResolvedValue({ ok: true, data: NEW });
    mount([]);
    fireEvent.click(screen.getByTestId("mc-add"));
    fireEvent.change(screen.getByTestId("mc-id-in"), { target: { value: " C1NEWNEWNEW " } });
    fireEvent.click(screen.getByTestId("mc-submit"));
    await waitFor(() => expect(act.add).toHaveBeenCalledWith("C1NEWNEWNEW"));
    await waitFor(() => expect(screen.getByTestId("mc-result")).toHaveTextContent(/added.*off.*not verified.*send a test message/i));
    expect(act.refresh).toHaveBeenCalled();
  });
  it("a refusal (duplicate) is shown in the form where the focus goes", async () => {
    act.add.mockResolvedValue({ ok: false, code: "ALREADY_EXISTS", message: "", requestId: "" });
    mount([]);
    fireEvent.click(screen.getByTestId("mc-add"));
    fireEvent.change(screen.getByTestId("mc-id-in"), { target: { value: "C1NEWNEWNEW" } });
    fireEvent.click(screen.getByTestId("mc-submit"));
    const e = await screen.findByTestId("mc-form-error");
    expect(e).toHaveTextContent(/already in the list/i);
    expect(e).toHaveAttribute("role", "alert");
  });
});

describe("send a test message", () => {
  it("success: the row says verified and Enable becomes possible after the reload", async () => {
    act.test.mockResolvedValue({ ok: true, data: { ok: true, verifiedAt: "2026-11-18T01:02:03Z" } });
    mount([NEW]);
    fireEvent.click(within(row("n1")).getByTestId("mc-test"));
    const res = await testResult("n1", /test message was sent/i);
    expect(res).toHaveAttribute("role", "status");
    expect(act.refresh).toHaveBeenCalled();
  });
  it("busy: the button says Sending… and cannot be pressed twice", async () => {
    let done: (v: unknown) => void = () => {};
    act.test.mockReturnValue(new Promise((r) => { done = r; }));
    mount([NEW]);
    const b = within(row("n1")).getByTestId("mc-test");
    fireEvent.click(b);
    await waitFor(() => expect(b).toHaveTextContent("Sending…"));
    fireEvent.click(b);
    expect(act.test).toHaveBeenCalledTimes(1);
    done({ ok: true, data: { ok: false, reason: "TIMEOUT" } });
    await waitFor(() => expect(b).toHaveTextContent("Send test message"));
  });
  it("a failed test (ok:false) shows the reason in plain English and no raw code", async () => {
    act.test.mockResolvedValue({ ok: true, data: { ok: false, reason: "PROVIDER_REJECTED" } });
    mount([NEW]);
    fireEvent.click(within(row("n1")).getByTestId("mc-test"));
    const res = await testResult("n1", /refused/i);
    expect(res.textContent).not.toContain("PROVIDER_REJECTED");
  });
  it("429 shows the seconds to wait", async () => {
    act.test.mockResolvedValue({ ok: false, code: "RATE_LIMITED", message: "", requestId: "", details: { retryAfterSec: 37 } });
    mount([NEW]);
    fireEvent.click(within(row("n1")).getByTestId("mc-test"));
    await testResult("n1", /37 seconds/);
  });
  it("503 NOT_CONFIGURED says Slack is not set up here", async () => {
    act.test.mockResolvedValue({ ok: false, code: "NOT_CONFIGURED", message: "", requestId: "" });
    mount([NEW]);
    fireEvent.click(within(row("n1")).getByTestId("mc-test"));
    await testResult("n1", /not set up/i);
  });
});

describe("enable, disable, change the ID", () => {
  it("Enable opens a confirmation that names the channel; confirming sends enabled:true", async () => {
    act.update.mockResolvedValue({ ok: true, data: { ...LIVE } });
    const verified = ch({ id: "v1", slackChannelId: "C3VERIFIED1", verifiedAt: "2026-11-18T01:02:03Z" });
    mount([verified]);
    fireEvent.click(within(row("v1")).getByTestId("mc-enable"));
    const d = screen.getByTestId("confirm-dialog");
    expect(d).toHaveTextContent("C3VERIFIED1");
    expect(d).toHaveTextContent(/start sending/i);
    fireEvent.click(within(d).getByRole("button", { name: /^Enable C3VERIFIED1$/ }));
    await waitFor(() => expect(act.update).toHaveBeenCalledWith("v1", { enabled: true }));
    await waitFor(() => expect(screen.getByTestId("mc-result")).toHaveTextContent(/enabled/i));
  });
  it("Disable warns when it is the last enabled channel (no MSP destination)", async () => {
    mount([LIVE]);
    fireEvent.click(within(row("l1")).getByTestId("mc-disable"));
    expect(screen.getByTestId("confirm-dialog")).toHaveTextContent(/no msp destination/i);
  });
  it("Disable with another enabled channel does not warn", async () => {
    mount([LIVE, ch({ id: "l2", slackChannelId: "C4LIVELIVE2", enabled: true, verifiedAt: "2026-11-18T01:02:03Z" })]);
    fireEvent.click(within(row("l1")).getByTestId("mc-disable"));
    expect(screen.getByTestId("confirm-dialog")).not.toHaveTextContent(/no msp destination/i);
  });
  it("a refusal on enable (NOT_VERIFIED from the server) is shown in the dialog", async () => {
    act.update.mockResolvedValue({ ok: false, code: "NOT_VERIFIED", message: "", requestId: "" });
    mount([ch({ id: "v1", slackChannelId: "C3VERIFIED1", verifiedAt: "2026-11-18T01:02:03Z" })]);
    fireEvent.click(within(row("v1")).getByTestId("mc-enable"));
    fireEvent.click(within(screen.getByTestId("confirm-dialog")).getByRole("button", { name: /^Enable/ }));
    expect(await screen.findByTestId("mc-dialog-error")).toHaveTextContent(/send a test message first/i);
  });
  it("Change ID warns that it switches the channel off and clears verification, and sends only the new ID", async () => {
    act.update.mockResolvedValue({ ok: true, data: { ...LIVE, slackChannelId: "C5CHANGED01", enabled: false, verifiedAt: null } });
    mount([LIVE]);
    fireEvent.click(within(row("l1")).getByTestId("mc-edit"));
    const d = screen.getByTestId("confirm-dialog");
    expect(d).toHaveTextContent(/switches this channel off.*verification/i);
    fireEvent.change(within(d).getByTestId("mc-edit-in"), { target: { value: "C5CHANGED01" } });
    fireEvent.click(within(d).getByRole("button", { name: /Change ID/ }));
    await waitFor(() => expect(act.update).toHaveBeenCalledWith("l1", { slackChannelId: "C5CHANGED01" }));
    await waitFor(() => expect(screen.getByTestId("mc-result")).toHaveTextContent(/off.*not verified/i));
  });
  it("Change ID: the same value or a bad one cannot be confirmed", () => {
    mount([LIVE]);
    fireEvent.click(within(row("l1")).getByTestId("mc-edit"));
    const d = screen.getByTestId("confirm-dialog");
    expect(within(d).getByRole("button", { name: /Change ID/ })).toBeDisabled(); // unchanged
    fireEvent.change(within(d).getByTestId("mc-edit-in"), { target: { value: "general" } });
    expect(within(d).getByRole("button", { name: /Change ID/ })).toBeDisabled();
    expect(within(d).getByTestId("mc-edit-bad")).toHaveTextContent(/C or G/);
  });
});
