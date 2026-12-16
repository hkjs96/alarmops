/**
 * #355: the customer's Connection card classifies an account like the connection step does. The Reader result comes from
 * the same GET /accounts/{id}/status the card already loads (roles[key=reader].status), so no new call and no contract change.
 * The Admin-only rule of the card is not touched here (see bus-status-pages.test.tsx).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MOCK_USERS, createMockApi, createStore } from "@/lib/api/mock/mock-api";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const store = createStore({ customers: 34 });
// per test: wrap the real mock so getAccountStatus can be changed (reject, or drop `roles`)
type Real = ReturnType<typeof createMockApi>["getAccountStatus"];
let statusHook: ((real: Real, id: string) => Promise<unknown>) | null = null;
vi.mock("@/lib/api", () => ({
  isMock: () => true,
  nowMs: () => Date.parse("2026-11-10T00:00:00Z"),
  getApi: async () => {
    const api = createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!);
    const real = api.getAccountStatus.bind(api);
    return Object.assign(Object.create(api), { getAccountStatus: (id: string) => (statusHook ? statusHook(real, id) : real(id)) });
  },
}));

import { ConnectionCard } from "./ConnectionCard";
import { describeBusAllowlist } from "@/lib/bus-status";

const card = async (slug: string, name: string) => renderToStaticMarkup(await ConnectionCard({ customerId: `cus_${slug}`, slug, name }));
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ");

afterEach(() => { statusHook = null; });

describe("Connection card: stack update needed", () => {
  it("namu (ADD_FAILED + ASSUME_ROLE_FAILED, Reader OK): says 'Customer stack update needed' with the GO-LIVE 7-3 words, and not the three-cause list", async () => {
    const html = await card("namu", "Namu Tech");
    const t = text(html);
    expect(html).toContain('data-testid="conn-stack-update"');
    expect(t).toContain("Customer stack update needed");
    expect(t).toContain("GO-LIVE 7-3");
    expect(t).not.toMatch(/Either the stack is not installed/);
    expect(t).not.toMatch(/ExternalId differs/);
  });
  it("the card text for namu is the text of the same function the connection step uses (reason and hint)", async () => {
    const t = text(await card("namu", "Namu Tech"));
    const d = describeBusAllowlist({ state: "ADD_FAILED", code: "ASSUME_ROLE_FAILED", at: "2026-11-10T03:00:00Z" }, { reader: "OK" });
    expect(t).toContain(d.reason);
    expect(t).toContain(d.hint);
  });
  it("the stack-update note has a shape and words, not a colour only", async () => {
    const html = await card("namu", "Namu Tech");
    expect(html).toMatch(/data-testid="conn-stack-update"[^>]*>(?:(?!<\/div>).)*class="mk /s);
  });
  it("onnuri (ADD_FAILED + PUT_FAILED): no stack-update note", async () => {
    const html = await card("onnuri", "Onnuri Bank");
    expect(html).not.toContain('data-testid="conn-stack-update"');
    expect(text(html)).not.toContain("Customer stack update needed");
  });
  it("taeyang: the account list shows both a Removal pending and a Removed from allow list badge", async () => {
    const t = text(await card("taeyang", "Taeyang Solar"));
    expect(t).toContain("Removal pending");
    expect(t).toContain("Removed from allow list");
  });
  it("the note starts with the action, not with its own title again", async () => {
    const html = await card("namu", "Namu Tech");
    const note = text(html.slice(html.indexOf('data-testid="conn-stack-update"')));
    expect(note.match(/Customer stack update needed/g)).toHaveLength(1);
  });
  it.each(["DENIED", "MISSING"] as const)("Reader %s on namu: no conn-stack-update, the three causes are listed", async (reader) => {
    statusHook = async (real, id) => { const s = await real(id); return { ...s, roles: s.roles.map((r) => (r.key === "reader" ? { ...r, status: reader } : r)) }; };
    const html = await card("namu", "Namu Tech");
    expect(html).not.toContain('data-testid="conn-stack-update"');
    expect(text(html)).toMatch(/Either the stack is not installed/);
    expect(text(html)).toMatch(/ExternalId differs/);
  });
  it("getAccountStatus rejects: no conn-stack-update, the card still renders its accounts", async () => {
    statusHook = async () => { throw new Error("boom"); };
    const html = await card("namu", "Namu Tech");
    expect(html).not.toContain('data-testid="conn-stack-update"');
    expect(html).toContain('data-testid="conn-account"');
    expect(html).not.toContain('data-testid="conn-failed"');
  });
  it("a status without `roles` does not break the card and gives no stack-update note", async () => {
    statusHook = async (real, id) => { const s = await real(id); const rest: Record<string, unknown> = { ...s }; delete rest.roles; return rest; };
    const html = await card("namu", "Namu Tech");
    expect(html).toContain('data-testid="conn-account"');
    expect(html).not.toContain('data-testid="conn-stack-update"');
  });
});

/** #359: a disabled (terminated) account has its own chip; it is not "Not checked yet", and its last check reads as before disabling. */
describe("Connection card: disabled accounts (#359)", () => {
  const accountsOf = (html: string) => html.split('data-testid="conn-account"').slice(1);
  it.each([["taeyang", "Taeyang Solar"], ["iruda", "Iruda"], ["pureun", "Pureun"], ["saebyeok", "Saebyeok"]])("%s: a disabled account shows the Disabled chip and not Not checked yet", async (slug, name) => {
    const items = accountsOf(await card(slug, name)).filter((x) => x.includes('data-conn="DISABLED"'));
    expect(items.length).toBeGreaterThan(0);
    for (const it of items) {
      const t = text(it);
      expect(t).toContain("Disabled");
      expect(t).not.toContain("Not checked yet");
      expect(t).toMatch(/Last checked before disabling: \d/);
      expect(it).toMatch(/class="st ob-st mute"[^>]*><span class="mk /);
    }
  });
  it("allow-list state badges stay visible next to the Disabled chip", async () => {
    const t = text(await card("taeyang", "Taeyang Solar"));
    expect(t).toContain("Removed from allow list");
  });
  it("an account that is not disabled keeps its words", async () => {
    const items = accountsOf(await card("namu", "Namu Tech"));
    expect(items.length).toBeGreaterThan(0);
    for (const it of items) { expect(it).not.toContain('data-conn="DISABLED"'); expect(text(it)).not.toContain("before disabling"); }
    expect(items.some((it) => /data-conn="(CONNECTED|FAILED|NOT_CHECKED|PARTIAL)"/.test(it))).toBe(true);
  });
  it("a disabled account never checked says Not checked yet in the line, with the Disabled chip", async () => {
    statusHook = async (real, id) => ({ ...(await real(id) as object), disabled: true, lastCheckedAt: null, firstEventAt: null });
    const t = text(await card("namu", "Namu Tech"));
    expect(t).toContain("Disabled");
    expect(t).not.toContain("before disabling");
    expect(t).toContain("Not checked yet");
  });
});
