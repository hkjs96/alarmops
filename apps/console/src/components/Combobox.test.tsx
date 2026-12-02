/**
 * Combobox: a text box that narrows a list of people as you type (Settings › Audit log, Who / Contact / Login / Staff / By).
 * Rules from the screen and the ARIA combobox pattern: the box has a label; typing keeps the options whose name contains the text (any case);
 * ↓ / ↑ move the current option and Enter picks it; Esc closes the list and puts back the last pick; Tab leaves and picks nothing;
 * each option has aria-selected and the input's aria-activedescendant names the current one; more than 100 matches show 100 and "Keep typing to narrow".
 * The picked id travels in a hidden input of the given name (what the filter form sends).
 *
 * Assumed: components/Combobox.tsx exports
 *   Combobox({ label: string; name: string; options: { id: string; label: string; detail?: string }[]; defaultId?: string })
 * the input has role=combobox with aria-controls naming a role=listbox element; options are role=option.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Combobox, type ComboOption } from "./Combobox";

afterEach(cleanup);

const PEOPLE: ComboOption[] = [
  { id: "usr_haeun", label: "Haeun Kim" },
  { id: "usr_minjae", label: "Minjae Lee" },
  { id: "usr_sora", label: "Sora Yoon" },
  { id: "usr_junho", label: "Junho Park" },
  { id: "usr_hana", label: "Hana Choi" },
];
function mount(options = PEOPLE, defaultId?: string) {
  const out = render(<form><Combobox label="Who" name="actorUserId" options={options} defaultId={defaultId} /></form>);
  const input = screen.getByRole("combobox", { name: "Who" }) as HTMLInputElement;
  const hidden = () => out.container.querySelector<HTMLInputElement>('input[type="hidden"][name="actorUserId"]')!;
  const listbox = () => document.getElementById(input.getAttribute("aria-controls") ?? "") as HTMLElement | null;
  const opts = () => (listbox() ? within(listbox()!).queryAllByRole("option") : []);
  const type = (v: string) => { fireEvent.focus(input); fireEvent.change(input, { target: { value: v } }); };
  const key = (k: string) => fireEvent.keyDown(input, { key: k });
  return { input, hidden, listbox, opts, type, key, out };
}

describe("Combobox", () => {
  it("has a role=combobox with a connected label", () => {
    const { input } = mount();
    expect(input).toBeInTheDocument();
    expect(input).toHaveAccessibleName("Who");
  });

  it("typing narrows the options by part of the name, any case", () => {
    const { type, opts } = mount();
    type("HA");
    expect(opts().map((o) => o.textContent)).toEqual(["Haeun Kim", "Hana Choi"]);
    type("jae");
    expect(opts().map((o) => o.textContent)).toEqual(["Minjae Lee"]);
    type("zzz");
    expect(opts()).toHaveLength(0);
  });

  it("↓ then Enter picks the first match; the id is in the hidden input and the name in the box", () => {
    const { type, key, input, hidden, listbox } = mount();
    type("min");
    key("ArrowDown");
    key("Enter");
    expect(hidden().value).toBe("usr_minjae");
    expect(input.value).toBe("Minjae Lee");
    expect(listbox()?.querySelectorAll('[role="option"]').length ?? 0).toBe(0);
  });

  it("↓ twice and ↑ once moves the current option, and aria-activedescendant follows it", () => {
    const { type, key, input, opts } = mount();
    type("a");
    key("ArrowDown");
    const first = opts()[0]!;
    expect(input.getAttribute("aria-activedescendant")).toBe(first.id);
    expect(first).toHaveAttribute("aria-selected", "true");
    key("ArrowDown");
    const second = opts()[1]!;
    expect(input.getAttribute("aria-activedescendant")).toBe(second.id);
    expect(second).toHaveAttribute("aria-selected", "true");
    expect(opts()[0]).toHaveAttribute("aria-selected", "false");
    key("ArrowUp");
    expect(input.getAttribute("aria-activedescendant")).toBe(opts()[0]!.id);
    for (const o of opts()) expect(o.hasAttribute("aria-selected")).toBe(true);
  });

  it("Esc closes the list and puts back the last pick (nothing picked: empty)", () => {
    const { type, key, input, hidden, opts } = mount();
    type("sor");
    expect(opts()).toHaveLength(1);
    key("Escape");
    expect(opts()).toHaveLength(0);
    expect(input.value).toBe("");
    expect(hidden().value).toBe("");
    // pick one, type something else, Esc: the pick comes back
    type("jun"); key("ArrowDown"); key("Enter");
    expect(hidden().value).toBe("usr_junho");
    type("hae");
    key("Escape");
    expect(input.value).toBe("Junho Park");
    expect(hidden().value).toBe("usr_junho");
  });

  it("Tab does not change the pick", () => {
    const { type, key, input, hidden } = mount(PEOPLE, "usr_sora");
    expect(input.value).toBe("Sora Yoon");
    expect(hidden().value).toBe("usr_sora");
    type("hae");
    key("ArrowDown");
    key("Tab");
    expect(hidden().value).toBe("usr_sora");
  });

  it("the starting pick (defaultId) shows its name", () => {
    const { input, hidden } = mount(PEOPLE, "usr_junho");
    expect(input.value).toBe("Junho Park");
    expect(hidden().value).toBe("usr_junho");
  });

  it("clearing the text clears the pick", () => {
    const { type, hidden } = mount(PEOPLE, "usr_junho");
    type("");
    expect(hidden().value).toBe("");
  });

  it("an option shows the name and the detail only", () => {
    const { type, opts } = mount([{ id: "ct_a", label: "Eunbi Song", detail: "Hanbit" }]);
    type("eun");
    expect(opts()[0]!.textContent!.replace(/\s|·|-|–|\(|\)/g, "")).toBe("EunbiSongHanbit");
  });

  it("more than 100 matches: 100 options and 'Keep typing to narrow'; 100 or fewer: no such text", () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ id: `u${i}`, label: `Person ${String(i).padStart(3, "0")}` }));
    const a = mount(many);
    a.type("Person");
    expect(a.opts()).toHaveLength(100);
    expect(document.body.textContent).toContain("Keep typing to narrow");
    a.type("Person 14");
    expect(a.opts().length).toBeLessThanOrEqual(10);
    expect(document.body.textContent).not.toContain("Keep typing to narrow");
    cleanup();
    const b = mount(many.slice(0, 100));
    b.type("Person");
    expect(b.opts()).toHaveLength(100);
    expect(document.body.textContent).not.toContain("Keep typing to narrow");
  });
});
