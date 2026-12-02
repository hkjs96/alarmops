/**
 * Settings › Audit log, the people filters of both tabs (reveals: Who = actorUserId, Contact = contactId; links: Login = userId, Staff = contactId, By = actorUserId).
 * Expected values come from the screen rules, not from the code's answers:
 *  - ADMIN of all customers gets a labelled combobox for each key; OPERATOR and VIEWER get none and the page asks for no people (listUsers / listContacts are not called).
 *  - a refused or failed people read removes only that box (Who: listUsers; Contact: the staff read and the customer read); the table and the other filters stay.
 *  - Customer=<slug> asks listContacts for exactly { customerId } (no kind) once, with the id the scope tree gives that slug; an unknown slug asks for nothing;
 *    a cut-off list says "Showing part of the list".
 *  - no contact value, masked or not, anywhere: not in options, table or count line. Options are a name (and a customer name) only.
 *  - names in the table are links that filter by that id and keep the other filters and the Period, never pages / asof.
 *  - an id that does not look like an id (ID_RE: 1-128 of A-Z a-z 0-9 . _ : -, not only dots) is not sent.
 *
 * Assumed: the page is the default export of ./page (async server component, searchParams as a Promise) and reads getApi(); the Combobox is components/Combobox.tsx
 * (labels Who, Contact, Login, Staff, By; options in the role=listbox named by aria-controls); the Apply buttons keep their testids rr-apply / ul-apply and the form pushes the address.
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

describe("Contact reveals, ADMIN of all customers", () => {
  it("shows Who and Contact as comboboxes with labels", async () => {
    await mount("usr-haeun", {});
    expect(box("Who")).toHaveAccessibleName("Who");
    expect(box("Contact")).toHaveAccessibleName("Contact");
  });

  it("typing narrows by part of the name; ↓ and Enter pick; Apply puts the id in the address", async () => {
    await mount("usr-haeun", { mode: "ALL" });
    type(box("Who"), "o");
    expect([...optionTexts(box("Who"))].sort()).toEqual(["Junho Park", "Sora Yoon"]);
    pick("Who", "minj");
    expect(box("Who").value).toBe("Minjae Lee");
    pick("Contact", "junho");
    fireEvent.click(screen.getByTestId("rr-apply"));
    const u = pushed();
    expect(u.searchParams.get("actorUserId")).toBe("usr_minjae");
    expect(u.searchParams.get("contactId")).toBe("ct_junho");
    expect(u.searchParams.get("mode")).toBe("ALL");
  });

  it("a person left empty is not in the address", async () => {
    await mount("usr-haeun", {});
    fireEvent.click(screen.getByTestId("rr-apply"));
    expect(pushed().searchParams.has("actorUserId")).toBe(false);
    expect(pushed().searchParams.has("contactId")).toBe(false);
  });

  it("with actorUserId in the address every row is that person", async () => {
    await mount("usr-haeun", { mode: "ALL", ...WIDE, actorUserId: "usr_haeun" }, { listUsers: vi.fn(async (_q?: unknown) => ({ items: USERS })) });
    const who = screen.getAllByTestId("reveal-row").map((r) => r.querySelector('td[data-label="Who"]')!.textContent);
    expect(who.length).toBeGreaterThan(0);
    for (const w of who) expect(w).toBe("Haeun Kim");
    expect(box("Who").value).toBe("Haeun Kim");
  });

  it("with contactId in the address every row is that contact", async () => {
    await mount("usr-haeun", { mode: "ALL", ...WIDE, contactId: "ct_eunbi" });
    const rows = screen.getAllByTestId("reveal-row").map((r) => r.querySelector('td[data-label="Contact"]')!.textContent!);
    expect(rows.length).toBeGreaterThan(0);
    for (const c of rows) expect(c.startsWith("Eunbi Song")).toBe(true);
  });

  it("asks the API with the ids that were in the address", async () => {
    const list = vi.fn(async (_q?: unknown) => ({ items: [REVEAL], nextCursor: null }));
    await mount("usr-haeun", { actorUserId: "usr_haeun", contactId: "ct_eunbi" }, { listContactReveals: list });
    expect(list.mock.calls[0]![0]).toMatchObject({ actorUserId: "usr_haeun", contactId: "ct_eunbi" });
  });
});

describe("Contact reveals, who may see the people filters", () => {
  it("OPERATOR: no Who or Contact box, no people read, and the names in the table are still links", async () => {
    const { api } = await mount("usr-minjae", { mode: "ALL", ...WIDE });
    expect(maybeBox("Who")).toBeNull();
    expect(maybeBox("Contact")).toBeNull();
    expect(api.listUsers).not.toHaveBeenCalled();
    expect(api.listContacts).not.toHaveBeenCalled();
    const rows = screen.getAllByTestId("reveal-row");
    expect(rows.length).toBeGreaterThan(0);
    const a = within(rows[0]!).getAllByRole("link");
    expect(a.some((l) => hrefOf(l).searchParams.has("actorUserId"))).toBe(true);
    expect(a.some((l) => hrefOf(l).searchParams.has("contactId"))).toBe(true);
  });

  it("listUsers refused (403): no Who box; the table, Contact and the other filters are normal", async () => {
    const list = vi.fn(async (_q?: unknown) => { throw new ApiError(403, "FORBIDDEN", "No.", "req_1"); });
    await mount("usr-haeun", { mode: "ALL", ...WIDE }, { listUsers: list });
    expect(list).toHaveBeenCalled();
    expect(maybeBox("Who")).toBeNull();
    expect(box("Contact")).toBeInTheDocument();
    expect(screen.getAllByTestId("reveal-row").length).toBeGreaterThan(0);
    expect(screen.getByTestId("rr-mode")).toBeInTheDocument();
    expect(screen.getByTestId("rr-customer")).toBeInTheDocument();
    expect(screen.queryByTestId("rr-error")).toBeNull();
  });

  it("the staff read fails: no Contact box; Who and the table stay", async () => {
    const list = vi.fn(async (_q?: unknown) => { throw new ApiError(500, "INTERNAL", "Down.", "req_2"); });
    await mount("usr-haeun", { mode: "ALL", ...WIDE }, { listContacts: list });
    expect(maybeBox("Contact")).toBeNull();
    expect(box("Who")).toBeInTheDocument();
    expect(screen.getAllByTestId("reveal-row").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("rr-error")).toBeNull();
  });
});

describe("Contact reveals, Customer filter and the Contact options", () => {
  it("Customer=hanbit asks listContacts for exactly { customerId } once and adds that customer's people to the options", async () => {
    const { api, base } = await mount("usr-haeun", { customer: "hanbit" });
    const id = (await base.scopeTree()).customers.find((c) => c.slug === "hanbit")!.id;
    const customerCalls = api.listContacts.mock.calls.filter((c) => !("kind" in (c[0] as object)));
    expect(customerCalls).toHaveLength(1);
    expect(customerCalls[0]![0]).toStrictEqual({ customerId: id });
    const staffCalls = api.listContacts.mock.calls.filter((c) => "kind" in (c[0] as object));
    expect(staffCalls).toHaveLength(1);
    type(box("Contact"), "");
    const names = optionTexts(box("Contact")).map((t) => t.trim());
    for (const n of ["Eunbi Song", "Hyunwoo Ahn", "Junho Park", "Haeun Kim"]) expect(names.some((t) => t.startsWith(n)), n).toBe(true);
    // the staff are not listed twice
    expect(names.filter((t) => t.startsWith("Junho Park"))).toHaveLength(1);
    expect(names.filter((t) => t.startsWith("Haeun Kim"))).toHaveLength(1);
  });

  it("without a Customer, no call for a customer's people", async () => {
    const { api } = await mount("usr-haeun", {});
    expect(api.listContacts.mock.calls.filter((c) => "customerId" in (c[0] as object))).toHaveLength(0);
  });

  it("a slug the scope tree does not have: no call for a customer's people", async () => {
    const { api } = await mount("usr-haeun", { customer: "nosuchcustomer" }, { listContactReveals: vi.fn(async (_q?: unknown) => ({ items: [], nextCursor: null })) });
    expect(api.listContacts.mock.calls.filter((c) => "customerId" in (c[0] as object))).toHaveLength(0);
  });

  it("a cut-off customer list says 'Showing part of the list'", async () => {
    await mount("usr-haeun", { customer: "hanbit" }, { listContacts: vi.fn(async (q: object) => ("kind" in q ? { items: STAFF, nextCursor: null } : { items: CUSTOMER_PEOPLE, nextCursor: "more" })) });
    expect(screen.getByText(/Showing part of the list/)).toBeInTheDocument();
  });

  it("a truncated staff read (cursor repeats) says 'Showing part of the list'", async () => {
    await mount("usr-haeun", {}, { listContacts: vi.fn(async (_q?: unknown) => ({ items: STAFF, nextCursor: "same" })) });
    expect(screen.getByText(/Showing part of the list/)).toBeInTheDocument();
  });

  it("complete lists: no such note", async () => {
    await mount("usr-haeun", { customer: "hanbit" });
    expect(screen.queryByText(/Showing part of the list/)).toBeNull();
  });
});

describe("no contact values anywhere", () => {
  it("not in options, table or count line: no '•••', no address or number from a contact record", async () => {
    await mount("usr-haeun", { customer: "hanbit", mode: "ALL", ...WIDE });
    type(box("Who"), "");
    type(box("Contact"), "");
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("•••");
    expect(text).not.toContain("hanbit.example");
    expect(text).not.toContain("4821");
    expect(text).not.toContain("msp.example");
    expect(screen.queryAllByTestId("reveal-row").length).toBeGreaterThan(0);
    expect(screen.getByTestId("rr-count").textContent).not.toMatch(/•|@/);
  });

  it("an option is a name, plus a customer name at most", async () => {
    await mount("usr-haeun", { customer: "hanbit" });
    const input = box("Contact");
    type(input, "");
    const names = ["Haeun Kim", "Minjae Lee", "Junho Park", "Eunbi Song", "Hyunwoo Ahn"];
    const opts = optionTexts(input);
    expect(opts.length).toBeGreaterThan(0);
    for (const o of opts) {
      const left = names.reduce((s, n) => s.replace(n, ""), o).replace(/Hanbit[A-Za-z ]*/, "").replace(/[\s·\-–—,()]/g, "");
      expect(left, o).toBe("");
    }
  });
});

