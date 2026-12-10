/**
 * People page › who gets "Edit…" (pp-edit-btn) and "Mark Slack verified…" (pp-slack-verify-btn) (#306). Rendered on the mock API as each login.
 * Expected rows come from the store's own staff (paging.contacts: active STAFF; a Slack that is there and not VERIFIED), not from what the page shows.
 * Assumed: the page renders EditStaff for every row and VerifyStaffSlack for a row whose Slack is not verified, for an ADMIN with all customers only.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MOCK_USERS, createMockApi, createStore } from "@/lib/api/mock/mock-api";
import { ShellContext, type ShellApi } from "@/components/ShellContext";

const state = vi.hoisted(() => ({ sub: "usr-haeun" }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, refresh() {} }), usePathname: () => "/people", notFound: () => { throw new Error("notFound"); } }));
vi.mock("@/lib/auth", () => ({ requireSession: async () => ({ sub: state.sub }) }));
const store = createStore();
vi.mock("@/lib/api", () => ({ isMock: () => true, nowMs: () => Date.parse("2026-11-09T00:00:00Z"), getApi: async () => createMockApi(store, undefined, MOCK_USERS[state.sub]!) }));

import Page from "./page";

const html = async (sub: string) => {
  state.sub = sub;
  const ui = await Page({ searchParams: Promise.resolve({}) });
  return renderToStaticMarkup(<ShellContext.Provider value={{ user: { id: "u", name: "U", role: "ADMIN" }, label: "All customers" } as unknown as ShellApi}>{ui}</ShellContext.Provider>);
};
const rowsOf = (markup: string) => [...new DOMParser().parseFromString(markup, "text/html").querySelectorAll('[data-testid="people-row"]')];
const SLACK_PENDING = new Set(["UNVERIFIED", "LINK_SENT", "EXPIRED"]);

describe("People page: the buttons", () => {
  it("usr-haeun (ADMIN, all customers): Edit… on every staff row, Mark Slack verified… on the rows whose Slack is not verified only", async () => {
    const rows = rowsOf(await html("usr-haeun"));
    const staff = Object.values(store.paging.contacts).filter((c) => c.kind === "STAFF" && c.active !== false);
    expect(rows.length).toBe(staff.length);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const c = store.paging.contacts[row.getAttribute("data-person")!]!;
      const pending = SLACK_PENDING.has(c.channels.SLACK ?? "NOT_SET");
      expect(row.querySelectorAll('[data-testid="pp-edit-btn"]').length, c.id).toBe(1);
      expect(row.querySelectorAll('[data-testid="pp-slack-verify-btn"]').length, c.id).toBe(pending ? 1 : 0);
    }
    // the controls: some row has a pending Slack, some has a verified one (the fixtures hold both)
    expect(staff.some((c) => SLACK_PENDING.has(c.channels.SLACK ?? "NOT_SET"))).toBe(true);
    expect(staff.some((c) => c.channels.SLACK === "VERIFIED")).toBe(true);
  });
  it("a narrow ADMIN, an OPERATOR and a VIEWER: no Edit… and no Mark Slack verified… anywhere", async () => {
    for (const who of ["usr-narrow-admin", "usr-minjae", "usr-sora"]) {
      const markup = await html(who);
      expect(markup, who).not.toContain('data-testid="pp-edit-btn"');
      expect(markup, who).not.toContain('data-testid="pp-slack-verify-btn"');
    }
  });
  it("no page carries an original contact value", async () => {
    const markup = await html("usr-haeun");
    for (const secret of ["U0FXSORA00", "U0FXDOHYUN", "sora@msp.example"]) expect(markup, secret).not.toContain(secret);
  });
});
