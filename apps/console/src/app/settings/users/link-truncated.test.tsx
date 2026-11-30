/**
 * Settings › Users › Link: when the staff list was cut (staffTruncated), the dialog says so in the render it first appears in.
 * Assumed: UsersScreen takes `staffTruncated?: boolean`; the notice has data-testid "us-link-truncated".
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { UserItem } from "@/lib/api/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }), usePathname: () => "/settings/users" }));
vi.mock("./actions", () => ({ addUserAccount: vi.fn(), changeUserAccount: vi.fn(), linkUserContact: vi.fn() }));

import { ShellContext, type ShellApi } from "@/components/ShellContext";
import { UsersScreen } from "./UsersScreen";

const USER: UserItem = { id: "usr_robin", name: "Robin Operator", kind: "INTERNAL", customerId: null, role: "OPERATOR", status: "ACTIVE", emailMasked: "r•••@msp.example", googleBound: false, lastLoginAt: null, createdAt: "2026-10-01T00:00:00Z", contactId: null, contactName: null };
// staffTruncated is a new prop: the component is typed loosely here so the test compiles before the prop exists
const Screen = UsersScreen as unknown as (p: Record<string, unknown>) => React.JSX.Element;
const props = (staffTruncated: boolean) => ({
  users: [USER], customers: [], staff: [{ id: "ct_a", name: "Ann Staff", kind: "INTERNAL", active: true }], holders: [], meId: "usr_me", activeAdmins: 2, fenceDomains: [],
  filters: { kind: "", customerId: "", status: "", role: "" }, staffTruncated,
});
const mount = (staffTruncated: boolean) => render(
  <ShellContext.Provider value={{ user: { id: "usr_me", name: "Me", role: "ADMIN" }, toast: vi.fn(), clearToast: vi.fn() } as unknown as ShellApi}>
    <Screen {...props(staffTruncated)} />
  </ShellContext.Provider>,
);

describe("Link dialog and a cut staff list", () => {
  it("staffTruncated=true: the notice is there in the first render of the dialog (no waiting)", () => {
    mount(true);
    fireEvent.click(screen.getByTestId("us-act-link"));
    expect(screen.queryByTestId("us-link-truncated")).not.toBeNull();
  });
  it("staffTruncated=false: no notice", () => {
    mount(false);
    fireEvent.click(screen.getByTestId("us-act-link"));
    expect(screen.queryByTestId("us-link-select")).not.toBeNull();
    expect(screen.queryByTestId("us-link-truncated")).toBeNull();
  });
});