describe("names in the table filter by that person", () => {
  const recent = () => new Date(Date.now() - 60_000).toISOString();
  it("reveals: Who → actorUserId, Contact → contactId; the filters and the Period stay; pages, asof and cursor do not", async () => {
    await mount("usr-haeun", { mode: "ALL", customer: "hanbit", range: "7d", pages: "2", asof: recent() }, { listContactReveals: vi.fn(async (_q?: unknown) => ({ items: [REVEAL], nextCursor: null })) });
    const row = screen.getByTestId("reveal-row");
    const who = hrefOf(within(row).getByRole("link", { name: "Haeun Kim" }));
    const con = hrefOf(within(row).getByRole("link", { name: "Eunbi Song" }));
    expect(who.pathname).toBe("/settings/audit-log");
    expect(who.searchParams.get("actorUserId")).toBe("usr_haeun");
    expect(con.searchParams.get("contactId")).toBe("ct_eunbi");
    for (const u of [who, con]) {
      expect(u.searchParams.get("mode")).toBe("ALL");
      expect(u.searchParams.get("customer")).toBe("hanbit");
      expect(u.searchParams.get("range")).toBe("7d");
      for (const k of ["pages", "asof", "cursor"]) expect(u.searchParams.has(k), k).toBe(false);
    }
  });

  it("reveals with Custom days: from and to stay", async () => {
    await mount("usr-haeun", { mode: "ALL", range: "custom", from: "2026-11-01", to: "2026-11-30" }, { listContactReveals: vi.fn(async (_q?: unknown) => ({ items: [REVEAL], nextCursor: null })) });
    const u = hrefOf(within(screen.getByTestId("reveal-row")).getByRole("link", { name: "Haeun Kim" }));
    expect(u.searchParams.get("range")).toBe("custom");
    expect(u.searchParams.get("from")).toBe("2026-11-01");
    expect(u.searchParams.get("to")).toBe("2026-11-30");
  });

  it("links: By (a user) → actorUserId, Login → userId, Staff before and after → contactId; System and empty sides are not links", async () => {
    await mount("usr-haeun", { view: "links", action: "UNLINK", range: "7d", pages: "2", asof: recent() }, { listUserContactLinks: vi.fn(async (_q?: unknown) => ({ items: LINKS, nextCursor: null })) });
    const [r1, r2] = screen.getAllByTestId("ul-row") as [HTMLElement, HTMLElement];
    const cell = (r: HTMLElement, label: string) => r.querySelector(`td[data-label="${label}"]`)!;
    const by = hrefOf(cell(r1, "By").querySelector("a")!);
    const login = hrefOf(cell(r1, "Login").querySelector("a")!);
    const before = hrefOf(cell(r1, "Staff before").querySelector("a")!);
    expect(by.searchParams.get("actorUserId")).toBe("usr_haeun");
    expect(login.searchParams.get("userId")).toBe("usr_sora");
    expect(before.searchParams.get("contactId")).toBe("ct_junho");
    for (const u of [by, login, before]) {
      expect(u.searchParams.get("view")).toBe("links");
      expect(u.searchParams.get("action")).toBe("UNLINK");
      expect(u.searchParams.get("range")).toBe("7d");
      for (const k of ["pages", "asof", "cursor"]) expect(u.searchParams.has(k), k).toBe(false);
    }
    expect(cell(r1, "Staff after").querySelector("a")).toBeNull();
    expect(cell(r2, "By").textContent).toBe("System");
    expect(cell(r2, "By").querySelector("a")).toBeNull();
    expect(cell(r2, "Staff before").querySelector("a")).toBeNull();
    expect(hrefOf(cell(r2, "Staff after").querySelector("a")!).searchParams.get("contactId")).toBe("ct_haeun");
  });
});

