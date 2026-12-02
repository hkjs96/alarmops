/**
 * Settings › Audit log, "Show 50 older" on both tabs (replaces the Older reveals / Older links / Newest buttons).
 * Expected values come from the screen rules: the address holds `pages` (1 to 4, 50 rows each, 200 at most); the page reads that many pages from the newest;
 * the count line starts "Showing {n} reveals" (links: changes) and gives the KST time of the newest and the oldest row shown, never "on this page";
 * "Show 50 older" is there while the server has more and the cap is not reached; at 4 pages with more on the server a note says to narrow the Period or the filters;
 * a failed later page keeps what was read and says so; a failed first page is the usual error. An old `cursor` in the address is not sent.
 *
 * Assumed: default export of ./page (async server component); the more-link has testid rr-more / ul-more and the text "Show 50 older"; the cap note has testid rr-cap / ul-cap;
 * the later-page failure is a role=alert with "Could not load all of the older rows". The server is faked with cursors "c<offset>" over 50 per page.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShellApi } from "@/components/ShellContext";
import type { ContactRevealEntry, UserContactLinkEntry } from "@/lib/api/types";

const state: { api?: unknown } = {};
vi.mock("next/navigation", () => ({ usePathname: () => "/settings/audit-log", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), notFound: () => { throw new Error("notFound"); } }));
vi.mock("@/lib/api", () => ({ getApi: async () => state.api }));

import { ShellContext } from "@/components/ShellContext";
import { ApiError } from "@/lib/api/client";
import { MOCK_USERS, createMockApi, createStore } from "@/lib/api/mock/mock-api";
import Page from "./page";

afterEach(cleanup);

/** the links tab is returned as an async component element: run it, as LinksView.test.tsx does */
async function settle(el: React.ReactElement): Promise<React.ReactElement> {
  const t = el.type as unknown;
  return typeof t === "function" ? await (t as (p: unknown) => Promise<React.ReactElement>)(el.props) : el;
}

const T0 = Date.now() - 60_000;
const reveal = (i: number): ContactRevealEntry => ({
  id: `crl_p${String(i).padStart(4, "0")}`, at: new Date(T0 - i * 60_000).toISOString(), mode: "NORMAL", actor: { id: "usr_haeun", name: "Haeun Kim" }, contact: { id: "ct_eunbi", name: "Eunbi Song" },
  org: { customer: { id: "cus_hanbit", name: "Hanbit Logistics", slug: "hanbit" } }, channel: "PHONE", reason: null, notified: [],
});
const link = (i: number): UserContactLinkEntry => ({
  id: `ulc_p${String(i).padStart(4, "0")}`, at: new Date(T0 - i * 60_000).toISOString(), action: "LINK", actor: { kind: "USER", id: "usr_haeun", name: "Haeun Kim" },
  user: { id: "usr_sora", name: "Sora Yoon" }, before: null, after: { id: "ct_junho", name: "Junho Park" },
});
/** a server with `total` rows, 50 to a page, cursor "c<offset>"; `failFrom` makes every read with a cursor fail */
function server<T>(make: (i: number) => T, total: number, failFrom?: Error) {
  return vi.fn(async (q: { cursor?: string } = {}) => {
    if (q.cursor !== undefined && failFrom) throw failFrom;
    const from = q.cursor === undefined ? 0 : Number(q.cursor.slice(1));
    const items = Array.from({ length: Math.max(0, Math.min(50, total - from)) }, (_, k) => make(from + k));
    return { items, nextCursor: from + 50 < total ? `c${from + 50}` : null };
  });
}
async function mount(sp: Record<string, string>, over: Record<string, unknown>) {
  state.api = { ...createMockApi(createStore(), undefined, MOCK_USERS["usr-haeun"]!), ...over };
  const ui = await settle(await Page({ searchParams: Promise.resolve(sp) }));
  render(<ShellContext.Provider value={{ user: { id: "u", name: "U", role: "ADMIN", kind: "INTERNAL" } } as unknown as ShellApi}>{ui}</ShellContext.Provider>);
}
const rows = (tab: "rr" | "ul") => screen.queryAllByTestId(tab === "rr" ? "reveal-row" : "ul-row");
const KST = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} KST/g;

