/**
 * #355: the customer's Connection card classifies an account like the connection step does. The Reader result comes from
 * the same GET /accounts/{id}/status the card already loads (roles[key=reader].status), so no new call and no contract change.
 * The Admin-only rule of the card is not touched here (see bus-status-pages.test.tsx).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MOCK_USERS, createMockApi, createStore } from "@/lib/api/mock/mock-api";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const store = createStore({ customers: 34 });
vi.mock("@/lib/api", () => ({
  isMock: () => true,
  nowMs: () => Date.parse("2026-11-10T00:00:00Z"),
  getApi: async () => createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!),
}));

import { ConnectionCard } from "./ConnectionCard";
import { describeBusAllowlist } from "@/lib/bus-status";

const card = async (slug: string, name: string) => renderToStaticMarkup(await ConnectionCard({ customerId: `cus_${slug}`, slug, name }));
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ");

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
});
