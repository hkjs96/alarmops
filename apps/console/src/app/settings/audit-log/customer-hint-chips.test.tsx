/**
 * Settings › Audit log: Customer changes the Contact choices at once, the Contact box says whose people it searches, and an applied person filter is a chip with an x.
 * No contact value anywhere.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellApi } from "@/components/ShellContext";
import type { ContactRecord, ContactRevealEntry, UserContactLinkEntry, UserItem } from "@/lib/api/types";

const nav = vi.hoisted(() => ({ push: vi.fn() }));
const state: { api?: unknown } = {};
vi.mock("next/navigation", () => ({ usePathname: () => "/settings/audit-log", useRouter: () => ({ push: nav.push, replace: vi.fn() }), notFound: () => { throw new Error("notFound"); } }));
vi.mock("@/lib/api", () => ({ getApi: async () => state.api }));

import { ShellContext } from "@/components/ShellContext";
import { ApiError } from "@/lib/api/client";
import { MOCK_USERS, createMockApi, createStore } from "@/lib/api/mock/mock-api";
import Page from "./page";

beforeEach(() => nav.push.mockClear());
afterEach(cleanup);

/** the links tab is returned as an async component element: run it, as LinksView.test.tsx does */
async function settle(el: React.ReactElement): Promise<React.ReactElement> {
  const t = el.type as unknown;
  return typeof t === "function" ? await (t as (p: unknown) => Promise<React.ReactElement>)(el.props) : el;
}

const WIDE = { range: "custom", from: "2020-01-01", to: "2099-12-31" };
const user = (id: string, name: string) => ({ id, name, kind: "INTERNAL", customerId: null, role: "OPERATOR", status: "ACTIVE", emailMasked: "u•••@msp.example", googleBound: true, lastLoginAt: null, createdAt: "2026-01-01T00:00:00.000Z", contactId: null, contactName: null }) as UserItem;
const contact = (id: string, name: string, kind: "INTERNAL" | "CUSTOMER") =>
  ({ id, name, kind, active: true, emailMasked: "e•••@hanbit.example", phoneMasked: "010-••••-4821", hasSlack: false, channels: {}, needsAction: false, canReveal: true, revealRequiresReason: false }) as unknown as ContactRecord;
const USERS = [user("usr_haeun", "Haeun Kim"), user("usr_minjae", "Minjae Lee"), user("usr_sora", "Sora Yoon"), user("usr_junho", "Junho Park")];
const STAFF = [contact("ct_haeun", "Haeun Kim", "INTERNAL"), contact("ct_minjae", "Minjae Lee", "INTERNAL"), contact("ct_junho", "Junho Park", "INTERNAL")];
const CUSTOMER_PEOPLE = [contact("ct_eunbi", "Eunbi Song", "CUSTOMER"), contact("ct_hyunwoo", "Hyunwoo Ahn", "CUSTOMER")];

const REVEAL: ContactRevealEntry = {
  id: "crl_t1", at: new Date(Date.now() - 3_600_000).toISOString(), mode: "NORMAL", actor: { id: "usr_haeun", name: "Haeun Kim" }, contact: { id: "ct_eunbi", name: "Eunbi Song" },
  org: { customer: { id: "cus_hanbit", name: "Hanbit Logistics", slug: "hanbit" } }, channel: "PHONE", reason: null, notified: [],
};
const side = (id: string, name: string) => ({ id, name });
const LINKS: UserContactLinkEntry[] = [
  { id: "ulc_1", at: new Date(Date.now() - 3_600_000).toISOString(), action: "UNLINK", actor: { kind: "USER", id: "usr_haeun", name: "Haeun Kim" }, user: side("usr_sora", "Sora Yoon"), before: side("ct_junho", "Junho Park"), after: null },
  { id: "ulc_2", at: new Date(Date.now() - 7_200_000).toISOString(), action: "LINK", actor: { kind: "SYSTEM", id: null, name: null }, user: side("usr_minjae", "Minjae Lee"), before: null, after: side("ct_haeun", "Haeun Kim") },
];

