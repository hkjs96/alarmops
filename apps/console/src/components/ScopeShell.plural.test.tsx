/** The top scope line on Settings: "all 1 customer" (not "customers") when the user sees one customer (issue #241). */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/settings/users",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined, prefetch: () => undefined }),
}));

import { ScopeShell } from "./ScopeShell";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

const cust = (id: string) => ({ id, name: `Customer ${id}`, mine: false, projects: [] });
const mount = (n: number) =>
  render(
    <ScopeShell customers={Array.from({ length: n }, (_, i) => cust(`c${i}`)) as never} user={{ id: "u", name: "U", role: "ADMIN", kind: "INTERNAL" } as never} openCount={0} digest={null}>
      <p>page</p>
    </ScopeShell>,
  );

describe("ScopeShell, Settings scope line", () => {
  it("one customer reads 'all 1 customer'", () => {
    const { container } = mount(1);
    expect(container.textContent).toContain("MSP-wide settings · all 1 customer");
    expect(container.textContent).not.toContain("all 1 customers");
    expect(screen.getByText("page")).toBeTruthy();
  });
  it("many customers read 'all 14 customers'", () => {
    const { container } = mount(14);
    expect(container.textContent).toContain("all 14 customers");
  });
});
