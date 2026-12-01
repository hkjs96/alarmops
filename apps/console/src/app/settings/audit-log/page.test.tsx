/**
 * Settings › Audit log › Contact reveals: what an empty list says when a filter is on (#230 qa-ux).
 * An empty answer always names the Period it was asked for and the next move (a longer Period, or change / clear the filters);
 * while Show is Emergency only the page says so in one phrase. Expected words come from the screen rules.
 *
 * Assumed: the default export is an async server component taking { searchParams: Promise<sp> } and reading the API through getApi().
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShellApi } from "@/components/ShellContext";

const state: { api?: unknown } = {};
vi.mock("next/navigation", () => ({ usePathname: () => "/settings/audit-log", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), notFound: () => { throw new Error("notFound"); } }));
vi.mock("@/lib/api", () => ({ getApi: async () => state.api }));

import { ShellContext } from "@/components/ShellContext";
import { MOCK_USERS, createMockApi, createStore } from "@/lib/api/mock/mock-api";
import Page from "./page";

afterEach(cleanup);

async function mount(sp: Record<string, string>, emptyLog = true) {
  const store = createStore();
  if (emptyLog) store.reveals.log.length = 0;
  state.api = createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!);
  const ui = await Page({ searchParams: Promise.resolve(sp) });
  const out = render(<ShellContext.Provider value={{ user: { id: "u", name: "U", role: "ADMIN", kind: "INTERNAL" } } as unknown as ShellApi}>{ui}</ShellContext.Provider>);
  return out.container.textContent ?? "";
}

describe("Contact reveals, an empty list with a filter", () => {
  it("Customer filter, Last 24 hours: names the Period, the way out, and that only emergency reveals are shown", async () => {
    const text = await mount({ customer: "hanbit" });
    expect(text).toContain("No reveals match in the last 24 hours");
    expect(text).toContain("Showing emergency reveals only.");
    expect(text).toContain("Choose a longer Period");
    expect(text).toMatch(/change or clear the filters/i);
  });
  it("Customer filter, Last 7 days, All reveals: names 7 days and does not claim emergency only", async () => {
    const text = await mount({ customer: "hanbit", mode: "ALL", range: "7d" });
    expect(text).toContain("No reveals match in the last 7 days");
    expect(text).not.toContain("Showing emergency reveals only.");
    expect(text).toContain("Choose a longer Period");
    expect(text).toMatch(/change or clear the filters/i);
  });
  it("Custom days with a Customer: names the KST days", async () => {
    const text = await mount({ customer: "hanbit", range: "custom", from: "2020-01-01", to: "2020-01-02" }, false);
    expect(text).toContain("No reveals match from 2020-01-01 to 2020-01-02 (KST)");
    expect(text).toContain("Showing emergency reveals only.");
    expect(text).toContain("Choose a longer Period");
  });
  it("Custom days, no Customer: names the KST days and says what to do", async () => {
    const text = await mount({ range: "custom", from: "2020-01-01", to: "2020-01-02" }, false);
    expect(text).toContain("from 2020-01-01 to 2020-01-02 (KST)");
    expect(text).toContain("Choose a longer Period");
    expect(text).not.toMatch(/sent|notified|emailed/i);
  });
});
