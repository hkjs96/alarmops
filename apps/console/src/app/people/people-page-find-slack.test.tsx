/**
 * People page › who gets "Find in Slack…" (pp-slack-find-btn) and the "found by e-mail" mark (pp-slack-verified-lookup) (#398).
 * The page is rendered on a fake API whose rows are made here, so the expected outcome comes from API-CONTRACT "직원 Slack 자동 연결" and not from the page:
 *  - a target is a staff person with NO Slack id (SLACK NOT_SET) and a VERIFIED e-mail; the button is for an ADMIN whose range is all customers only
 *    (GET /me mspWide true AND GET /users answers: a narrowed ADMIN gets 403 on the lookup, OPERATOR and VIEWER too);
 *  - a narrowed ADMIN reads MSP_WIDE_NARROWED (the page's usual words for a button that is off because of the range);
 *  - the mark is for a Slack that is VERIFIED with via EMAIL_LOOKUP only (not admin:*, not code, not null).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiError } from "@/lib/api/client";
import type { ChannelState, ContactChannelInfo, ContactChannelKey, ContactRecord } from "@/lib/api/types";
import { MSP_WIDE_NARROWED } from "@/lib/msp-wide";
import { ShellContext, type ShellApi } from "@/components/ShellContext";

const h = vi.hoisted(() => ({ me: { role: "ADMIN", mspWide: true } as { role: "ADMIN" | "OPERATOR" | "VIEWER"; mspWide: boolean }, usersFail: false }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, refresh() {} }), usePathname: () => "/people", notFound: () => { throw new Error("notFound"); } }));
vi.mock("@/lib/auth", () => ({ requireSession: async () => ({ sub: "usr_me" }) }));

const info = (status: ChannelState, via: string | null = null): ContactChannelInfo => ({ status, via, at: null, expiresAt: null });
const person = (id: string, name: string, c: Partial<Record<ContactChannelKey, ChannelState>>, slackVia: string | null = null): ContactRecord => ({
  id, kind: "INTERNAL", name, active: true,
  emailMasked: c.EMAIL && c.EMAIL !== "NOT_SET" ? `${name[0]!.toLowerCase()}•••@msp.example` : null, phoneMasked: null,
  hasSlack: c.SLACK !== undefined && c.SLACK !== "NOT_SET",
  channels: { SLACK: info(c.SLACK ?? "NOT_SET", slackVia), EMAIL: info(c.EMAIL ?? "NOT_SET"), SMS: info(c.SMS ?? "NOT_SET"), VOICE: info(c.VOICE ?? "NOT_SET") },
  needsAction: false, canReveal: false, revealRequiresReason: false, customerCount: 0,
});
const PEOPLE: ContactRecord[] = [
  person("ct_target", "Alma Target", { SLACK: "NOT_SET", EMAIL: "VERIFIED" }),
  person("ct_found", "Bo Found", { SLACK: "VERIFIED", EMAIL: "VERIFIED" }, "EMAIL_LOOKUP"),
  person("ct_mail_unverified", "Cy Unverified", { SLACK: "NOT_SET", EMAIL: "UNVERIFIED" }),
  person("ct_admin_marked", "Di Marked", { SLACK: "VERIFIED", EMAIL: "VERIFIED" }, "admin:Haeun Kim"),
  person("ct_code", "Ed Code", { SLACK: "VERIFIED", EMAIL: "VERIFIED" }, "code"),
  person("ct_via_null", "Flo Null", { SLACK: "VERIFIED", EMAIL: "VERIFIED" }, null),
  person("ct_slack_unverified", "Gus Slack", { SLACK: "UNVERIFIED", EMAIL: "VERIFIED" }),
  person("ct_nothing", "Hal Nothing", { SLACK: "NOT_SET", EMAIL: "NOT_SET" }),
  person("ct_mail_sent", "Ivy Sent", { SLACK: "NOT_SET", EMAIL: "LINK_SENT" }),
];
const fakeApi = () => ({
  me: async () => ({ id: "usr_me", name: "Me", email: "me@msp.example", role: h.me.role, kind: "INTERNAL", contactId: null, mspWide: h.me.mspWide }),
  listContacts: async () => ({ items: PEOPLE, nextCursor: null }),
  listStaff: async () => PEOPLE.map((p) => ({ contactId: p.id, name: p.name, channels: Object.fromEntries((Object.keys(p.channels) as ContactChannelKey[]).map((k) => [k, p.channels[k].status])) })),
  listRotations: async () => [],
  listUsers: async () => { if (h.usersFail) throw new ApiError(403, "FORBIDDEN", "no", "r"); return { items: [], nextCursor: null }; },
});
vi.mock("@/lib/api", () => ({ isMock: () => false, nowMs: () => Date.parse("2026-11-09T00:00:00Z"), getApi: async () => fakeApi() }));

import Page from "./page";

const html = async (role: "ADMIN" | "OPERATOR" | "VIEWER", mspWide: boolean, usersFail = false) => {
  h.me = { role, mspWide }; h.usersFail = usersFail;
  const ui = await Page({ searchParams: Promise.resolve({}) });
  return renderToStaticMarkup(<ShellContext.Provider value={{ user: { id: "u", name: "U", role }, label: "All customers" } as unknown as ShellApi}>{ui}</ShellContext.Provider>);
};
const rows = (markup: string) => [...new DOMParser().parseFromString(markup, "text/html").querySelectorAll('[data-testid="people-row"]')];
const count = (row: Element, id: string) => row.querySelectorAll(`[data-testid="${id}"]`).length;

describe("Find in Slack…", () => {
  it("an ADMIN with all customers (mspWide, GET /users answers): the button on the rows with SLACK NOT_SET and EMAIL VERIFIED only", async () => {
    const rs = rows(await html("ADMIN", true));
    expect(rs.length).toBe(PEOPLE.length);
    for (const row of rs) {
      const p = PEOPLE.find((x) => x.id === row.getAttribute("data-person"))!;
      const target = p.channels.SLACK.status === "NOT_SET" && p.channels.EMAIL.status === "VERIFIED";
      expect(count(row, "pp-slack-find-btn"), p.id).toBe(target ? 1 : 0);
    }
    expect(rs.filter((r) => count(r, "pp-slack-find-btn") === 1).map((r) => r.getAttribute("data-person"))).toEqual(["ct_target"]);
  });
  it("a row whose Slack is already there, or whose e-mail is not verified, has none", async () => {
    const rs = rows(await html("ADMIN", true));
    for (const id of ["ct_found", "ct_mail_unverified", "ct_slack_unverified", "ct_nothing", "ct_mail_sent", "ct_admin_marked"]) {
      expect(count(rs.find((r) => r.getAttribute("data-person") === id)!, "pp-slack-find-btn"), id).toBe(0);
    }
  });
  it("a narrowed ADMIN (mspWide false), even when GET /users answers: no button on any row, and the narrowed-range sentence is on the page", async () => {
    const markup = await html("ADMIN", false);
    expect(markup).not.toContain('data-testid="pp-slack-find-btn"');
    expect(markup).toContain(MSP_WIDE_NARROWED);
  });
  it("an ADMIN (mspWide) whose GET /users is refused with 403: no button anywhere (fail closed)", async () => {
    expect(await html("ADMIN", true, true)).not.toContain('data-testid="pp-slack-find-btn"');
  });
  it("an OPERATOR and a VIEWER: no button anywhere", async () => {
    expect(await html("OPERATOR", true)).not.toContain('data-testid="pp-slack-find-btn"');
    expect(await html("VIEWER", false)).not.toContain('data-testid="pp-slack-find-btn"');
  });
  it("no page carries an e-mail address or a Slack id", async () => {
    const markup = await html("ADMIN", true);
    expect(markup).not.toMatch(/[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\.[a-z]+/); // only the masked form (x•••@msp.example) is there
    expect(markup).not.toMatch(/\bU0[A-Z0-9]{8,}\b/);
  });
});

describe("the 'found by e-mail' mark", () => {
  it("only a Slack that is VERIFIED with via EMAIL_LOOKUP has it", async () => {
    const rs = rows(await html("ADMIN", true));
    expect(rs.filter((r) => count(r, "pp-slack-verified-lookup") > 0).map((r) => r.getAttribute("data-person"))).toEqual(["ct_found"]);
    for (const id of ["ct_admin_marked", "ct_code", "ct_via_null", "ct_target", "ct_slack_unverified"]) {
      expect(count(rs.find((r) => r.getAttribute("data-person") === id)!, "pp-slack-verified-lookup"), id).toBe(0);
    }
  });
  it("the mark says it in words (not a colour or a shape alone)", async () => {
    const row = rows(await html("ADMIN", true)).find((r) => r.getAttribute("data-person") === "ct_found")!;
    const t = row.querySelector('[data-testid="pp-slack-verified-lookup"]')!.textContent!;
    expect(t).toMatch(/Slack/);
    expect(t).toMatch(/e-?mail/i);
  });
});
