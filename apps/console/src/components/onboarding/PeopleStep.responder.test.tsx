import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MOCK_USERS, createMockApi, createStore } from "@/lib/api/mock/mock-api";
import type { ContactRecord } from "@/lib/api/types";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, refresh() {} }), usePathname: () => "/customers/x/onboarding" }));
vi.mock("@/lib/auth", () => ({ requireSession: async () => ({ sub: "usr-haeun" }) }));
let store = createStore();
vi.mock("@/lib/api", () => ({ isMock: () => true, getApi: async () => createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!) }));

import { PeopleStep } from "./PeopleStep";

const api = () => createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!);
let customerId = "";
beforeEach(async () => {
  store = createStore();
  customerId = (await api().createCustomer({ name: "Oak Labs" })).id;
});

function mount() {
  let contacts: ContactRecord[] = [];
  const onContacts = vi.fn((c: ContactRecord[]) => { contacts = c; });
  const ui = render(<PeopleStep customerId={customerId} customerName="Oak Labs" contacts={[]} onContacts={onContacts} canWrite />);
  return { ui, onContacts, get contacts() { return contacts; } };
}
const fill = (name: string, email: string) => {
  fireEvent.change(screen.getByTestId("ct-name"), { target: { value: name } });
  fireEvent.change(screen.getByTestId("ct-email"), { target: { value: email } });
};
const save = async () => { await act(async () => { fireEvent.click(screen.getByTestId("ct-save")); }); };

describe("wizard People step puts the person into Responders with a role (#388)", () => {
  it("the role is a labelled radio group (keyboard and screen reader), English labels, Notify only is the default", () => {
    mount();
    const group = screen.getByRole("radiogroup", { name: /role/i });
    const radios = within(group).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.labels?.[0]?.textContent)).toEqual([expect.stringMatching(/^Pageable/), expect.stringMatching(/^Notify only/)]);
    expect(new Set(radios.map((r) => r.name)).size).toBe(1); // one group: arrow keys move inside it
    expect(radios.map((r) => r.checked)).toEqual([false, true]);
  });

  it("a person added as Pageable is in Responders with that role, so Call order lists it under '<customer> people (n)'", async () => {
    mount();
    fill("Yuna Seo", "yuna.seo@oak.example");
    fireEvent.click(screen.getByRole("radio", { name: /^Pageable/ }));
    await save();
    await waitFor(() => expect(screen.getByTestId("ct-added").textContent).toContain("Yuna Seo"));
    const r = await api().getResponders(customerId);
    expect(r.people).toHaveLength(1);
    expect(r.people[0]).toMatchObject({ name: "Yuna Seo", role: "PAGEABLE" });
    expect(r.people[0]!.emailMasked).toBe("y•••@oak.example"); // masked, never the address
  });

  it("the default role is Notify only, and the person still shows in the wizard list with a verification state", async () => {
    const m = mount();
    fill("Joon Han", "joon.han@oak.example");
    await save();
    await waitFor(() => expect(m.onContacts).toHaveBeenCalled());
    const r = await api().getResponders(customerId);
    expect(r.people.map((p) => [p.name, p.role])).toEqual([["Joon Han", "NOTIFY_ONLY"]]);
    expect(m.contacts.map((c) => c.name)).toEqual(["Joon Han"]);
    // the verification buttons of the wizard still work on a person created this way
    const v = await api().verifyContact(m.contacts[0]!.id, { channel: "EMAIL", method: "link" });
    expect(v.status).toBe("LINK_SENT");
  });

  it("a second person is a second row in Responders (version moves on)", async () => {
    mount();
    fill("Yuna Seo", "yuna.seo@oak.example"); await save();
    await waitFor(() => expect(screen.getByTestId("ct-name")).toHaveProperty("value", ""));
    fill("Joon Han", "joon.han@oak.example"); await save();
    await waitFor(() => expect(screen.getByTestId("ct-added").textContent).toContain("Joon Han"));
    expect((await api().getResponders(customerId)).people).toHaveLength(2);
  });

  it("P1 sticky role: after a Pageable add, the role goes back to Notify only for the next person", async () => {
    mount();
    fill("Yuna Seo", "yuna.seo@oak.example");
    fireEvent.click(screen.getByRole("radio", { name: /^Pageable/ }));
    await save();
    await waitFor(() => expect(screen.getByTestId("ct-name")).toHaveProperty("value", ""));
    expect((screen.getByRole("radio", { name: /^Notify only/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("radio", { name: /^Pageable/ }) as HTMLInputElement).checked).toBe(false);
  });

  it("P1 focus: after a successful add, focus returns to the Name field", async () => {
    mount();
    fill("Yuna Seo", "yuna.seo@oak.example");
    screen.getByTestId("ct-save").focus();
    await save();
    await waitFor(() => expect(screen.getByTestId("ct-name")).toHaveProperty("value", ""));
    expect(document.activeElement).toBe(screen.getByTestId("ct-name"));
  });
});