describe("Login ↔ staff links, the people filters", () => {
  it("ADMIN of all customers: Login, Staff and By comboboxes; each pick and Apply put its key in the address", async () => {
    await mount("usr-haeun", { view: "links" });
    for (const n of ["Login", "Staff", "By"]) expect(box(n)).toHaveAccessibleName(n);
    pick("Login", "sora");
    pick("Staff", "junho");
    pick("By", "haeun");
    fireEvent.click(screen.getByTestId("ul-apply"));
    const u = pushed();
    expect(u.searchParams.get("view")).toBe("links");
    expect(u.searchParams.get("userId")).toBe("usr_sora");
    expect(u.searchParams.get("contactId")).toBe("ct_junho");
    expect(u.searchParams.get("actorUserId")).toBe("usr_haeun");
  });

  it("each key in the address reaches GET /user-contact-links", async () => {
    const list = vi.fn(async (_q?: unknown) => ({ items: LINKS, nextCursor: null }));
    await mount("usr-haeun", { view: "links", userId: "usr_sora", contactId: "ct_junho", actorUserId: "usr_haeun" }, { listUserContactLinks: list });
    expect(list.mock.calls[0]![0]).toMatchObject({ userId: "usr_sora", contactId: "ct_junho", actorUserId: "usr_haeun" });
    expect(box("Login").value).toBe("Sora Yoon");
    expect(box("Staff").value).toBe("Junho Park");
    expect(box("By").value).toBe("Haeun Kim");
  });

  it.each(["operator", "viewer"] as const)("%s: the existing role message, no filters at all, no people read", async (role) => {
    const who = role === "operator" ? "usr-minjae" : "usr-sora";
    const { api } = await mount(who, { view: "links" });
    expect(screen.getByTestId("ul-error").textContent).toContain("The link log needs the Admin role.");
    expect(screen.queryByTestId("ul-filters")).toBeNull();
    for (const n of ["Login", "Staff", "By"]) expect(maybeBox(n)).toBeNull();
    expect(api.listUsers).not.toHaveBeenCalled();
    expect(api.listContacts).not.toHaveBeenCalled();
  });

  it("listUsers refused: no Login and no By; Staff stays; the table is normal", async () => {
    const list = vi.fn(async (_q?: unknown) => { throw new ApiError(403, "FORBIDDEN", "No.", "req_3"); });
    await mount("usr-haeun", { view: "links" }, { listUsers: list, listUserContactLinks: vi.fn(async (_q?: unknown) => ({ items: LINKS, nextCursor: null })) });
    expect(maybeBox("Login")).toBeNull();
    expect(maybeBox("By")).toBeNull();
    expect(box("Staff")).toBeInTheDocument();
    expect(screen.getAllByTestId("ul-row")).toHaveLength(2);
  });

  it("the staff read fails: no Staff; Login and By stay", async () => {
    await mount("usr-haeun", { view: "links" }, { listContacts: vi.fn(async (_q?: unknown) => { throw new ApiError(500, "INTERNAL", "Down.", "req_4"); }) });
    expect(maybeBox("Staff")).toBeNull();
    expect(box("Login")).toBeInTheDocument();
    expect(box("By")).toBeInTheDocument();
  });

  it("no contact value in the options, table or count line", async () => {
    await mount("usr-haeun", { view: "links" }, { listUserContactLinks: vi.fn(async (_q?: unknown) => ({ items: LINKS, nextCursor: null })) });
    for (const n of ["Login", "Staff", "By"]) type(box(n), "");
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("•••");
    expect(text).not.toContain("hanbit.example");
    expect(text).not.toContain("4821");
  });
});

