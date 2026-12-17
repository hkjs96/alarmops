/**
 * #362: MSP-wide changes are offered only to an ADMIN whose GET /me says mspWide (API-CONTRACT). Pages are read with the mock API as the
 * ADMIN of all customers (usr-haeun, mspWide true) and as the narrowed ADMIN (usr-narrow-admin, mspWide false): same role, other range.
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MOCK_USERS, createMockApi, createStore } from "@/lib/api/mock/mock-api";
import { NARROWED_TEXT } from "./msp-wide-test-text";

const state = vi.hoisted(() => ({ sub: "usr-haeun" }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, refresh() {} }), usePathname: () => "/customers", notFound: () => { throw new Error("notFound"); } }));
vi.mock("@/lib/auth", () => ({ requireSession: async () => ({ sub: state.sub }) }));
const store = createStore();
vi.mock("@/lib/api", () => ({
  isMock: () => true,
  nowMs: () => Date.parse("2026-11-10T00:00:00Z"),
  getApi: async () => createMockApi(store, undefined, MOCK_USERS[state.sub]!),
}));

import { ShellContext, type ShellApi } from "@/components/ShellContext";
import { RespondersCard } from "./call-order/RespondersCard";
import CustomersPage from "./customers/page";
import PeoplePage from "./people/page";
import IntegrationsPage from "./settings/integrations/page";
import UsersPage from "./settings/users/page";
import { RotationsScreen } from "./call-order/rotations/RotationsScreen";
import { addStaffErrorText } from "./people/add-staff-error";

const render = async (sub: string, page: (p: { searchParams: Promise<Record<string, string>> }) => Promise<unknown>) => {
  state.sub = sub;
  const shell = { user: { id: "u", name: "U", role: "ADMIN" }, sel: {}, label: "All customers", filtered: false, totalCustomers: 14 } as unknown as ShellApi;
  const el = (await page({ searchParams: Promise.resolve({}) })) as never;
  return renderToStaticMarkup(createElement(ShellContext.Provider, { value: shell }, el));
};

describe("/me mspWide in the mock", () => {
  it("the narrowed ADMIN has mspWide false, the others true (portal false)", async () => {
    expect((await createMockApi(store, undefined, MOCK_USERS["usr-narrow-admin"]!).me()).mspWide).toBe(false);
    expect((await createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!).me()).mspWide).toBe(true);
    expect((await createMockApi(store, undefined, MOCK_USERS["usr-portal"]!).me()).mspWide).toBe(false);
  });
});

describe("dev login", () => {
  it("?as=admin-narrow signs in the narrowed mock ADMIN", async () => {
    const { DEV_USERS } = await import("@/lib/auth/session");
    expect(DEV_USERS["admin-narrow"]!.sub).toBe("usr-narrow-admin");
    expect(MOCK_USERS[DEV_USERS["admin-narrow"]!.sub]).toMatchObject({ role: "ADMIN", scoped: true });
  });
});

describe("Responders: Change template", () => {
  const card = async (sub: string) => {
    const api = createMockApi(store, undefined, MOCK_USERS[sub]!);
    const me = await api.me();
    const node = (await api.scopeTree()).customers[0]!;
    const [path, health, responders, rotations, staff] = await Promise.all([api.pagingPath({ customer: node.slug }), api.pagingHealth(node.id), api.getResponders(node.id), api.listRotations({ customerId: node.id }), api.listStaff()]);
    const shell = { user: { id: me.id, name: me.name, role: me.role, mspWide: me.mspWide }, sel: {}, label: "All", filtered: false, totalCustomers: 14, toast: vi.fn(), clearToast: vi.fn() } as unknown as ShellApi;
    return renderToStaticMarkup(createElement(ShellContext.Provider, { value: shell }, createElement(RespondersCard, { customer: node.id, customerName: node.name, services: 3, responders, staff, steps: path.steps, customerSteps: path.steps, customerRepeat: path.repeatCount, rotations, health, blocked: null })));
  };
  it("is active for the ADMIN of all customers", async () => {
    const html = await card("usr-haeun");
    expect(html).toMatch(/data-testid="co-template-change"(?![^>]*disabled)/);
  });
  it("is off for the narrowed ADMIN, with the reason in words", async () => {
    const html = await card("usr-narrow-admin");
    expect(html).toMatch(/data-testid="co-template-change"[^>]*disabled|disabled=""[^>]*data-testid="co-template-change"/);
    expect(html).toContain(NARROWED_TEXT);
  });
});

describe("Customers: New customer", () => {
  it("is offered to the ADMIN of all customers", async () => {
    expect(await render("usr-haeun", CustomersPage)).toContain('data-testid="new-customer"');
  });
  it("is not offered to the narrowed ADMIN, who is told why", async () => {
    const html = await render("usr-narrow-admin", CustomersPage);
    expect(html).not.toContain('data-testid="new-customer"');
    expect(html).toContain(NARROWED_TEXT);
  });
});

describe("People: Add staff member", () => {
  it("is active for the ADMIN of all customers", async () => {
    expect(await render("usr-haeun", PeoplePage)).not.toContain('aria-disabled="true"');
  });
  it("is disabled for the narrowed ADMIN with the reason in words", async () => {
    const html = await render("usr-narrow-admin", PeoplePage);
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain(NARROWED_TEXT);
  });
});

describe("Settings pages", () => {
  it("Integrations and Users are not available to the narrowed ADMIN, and say why", async () => {
    for (const page of [IntegrationsPage, UsersPage]) {
      const html = await render("usr-narrow-admin", page);
      expect(html).toContain("Not available for your role");
      expect(html).toContain("limited to some customers");
    }
  });
  it("OPERATOR keeps the old wording on all three pages (the new reason is for a narrowed ADMIN only)", async () => {
    for (const page of [IntegrationsPage, UsersPage]) {
      const html = await render("usr-minjae", page);
      expect(html).toContain("Only admins with access to all customers can manage");
      expect(html).not.toContain("limited to some customers");
    }
    const people = await render("usr-minjae", PeoplePage);
    expect(people).toContain("Adding staff needs the Admin role.");
    expect(people).not.toContain("limited to some customers");
  });
  it("are available to the ADMIN of all customers", async () => {
    expect(await render("usr-haeun", IntegrationsPage)).not.toContain("Not available for your role");
    expect(await render("usr-haeun", UsersPage)).not.toContain("Not available for your role");
  });
});

describe("People: Mark e-mail verified (staff contact writes are 404 for a narrowed ADMIN)", () => {
  it("is offered to the ADMIN of all customers", async () => {
    expect(await render("usr-haeun", PeoplePage)).toContain('data-testid="pp-verify-btn"');
  });
  it("is not offered to the narrowed ADMIN", async () => {
    expect(await render("usr-narrow-admin", PeoplePage)).not.toContain('data-testid="pp-verify-btn"');
  });
});

describe("People: Add staff member refused by the server", () => {
  it("403 FORBIDDEN and the 404 a narrowed ADMIN gets say the MSP-wide sentence", () => {
    for (const code of ["FORBIDDEN", "NOT_FOUND"]) expect(addStaffErrorText({ code, message: "x" })).toBe("Only an admin with access to all customers can do this. Nothing was changed.");
  });
  it("ROLE_REQUIRED keeps the role wording", () => {
    expect(addStaffErrorText({ code: "ROLE_REQUIRED", message: "x", details: { role: "ADMIN" } })).toContain("needs the Admin role");
  });
});

describe("Rotations: shared (MSP) rotation edit", () => {
  const rot = { id: "rot_a", scope: "MSP", name: "Night", cadence: "DAILY", handover: { minute: 540 }, version: 1, members: [{ contactId: "ct_a", name: "A" }], onShift: null, customerId: null } as never;
  const screen = (user: Record<string, unknown>) => {
    const shell = { user: { id: "u", name: "U", ...user }, sel: {}, toast: vi.fn(), clearToast: vi.fn(), setLeaveGuard: vi.fn(), requestLeave: (p: () => void) => p() } as unknown as ShellApi;
    return renderToStaticMarkup(createElement(ShellContext.Provider, { value: shell }, createElement(RotationsScreen, { rotations: [rot], staff: [], serverNow: Date.parse("2026-11-10T00:00:00Z") })));
  };
  it("ADMIN of all customers: New and Edit are offered", () => {
    const html = screen({ role: "ADMIN", mspWide: true });
    expect(html).toContain("New shared rotation");
    expect(html).toContain("Edit members");
  });
  it("narrowed ADMIN: not offered, the MSP-wide reason is shown", () => {
    const html = screen({ role: "ADMIN", mspWide: false });
    expect(html).not.toContain("New shared rotation");
    expect(html).not.toContain("Edit members");
    expect(html).toContain(NARROWED_TEXT);
  });
  it("an older server (mspWide absent) closes it like narrowed", () => {
    expect(screen({ role: "ADMIN" })).not.toContain("Edit members");
  });
  it("OPERATOR keeps the role wording", () => {
    const html = screen({ role: "OPERATOR", mspWide: false });
    expect(html).toContain("Changing a rotation needs the Admin role. You are signed in as Operator.");
    expect(html).not.toContain("limited to some customers");
  });
});
