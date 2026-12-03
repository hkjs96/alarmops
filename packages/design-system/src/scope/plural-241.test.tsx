// Issue #241: a count of 1 reads "1 customer", never "1 customers" (tooltip of the My customers row, the Outside-line explanation).
import { fireEvent, render, screen } from "@testing-library/react";
import { OutsideLine, ScopeTree, type ScopeCustomerNode } from "../index";

const one: ScopeCustomerNode = { id: "c_a", slug: "a", name: "Alpha", mine: true, callHealth: "OK", projects: [], openIncidents: 0 };
const two: ScopeCustomerNode = { ...one, id: "c_b", slug: "b", name: "Beta" };

describe("singular for a count of 1 (#241)", () => {
  beforeEach(() => sessionStorage.clear());

  it("tree: the My customers tooltip", () => {
    const tip = (cs: ScopeCustomerNode[]) => {
      const { container, unmount } = render(<ScopeTree customers={cs} value={{}} onChange={vi.fn()} rail={false} onRailChange={vi.fn()} width={272} onWidthChange={vi.fn()} storageKey="t-plural" me="Ana" />);
      const t = container.querySelector('[title^="Show only the"]')!.getAttribute("title");
      unmount();
      return t;
    };
    expect(tip([one])).toBe("Show only the 1 customer Ana covers");
    expect(tip([one, two])).toBe("Show only the 2 customers Ana covers");
  });

  it("outside line: the explanation names 1 customer", () => {
    const { rerender } = render(<OutsideLine href="/incidents" filterLabel="Alpha" totalCustomers={1} open={1} unmapped={0} acknowledged={0} />);
    fireEvent.click(screen.getByRole("button", { name: "What do these numbers mean?" }));
    expect(screen.getByRole("note").textContent).toMatch(/\b1 customer\b/);
    expect(screen.getByRole("note").textContent).not.toMatch(/1 customers/);
    rerender(<OutsideLine href="/incidents" filterLabel="Alpha" totalCustomers={14} open={1} unmapped={0} acknowledged={0} />);
    expect(screen.getByRole("note").textContent).toMatch(/all 14 customers/);
  });
});