interface Tab { tab: "rr" | "ul"; noun: string; one: string; extra: Record<string, string>; api: string; make: (i: number) => unknown; when: (r: HTMLElement) => string; count: string; more: string; cap: string; err: string; old: string[]; oldText: RegExp }
const TABS: Tab[] = [
  { tab: "rr", noun: "reveals", one: "reveal", extra: { mode: "ALL", range: "7d" }, api: "listContactReveals", make: reveal, when: (r: HTMLElement) => r.querySelector('td[data-label="When"]')!.textContent!, count: "rr-count", more: "rr-more", cap: "rr-cap", err: "rr-error", old: ["rr-older"], oldText: /Older reveals/ },
  { tab: "ul", noun: "changes", one: "change", extra: { view: "links", range: "7d" }, api: "listUserContactLinks", make: link, when: (r: HTMLElement) => r.querySelector('[data-testid="ul-time"]')!.textContent!, count: "ul-count", more: "ul-more", cap: "ul-cap", err: "ul-error", old: ["ul-older", "ul-newest"], oldText: /Older links|Newest/ },
];

describe.each(TABS)("$tab: Show 50 older", (T) => {
  it("first page: 50 rows, the count line, Show 50 older, and no old pager", async () => {
    const read = server(T.make, 130);
    await mount(T.extra, { [T.api]: read });
    expect(rows(T.tab)).toHaveLength(50);
    expect(read).toHaveBeenCalledTimes(1);
    const more = screen.getByTestId(T.more);
    expect(more.textContent).toContain("Show 50 older");
    expect(screen.queryByTestId(T.cap)).toBeNull();
    for (const id of T.old) expect(screen.queryByTestId(id)).toBeNull();
    expect(screen.queryByText(T.oldText)).toBeNull();
    expect(screen.queryByRole("button", { name: T.oldText })).toBeNull();
    expect(screen.queryByRole("link", { name: T.oldText })).toBeNull();
  });

  it("the count line starts 'Showing {n} …' and gives the newest and the oldest KST time shown; never 'on this page'", async () => {
    await mount({ ...T.extra, pages: "2", asof: new Date(Date.now() - 30_000).toISOString() }, { [T.api]: server(T.make, 130) });
    const shown = rows(T.tab);
    expect(shown).toHaveLength(100);
    const line = screen.getByTestId(T.count).textContent!;
    expect(line.startsWith(`Showing 100 ${T.noun}`)).toBe(true);
    expect(line).not.toContain("on this page");
    const times = line.match(KST) ?? [];
    expect(times).toHaveLength(2);
    expect(line).toContain(T.when(shown[0]!));
    expect(line).toContain(T.when(shown[99]!));
  });

  it("pages=2: two reads (the second with the first's nextCursor), the first 50 rows unchanged, 50 more under them", async () => {
    const first = server(T.make, 130);
    await mount(T.extra, { [T.api]: first });
    const top = rows(T.tab).map((r) => r.textContent);
    cleanup();
    const read = server(T.make, 130);
    await mount({ ...T.extra, pages: "2", asof: new Date(Date.now() - 30_000).toISOString() }, { [T.api]: read });
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[0]![0]).not.toHaveProperty("cursor");
    expect((read.mock.calls[1]![0] as { cursor: string }).cursor).toBe("c50");
    const all = rows(T.tab).map((r) => r.textContent);
    expect(all).toHaveLength(100);
    expect(all.slice(0, 50)).toEqual(top);
    expect(new Set(all).size).toBe(100);
    expect(screen.getByTestId(T.more)).toBeInTheDocument();
  });

  it("pages=2 on a preset: the API window ends at asof", async () => {
    const asof = new Date(Date.now() - 600_000).toISOString();
    const read = server(T.make, 130);
    await mount({ ...T.extra, pages: "2", asof }, { [T.api]: read });
    for (const c of read.mock.calls) expect((c[0] as { to?: string }).to).toBe(asof);
  });

  it("the same address twice gives the same rows", async () => {
    const sp = { ...T.extra, pages: "2", asof: new Date(Date.now() - 30_000).toISOString() };
    await mount(sp, { [T.api]: server(T.make, 130) });
    const a = rows(T.tab).map((r) => r.textContent);
    cleanup();
    await mount(sp, { [T.api]: server(T.make, 130) });
    expect(rows(T.tab).map((r) => r.textContent)).toEqual(a);
  });

  it("pages=3 and the server has exactly that many: no Show 50 older and no cap note", async () => {
    await mount({ ...T.extra, pages: "3" }, { [T.api]: server(T.make, 120) });
    expect(rows(T.tab)).toHaveLength(120);
    expect(screen.queryByTestId(T.more)).toBeNull();
    expect(screen.queryByTestId(T.cap)).toBeNull();
  });

  it("pages=4 with more on the server: 200 rows at most, no Show 50 older, and the cap note", async () => {
    await mount({ ...T.extra, pages: "4" }, { [T.api]: server(T.make, 500) });
    expect(rows(T.tab).length).toBeLessThanOrEqual(200);
    expect(rows(T.tab)).toHaveLength(200);
    expect(screen.queryByTestId(T.more)).toBeNull();
    expect(screen.getByTestId(T.cap).textContent).toContain("narrow the Period or the filters");
  });

  it("pages=999 is 4: 200 rows, the cap note", async () => {
    const read = server(T.make, 500);
    await mount({ ...T.extra, pages: "999" }, { [T.api]: read });
    expect(read).toHaveBeenCalledTimes(4);
    expect(rows(T.tab)).toHaveLength(200);
    expect(screen.getByTestId(T.cap)).toBeInTheDocument();
  });

  it("a failed second page keeps page one and the count line, says so, and offers no Show 50 older", async () => {
    await mount({ ...T.extra, pages: "2", asof: new Date(Date.now() - 30_000).toISOString() }, { [T.api]: server(T.make, 130, new ApiError(500, "INTERNAL", "Down.", "req_9")) });
    expect(rows(T.tab)).toHaveLength(50);
    expect(screen.getByTestId(T.count).textContent!.startsWith(`Showing 50 ${T.noun}`)).toBe(true);
    const alert = screen.getAllByRole("alert").map((a) => a.textContent).join(" ");
    expect(alert).toContain("Could not load all of the older rows");
    expect(screen.queryByTestId(T.more)).toBeNull();
  });

  it("a 403 on the first page is the usual permission words, with no rows", async () => {
    await mount(T.extra, { [T.api]: vi.fn(async () => { throw new ApiError(403, "ROLE_REQUIRED", "No.", "req_8", { role: "OPERATOR" }); }) });
    expect(rows(T.tab)).toHaveLength(0);
    expect(screen.getByTestId(T.err).textContent).toMatch(/needs the|do not have access|limited to some customers/);
    expect(screen.queryByTestId(T.more)).toBeNull();
  });

  it("an old cursor in the address alone is not sent: the newest page shows", async () => {
    const read = server(T.make, 130);
    await mount({ ...T.extra, cursor: "c50" }, { [T.api]: read });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]![0]).not.toHaveProperty("cursor");
    expect(rows(T.tab)).toHaveLength(50);
    expect(screen.getAllByTestId(T.tab === "rr" ? "reveal-row" : "ul-row")[0]!.textContent).toContain(T.tab === "rr" ? "Eunbi Song" : "Sora Yoon");
  });

  it("From after To: only the rule sentence, even with a person filter and pages", async () => {
    const read = server(T.make, 130);
    await mount({ ...T.extra, range: "custom", from: "2026-12-02", to: "2026-12-01", actorUserId: "usr_haeun", pages: "3" }, { [T.api]: read });
    expect(screen.getByText("To must be on or after From.")).toBeInTheDocument();
    expect(rows(T.tab)).toHaveLength(0);
    expect(screen.queryByTestId(T.count)).toBeNull();
    expect(screen.queryByTestId(T.more)).toBeNull();
    expect(screen.queryByTestId(T.cap)).toBeNull();
  });
});

