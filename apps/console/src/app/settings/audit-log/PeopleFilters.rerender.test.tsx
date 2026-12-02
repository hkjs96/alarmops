/** A soft navigation changes only the address (a name link, Clear filters): the box must follow the address, not keep an old pick. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PeopleFilters } from "./PeopleFilters";

afterEach(cleanup);
const options = [{ id: "usr_a", label: "Haeun Kim" }, { id: "usr_b", label: "Minjae Lee" }];
const view = (picked?: string) => <PeopleFilters partial={false} boxes={[{ label: "Who", name: "actorUserId", options, picked }]} />;
const hidden = (c: HTMLElement) => (c.querySelector('input[type="hidden"][name="actorUserId"]') as HTMLInputElement).value;

describe("PeopleFilters follows the address", () => {
  it("a filter added by a name link shows in the box and the hidden id", () => {
    const { container, rerender } = render(view(undefined));
    expect(hidden(container)).toBe("");
    rerender(view("usr_b"));
    expect((screen.getByRole("combobox", { name: "Who" }) as HTMLInputElement).value).toBe("Minjae Lee");
    expect(hidden(container)).toBe("usr_b");
  });
  it("Clear filters empties the box and the hidden id", () => {
    const { container, rerender } = render(view("usr_a"));
    expect(hidden(container)).toBe("usr_a");
    rerender(view(undefined));
    expect((screen.getByRole("combobox", { name: "Who" }) as HTMLInputElement).value).toBe("");
    expect(hidden(container)).toBe("");
  });
});
