/**
 * Settings › Audit log › Login ↔ staff links, what the page says for who is looking and for what was asked.
 * Expected words come from the screen rules: a narrower-range Admin gets the range note and no filter at all; a reversed From/To gets one rule sentence
 * tied to the To input and no rows, count or empty state; an empty 24-hour window says it is the window, not that nothing ever happened.
 *
 * Assumed: LinksView({ sp, api }) stays an async server component (rendered by awaiting it); the narrow Admin's message is the existing
 * "…your access is limited to some customers…" text in data-testid="ul-error"; the Period control is a select labelled "Period";
 * the rule sentence is plain text with an id that the To input (data-testid="ul-to") names in aria-describedby.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShellApi } from "@/components/ShellContext";

vi.mock("next/navigation", () => ({ usePathname: () => "/settings/audit-log", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

import { ShellContext } from "@/components/ShellContext";
import { MOCK_USERS, createMockApi, createStore } from "@/lib/api/mock/mock-api";
import { LinksView } from "./LinksView";

afterEach(cleanup);

const RULE = "To must be on or after From.";
async function mount(who: string, sp: Record<string, string>, store = createStore()) {
  const api = createMockApi(store, undefined, MOCK_USERS[who]!);
  const ui = await LinksView({ sp, api });
  const out = render(
    <ShellContext.Provider value={{ user: { id: "u", name: "U", role: "ADMIN", kind: "INTERNAL" } } as unknown as ShellApi}>{ui}</ShellContext.Provider>,
  );
  return out;
}
const noControls = () => {
  expect(screen.queryByTestId("ul-filters")).toBeNull();
  expect(screen.queryByLabelText(/^Period/)).toBeNull();
  expect(screen.queryByLabelText(/^From/)).toBeNull();
  expect(screen.queryByLabelText(/^To\b/)).toBeNull();
  expect(screen.queryByText("Period")).toBeNull();
  expect(screen.queryByRole("button", { name: /apply/i })).toBeNull();
};

describe("LinksView for an Admin with a narrower range", () => {
  it("says the range is limited and draws no filter", async () => {
    await mount("usr-narrow-admin", {});
    expect(screen.getByTestId("ul-error").textContent).toMatch(/limited to some customers/i);
    noControls();
  });
  it("a From later than To shows the same note and no rule sentence", async () => {
    await mount("usr-narrow-admin", { from: "2026-12-02", to: "2026-12-01" });
    expect(screen.getByTestId("ul-error").textContent).toMatch(/limited to some customers/i);
    expect(screen.queryByText(RULE)).toBeNull();
    noControls();
  });
});

describe("LinksView, From later than To, as an Admin", () => {
  it("shows the rule sentence tied to To, and no rows, count or empty state", async () => {
    await mount("usr-haeun", { from: "2026-12-02", to: "2026-12-01" });
    const rule = screen.getByText(RULE);
    expect(rule.id).not.toBe("");
    expect(screen.getByTestId("ul-to").getAttribute("aria-describedby")?.split(/\s+/)).toContain(rule.id);
    expect(screen.queryAllByTestId("ul-row")).toHaveLength(0);
    expect(screen.queryByTestId("ul-count")).toBeNull();
    expect(screen.queryByText(/^No link changes/)).toBeNull();
    expect(screen.queryByText(/Nobody has/)).toBeNull();
  });
});

describe("LinksView, an empty 24-hour window", () => {
  it("says the window and how to widen it, never that nobody has ever linked", async () => {
    const store = createStore();
    store.links.rows.length = 0;
    const { container } = await mount("usr-haeun", {}, store);
    expect(screen.queryAllByTestId("ul-row")).toHaveLength(0);
    const text = container.textContent ?? "";
    expect(text).toContain("No link changes in the last 24 hours");
    expect(text).toContain("Choose a longer Period");
    expect(text).not.toContain("Nobody has");
    expect(text).not.toMatch(/recorded yet/i);
  });
});

describe("LinksView, an empty list with a filter", () => {
  const emptyStore = () => { const s = createStore(); s.links.rows.length = 0; return s; };
  it("Action filter, Last 24 hours: names the Period and the way out", async () => {
    const { container } = await mount("usr-haeun", { action: "LINK" }, emptyStore());
    const text = container.textContent ?? "";
    expect(text).toContain("No link changes match these filters in the last 24 hours");
    expect(text).toContain("Choose a longer Period");
    expect(text).toMatch(/change or clear the filters/i);
  });
  it("Action filter, Last 30 days: names 30 days", async () => {
    const { container } = await mount("usr-haeun", { action: "UNLINK", range: "30d" }, emptyStore());
    expect(container.textContent).toContain("No link changes match these filters in the last 30 days");
  });
  it("Custom days: names the KST days and the way out", async () => {
    const { container } = await mount("usr-haeun", { range: "custom", from: "2020-01-01", to: "2020-01-02" });
    const text = container.textContent ?? "";
    expect(text).toContain("from 2020-01-01 to 2020-01-02 (KST)");
    expect(text).toContain("Choose a longer Period");
    expect(text).not.toMatch(/sent|notified|emailed/i);
  });
});