type Over = Record<string, unknown>;
async function mount(who: string, sp: Record<string, string>, over: Over = {}) {
  const store = createStore();
  const base = createMockApi(store, undefined, MOCK_USERS[who]!);
  const api = {
    ...base,
    listUsers: vi.fn(async (_q?: unknown) => ({ items: USERS })),
    listContacts: vi.fn(async (q: { kind?: string; customerId?: string }) => ("kind" in q ? { items: STAFF, nextCursor: null } : { items: CUSTOMER_PEOPLE, nextCursor: null })),
    ...over,
  };
  state.api = api;
  const ui = await settle(await Page({ searchParams: Promise.resolve(sp) }));
  const out = render(<ShellContext.Provider value={{ user: { id: "u", name: "U", role: "ADMIN", kind: "INTERNAL" } } as unknown as ShellApi}>{ui}</ShellContext.Provider>);
  return { api: api as typeof api & { listUsers: ReturnType<typeof vi.fn>; listContacts: ReturnType<typeof vi.fn> }, base, out };
}
const box = (name: string) => screen.getByRole("combobox", { name }) as HTMLInputElement;
const maybeBox = (name: string) => screen.queryByRole("combobox", { name });
const listOf = (input: HTMLElement) => document.getElementById(input.getAttribute("aria-controls") ?? "") as HTMLElement | null;
const optionTexts = (input: HTMLElement) => (listOf(input) ? within(listOf(input)!).queryAllByRole("option").map((o) => o.textContent ?? "") : []);
const type = (input: HTMLElement, v: string) => { fireEvent.focus(input); fireEvent.change(input, { target: { value: v } }); };
const pick = (name: string, text: string) => { const i = box(name); type(i, text); fireEvent.keyDown(i, { key: "ArrowDown" }); fireEvent.keyDown(i, { key: "Enter" }); };
const pushed = () => new URL(String(nav.push.mock.calls.at(-1)![0]), "http://x");
const hrefOf = (a: HTMLElement) => new URL(a.getAttribute("href")!, "http://x");

const select = (id: string) => screen.getByTestId(id) as HTMLSelectElement;

describe("Contact reveals, Customer changes the Contact choices at once", () => {
  it("a changed Customer submits the form with customer in the address (no Apply)", async () => {
    await mount("usr-haeun", { mode: "ALL" });
    fireEvent.change(select("rr-customer"), { target: { value: "hanbit" } });
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(pushed().searchParams.get("customer")).toBe("hanbit");
    expect(pushed().searchParams.get("mode")).toBe("ALL");
  });

  it("changing back to All customers submits with no customer key", async () => {
    await mount("usr-haeun", { customer: "hanbit" });
    fireEvent.change(select("rr-customer"), { target: { value: "" } });
    expect(pushed().searchParams.has("customer")).toBe(false);
  });

  it("while the keyboard walks the options nothing is submitted; leaving the box submits once", async () => {
    await mount("usr-haeun", {});
    const s = select("rr-customer");
    fireEvent.keyDown(s, { key: "ArrowDown" });
    fireEvent.change(s, { target: { value: "hanbit" } });
    fireEvent.keyDown(s, { key: "ArrowDown" });
    expect(nav.push).not.toHaveBeenCalled();
    fireEvent.blur(s);
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(pushed().searchParams.get("customer")).toBe("hanbit");
  });

  it("Enter on the box submits what the keyboard chose", async () => {
    await mount("usr-haeun", {});
    const s = select("rr-customer");
    fireEvent.keyDown(s, { key: "ArrowDown" });
    fireEvent.change(s, { target: { value: "hanbit" } });
    fireEvent.keyDown(s, { key: "Enter" });
    expect(nav.push).toHaveBeenCalledTimes(1);
  });

  it("without a Customer the Contact box says staff only and tells what to do; aria-describedby points at that text", async () => {
    await mount("usr-haeun", {});
    const id = box("Contact").getAttribute("aria-describedby");
    expect(id).toBeTruthy();
    expect(document.getElementById(id!)!.textContent).toBe("Staff only. Pick a Customer to search its people.");
  });

  it("with a Customer the hint names that customer", async () => {
    await mount("usr-haeun", { customer: "hanbit" });
    const id = box("Contact").getAttribute("aria-describedby");
    expect(document.getElementById(id!)!.textContent).toMatch(/^Staff and .+ people\.$/);
    expect(document.getElementById(id!)!.textContent).not.toContain("Pick a Customer");
  });

  it("the Who box has no such hint", async () => {
    await mount("usr-haeun", {});
    expect(box("Who").getAttribute("aria-describedby")).toBeNull();
  });
});

