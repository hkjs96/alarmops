/** Settings › Users: the Scope column (#39 PR D). The header, one cell per row with a testid, a card label for the phone layout. */
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { UserItem } from "@/lib/api/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }), usePathname: () => "/settings/users" }));
vi.mock("./actions", () => ({ addUserAccount: vi.fn(), changeUserAccount: vi.fn(), linkUserContact: vi.fn() }));

import { ShellContext, type ShellApi } from "@/components/ShellContext";
import { UsersScreen } from "./UsersScreen";

const base = { googleBound: false, lastLoginAt: null, createdAt: "2026-10-01T00:00:00Z", contactId: null, contactName: null, status: "ACTIVE" } as const;
const USERS: UserItem[] = [
  { ...base, id: "usr_admin", name: "Ada Admin", kind: "INTERNAL", customerId: null, role: "ADMIN", emailMasked: "a•••@msp.example" },
  { ...base, id: "usr_op", name: "Olga Operator", kind: "INTERNAL", customerId: null, role: "OPERATOR", emailMasked: "o•••@msp.example" },
  { ...base, id: "usr_portal", name: "Pia Portal", kind: "CUSTOMER", customerId: "cus_a", role: "VIEWER", emailMasked: "p•••@a.example" },
];
const mount = () => render(
  <ShellContext.Provider value={{ user: { id: "usr_admin", name: "Ada", role: "ADMIN" }, toast: vi.fn(), clearToast: vi.fn() } as unknown as ShellApi}>
    <UsersScreen users={USERS} customers={[{ id: "cus_a", name: "Alpha Co", status: "ACTIVE" }]} staff={[]} holders={[]} meId="usr_admin" activeAdmins={1} fenceDomains={[]} filters={{ kind: "", customerId: "", status: "", role: "" }} />
  </ShellContext.Provider>,
);
const rowOf = (name: string) => screen.getAllByTestId("us-row").find((r) => within(r).getByTestId("us-name").textContent === name)!;

describe("Users › Scope column", () => {
  it("has a Scope header", () => {
    mount();
    expect(screen.getByRole("columnheader", { name: "Scope" })).toBeInTheDocument();
  });

  it("ADMIN and OPERATOR staff read All customers; a portal user reads 1 customer", () => {
    mount();
    expect(within(rowOf("Ada Admin")).getByTestId("us-scope")).toHaveTextContent("All customers");
    expect(within(rowOf("Olga Operator")).getByTestId("us-scope")).toHaveTextContent("All customers");
    expect(within(rowOf("Pia Portal")).getByTestId("us-scope")).toHaveTextContent("1 customer");
    expect(within(rowOf("Pia Portal")).getByTestId("us-scope")).not.toHaveTextContent("All customers");
  });

  it("the cell carries the card label for the phone layout", () => {
    mount();
    expect(within(rowOf("Ada Admin")).getByTestId("us-scope")).toHaveAttribute("data-label", "Scope");
  });
});