describe("a portal user gets Not found on both tabs", () => {
  it.each([["reveals", {}], ["links", { view: "links" }]] as const)("%s tab", async (_n, sp) => {
    state.api = createMockApi(createStore(), undefined, MOCK_USERS["usr-portal"]!);
    const err = await Page({ searchParams: Promise.resolve(sp) }).then(() => null, (e: unknown) => e);
    expect((err as Error | null)?.message).toBe("notFound");
  });
});

describe("moving between the tabs keeps only the Period", () => {
  const all = { mode: "ALL", customer: "hanbit", actorUserId: "usr_haeun", contactId: "ct_eunbi", userId: "usr_sora", pages: "2", asof: new Date(Date.now() - 30_000).toISOString(), cursor: "abc", action: "LINK" };
  const hrefOf = (name: string | RegExp) => new URL(screen.getByRole("link", { name }).getAttribute("href")!, "http://x");
  const DROPPED = ["actorUserId", "contactId", "userId", "pages", "asof", "cursor", "mode", "customer", "action"];

  it("reveals → links, Custom days", async () => {
    await mount({ ...all, range: "custom", from: "2026-11-01", to: "2026-11-30" }, {});
    const u = hrefOf(/staff links/i);
    expect(u.searchParams.get("view")).toBe("links");
    expect(u.searchParams.get("range")).toBe("custom");
    expect(u.searchParams.get("from")).toBe("2026-11-01");
    expect(u.searchParams.get("to")).toBe("2026-11-30");
    for (const k of DROPPED) expect(u.searchParams.has(k), k).toBe(false);
  });

  it("links → reveals, a preset", async () => {
    await mount({ ...all, view: "links", range: "7d" }, {});
    const u = hrefOf("Contact reveals");
    expect(u.searchParams.get("range")).toBe("7d");
    expect(u.searchParams.has("view")).toBe(false);
    for (const k of DROPPED) expect(u.searchParams.has(k), k).toBe(false);
  });
});