describe("ids that are not ids are not sent", () => {
  const BAD = ["a b", "../x", "x".repeat(129), "..", ""];
  it.each(BAD)("reveals: actorUserId and contactId %j", async (bad) => {
    const list = vi.fn(async (_q?: unknown) => ({ items: [REVEAL], nextCursor: null }));
    await mount("usr-haeun", { actorUserId: bad, contactId: bad }, { listContactReveals: list });
    const q = list.mock.calls[0]![0] as Record<string, unknown>;
    expect("actorUserId" in q).toBe(false);
    expect("contactId" in q).toBe(false);
  });
  it.each(BAD)("links: userId, contactId and actorUserId %j", async (bad) => {
    const list = vi.fn(async (_q?: unknown) => ({ items: LINKS, nextCursor: null }));
    await mount("usr-haeun", { view: "links", userId: bad, contactId: bad, actorUserId: bad }, { listUserContactLinks: list });
    const q = list.mock.calls[0]![0] as Record<string, unknown>;
    for (const k of ["userId", "contactId", "actorUserId"]) expect(k in q, k).toBe(false);
  });
  it("an id of exactly 128 characters is sent", async () => {
    const id = "a".repeat(128);
    const list = vi.fn(async (_q?: unknown) => ({ items: [REVEAL], nextCursor: null }));
    await mount("usr-haeun", { actorUserId: id }, { listContactReveals: list });
    expect((list.mock.calls[0]![0] as { actorUserId?: string }).actorUserId).toBe(id);
  });
});

describe("a 400 from the server", () => {
  const bad = () => new ApiError(400, "VALIDATION_FAILED", "Invalid.", "req_5", { fields: [{ field: "actorUserId", message: "bad" }] });
  it("reveals: 'Some filters were not valid. Clear the filters and try again.'", async () => {
    await mount("usr-haeun", { actorUserId: "usr_x" }, { listContactReveals: vi.fn(async (_q?: unknown) => { throw bad(); }) });
    expect(screen.getByRole("alert").textContent).toContain("Some filters were not valid. Clear the filters and try again.");
    expect(screen.queryAllByTestId("reveal-row")).toHaveLength(0);
  });
  it("links: the existing 400 words", async () => {
    await mount("usr-haeun", { view: "links", userId: "usr_x" }, { listUserContactLinks: vi.fn(async (_q?: unknown) => { throw bad(); }) });
    expect(screen.getByTestId("ul-error").textContent).toContain("Some filters were not valid. Clear the filters and try again.");
  });
});
