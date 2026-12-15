/**
 * #339 pages: Unknown without busAllowlistStatus, Admin-only visibility, and the e2e assertions that must keep passing.
 * Assumed: the allow-list state chip is [data-testid=bus-state] on the onboarding connection step and on the customer's
 * Connection card (one per account row). Non-Admins never get the accounts, the status, the chip or the manual inputs.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MOCK_USERS, createMockApi, createStore } from "@/lib/api/mock/mock-api";

const state = vi.hoisted(() => ({ sub: "usr-haeun", strip: false }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, refresh() {} }), usePathname: () => "/customers/mirae/onboarding", notFound: () => { throw new Error("notFound"); } }));
vi.mock("@/lib/auth", () => ({ requireSession: async () => ({ sub: state.sub }) }));
const store = createStore();
const stripBus = <T,>(v: T): T => {
  const walk = (x: unknown): unknown => Array.isArray(x) ? x.map(walk) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).filter(([k]) => k !== "busAllowlistStatus").map(([k, y]) => [k, walk(y)])) : x;
  return walk(v) as T;
};
vi.mock("@/lib/api", () => ({
  isMock: () => true,
  getApi: async () => {
    const api = createMockApi(store, undefined, MOCK_USERS[state.sub]!);
    if (!state.strip) return api;
    return new Proxy(api, { get: (t, k) => { const f = (t as never)[k]; return typeof f === "function" ? async (...a: unknown[]) => stripBus(await (f as (...x: unknown[]) => unknown).apply(t, a)) : f; } });
  },
}));

import Page from "./[id]/onboarding/page";
import { ConnectionCard } from "./ConnectionCard";

const onboarding = async (sub: string, strip = false) => {
  state.sub = sub; state.strip = strip;
  return renderToStaticMarkup(await Page({ params: Promise.resolve({ id: "mirae" }), searchParams: Promise.resolve({ step: "connection" }) }));
};
const card = async (sub: string, strip = false) => {
  state.sub = sub; state.strip = strip;
  const api = (await (await import("@/lib/api")).getApi());
  const c = (await api.scopeTree()).customers.find((x) => x.slug === "mirae")!;
  return renderToStaticMarkup(await ConnectionCard({ customerId: c.id, slug: c.slug, name: c.name }));
};

describe("no busAllowlistStatus in the responses (older server): Unknown, no exception", () => {
  it("the onboarding connection step shows a mute dash chip", async () => {
    const html = await onboarding("usr-haeun", true);
    expect(html).toContain('data-testid="bus-state"');
    expect(html).toMatch(/data-testid="bus-state"[^>]*>(?:<span class="mk dash"|.*?)Unknown/s);
    expect(html).toMatch(/class="st ob-st mute"[^>]*data-testid="bus-state"|data-testid="bus-state"[^>]*class="st ob-st mute"|mute[^>]*>[^<]*<span class="mk dash"[^>]*><\/span>Unknown/);
  });
  it("the customer's Connection card shows it for each account", async () => {
    const html = await card("usr-haeun", true);
    expect(html).toContain('data-testid="conn-account"');
    expect(html).toContain('data-testid="bus-state"');
    expect(html).toContain("Unknown");
  });
});

describe("visibility (the existing Admin rules do not move)", () => {
  it("Admin: the state chip and the manual inputs are on the connection step (control)", async () => {
    const html = await onboarding("usr-haeun");
    expect(html).toContain('data-testid="bus-state"');
    expect(html).toContain('data-testid="allowlist-inputs"');
  });
  it.each(["usr-minjae", "usr-sora"])("%s (not Admin): no account rows, no allow-list state, no manual input values", async (who) => {
    const html = await onboarding(who);
    expect(html).not.toContain('data-testid="bus-state"');
    expect(html).not.toContain('data-testid="allowlist-inputs"');
    expect(html).not.toContain('data-testid="al-action-value"');
    expect(html).not.toMatch(/ao-[0-9a-f]{64}/);
    expect(html).toContain("needs the Admin role");
  });
  it("a portal user cannot open the onboarding page at all (notFound before any account is read)", () => {
    const onb = readFileSync(join(process.cwd(), "src/app/customers/[id]/onboarding/page.tsx"), "utf8");
    expect(onb).toMatch(/me\.kind === "CUSTOMER"\) notFound\(\)/);
  });
  it("the source conditions are unchanged: accounts and /status load only for canWrite (ADMIN), ConnectionCard only for ADMIN and not portal", () => {
    const onb = readFileSync(join(process.cwd(), "src/app/customers/[id]/onboarding/page.tsx"), "utf8");
    expect(onb).toMatch(/const canWrite = roleAtLeast\(me\.role, "ADMIN"\)/);
    expect(onb).toMatch(/if \(canWrite\) \{\s*accounts = await api\.listAccounts/);
    const page = readFileSync(join(process.cwd(), "src/app/customers/[id]/page.tsx"), "utf8");
    expect(page).toMatch(/!portal && me\.role === "ADMIN" && status !== "TERMINATED" \? <ConnectionCard/);
  });
});

describe("e2e assertions the change must keep (read from the spec files, which this PR does not edit)", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), "e2e", rel), "utf8");
  it("onboarding spec: next-steps contains bus-allowlist and al-action-value is add", () => {
    const s = read("zzzzzzzzzzz-onboarding.spec.ts");
    expect(s).toContain('getByTestId("al-action-value")).toHaveText("add")');
    expect(s).toContain('getByTestId("next-steps")).toContainText("bus-allowlist")');
  });
  it("customer-status spec: ob-mark-BUS_ALLOWLIST_REMOVED click, 44 px and no horizontal scroll at 390 px", () => {
    const s = read("zzzzzz-customer-status.spec.ts");
    expect(s).toContain('getByTestId("ob-mark-BUS_ALLOWLIST_REMOVED")');
    expect(s).toContain("toBeGreaterThanOrEqual(44)");
    expect(s).toContain("setViewportSize({ width: 390");
  });
});