describe("Applied person filters are shown as chips", () => {
  const chips = () => screen.queryAllByTestId("filter-chip");

  it("OPERATOR, reveals: Who chip with the name from the row; the x link leaves out only that key", async () => {
    await mount("usr-minjae", { mode: "ALL", ...WIDE, actorUserId: "usr_haeun", contactId: "ct_eunbi" }, { listContactReveals: vi.fn(async (_q?: unknown) => ({ items: [REVEAL], nextCursor: null })) });
    expect(maybeBox("Who")).toBeNull();
    expect(chips().map((c) => c.textContent)).toEqual(["Who: Haeun Kim×", "Contact: Eunbi Song×"]);
    const x = screen.getByRole("link", { name: "Remove filter Who: Haeun Kim" });
    const u = hrefOf(x);
    expect(u.searchParams.has("actorUserId")).toBe(false);
    expect(u.searchParams.get("contactId")).toBe("ct_eunbi");
    expect(u.searchParams.get("mode")).toBe("ALL");
    expect(u.searchParams.get("range")).toBe("custom");
  });

  it("a person whose name is not known shows (selected person), never the id", async () => {
    await mount("usr-minjae", { mode: "ALL", ...WIDE, actorUserId: "usr_zzz" }, { listContactReveals: vi.fn(async (_q?: unknown) => ({ items: [], nextCursor: null })) });
    expect(chips().map((c) => c.textContent)).toEqual(["Who: (selected person)×"]);
    expect(document.body.textContent).not.toContain("usr_zzz");
  });

  it("no person in the address: no chips", async () => {
    await mount("usr-minjae", { mode: "ALL", ...WIDE });
    expect(chips()).toHaveLength(0);
  });

  it("ADMIN with the boxes: the same chip, named from the list", async () => {
    await mount("usr-haeun", { mode: "ALL", ...WIDE, actorUserId: "usr_sora" }, { listContactReveals: vi.fn(async (_q?: unknown) => ({ items: [REVEAL], nextCursor: null })) });
    expect(chips().map((c) => c.textContent)).toEqual(["Who: Sora Yoon×"]);
    expect(hrefOf(screen.getByRole("link", { name: "Remove filter Who: Sora Yoon" })).searchParams.has("actorUserId")).toBe(false);
  });

  it("links tab, ADMIN: Login, Staff and By chips; the x keeps view=links and the other keys", async () => {
    const { out } = await mount("usr-haeun", { view: "links", ...WIDE, userId: "usr_sora", contactId: "ct_junho", actorUserId: "usr_haeun" }, { listUserContactLinks: vi.fn(async (_q?: unknown) => ({ items: LINKS, nextCursor: null })) });
    expect(out.container.querySelectorAll('[data-testid="filter-chip"]')).toHaveLength(3);
    const x = screen.getByRole("link", { name: "Remove filter Staff: Junho Park" });
    const u = hrefOf(x);
    expect(u.searchParams.get("view")).toBe("links");
    expect(u.searchParams.has("contactId")).toBe(false);
    expect(u.searchParams.get("userId")).toBe("usr_sora");
    expect(u.searchParams.get("actorUserId")).toBe("usr_haeun");
  });
});
