/**
 * People › Staff "Customers" column (API-CONTRACT §8.4 GET /contacts?kind=INTERNAL, #209): ADMIN with all customers reads, per MSP staff
 * member, customerCount = how many customers they are a Responder of (direct staff or a template member, D-64). The values are the
 * fixtures' own (paging-fixtures SETUP, 14-customer store) fixed by name, and checked once more against store.paging.byCustomer counted
 * here, not against what the mock answers. A constant (e.g. customerCount: 1 for everyone) must fail this file.
 */
import { describe, expect, it } from "vitest";
import { MOCK_USERS, createMockApi, createStore } from "./mock-api";

type Store = ReturnType<typeof createStore>;
const listInternal = async (store: Store) =>
  ((await (createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!) as unknown as {
    listContacts(q: unknown): Promise<{ items: { id: string; name: string; customerCount?: number }[] }>;
  }).listContacts({ kind: "INTERNAL" })).items);

/** the fixture's Responder counts, by name (14-customer store) */
const EXPECTED: Record<string, number> = {
  "Haeun Kim": 7,
  "Junho Park": 12,
  "Minjae Lee": 9,
  "Jiwoo Han": 2,
  "Dohyun Kang": 1,
  "Sora Yoon": 1,
  "Taemin Jung": 1,
  "Eunji Kwon": 0,
};

/** counted from the store's paging data: a customer counts once when the person is in its direct staff or its template's active members */
const countFromStore = (store: Store, contactId: string) =>
  store.customers.filter((c) => {
    const cp = store.paging.byCustomer[c.id]!;
    const tpl = cp.templateId ? store.paging.templates[cp.templateId] : undefined;
    const viaTemplate = (tpl?.members ?? []).includes(contactId) && store.paging.contacts[contactId]?.active !== false;
    return cp.staff.includes(contactId) || viaTemplate;
  }).length;

describe("GET /contacts?kind=INTERNAL as ADMIN: customerCount per staff member", () => {
  it("the list holds exactly the fixture's staff", async () => {
    const items = await listInternal(createStore());
    expect(items.map((i) => i.name).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.entries(EXPECTED))("%s: customerCount is %i", async (name, count) => {
    const items = await listInternal(createStore());
    const row = items.find((i) => i.name === name);
    expect(row, name).toBeDefined();
    expect(row!.customerCount).toBe(count);
  });

  it("the fixed values are the store's own (direct staff ∪ template members per customer)", async () => {
    const store = createStore();
    const items = await listInternal(store);
    for (const i of items) expect(countFromStore(store, i.id), i.name).toBe(EXPECTED[i.name]);
  });

  it("the counts differ between people (not one value for everyone)", async () => {
    const items = await listInternal(createStore());
    expect(new Set(items.map((i) => i.customerCount)).size).toBeGreaterThan(2);
  });
});
