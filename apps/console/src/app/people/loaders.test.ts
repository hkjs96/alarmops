/**
 * The server-side readers of People and Settings › Users, tested as pure functions on a mock store with 60+ active staff
 * (the mock mode has no /api/v1 and making dozens of people through the UI is heavy, so no e2e for this).
 *
 * Assumed names (the pages call these instead of reading inline):
 *   loadPeopleRows(api, admin: boolean): Promise<PersonRow[]>            in app/people/load-people.ts   (an ADMIN reads every page of /contacts?kind=INTERNAL, active only)
 *   loadLinkStaff(api): Promise<{ staff: LinkContact[]; truncated: boolean }>   in app/settings/users/load-staff.ts
 * Expected counts are the store's own number of active staff, not what the readers return. In the store a missing `active` means active (only `active === false` is not).
 * The mock must page for real (limit 50, opaque cursor): the tests spy on listContacts and require every page to be read.
 */
import { describe, expect, it, vi } from "vitest";
import { MOCK_USERS, createMockApi, createStore } from "@/lib/api/mock/mock-api";
import { buildLinkOptions } from "@/app/settings/users/link-options";
import { loadPeopleRows } from "./load-people";
import { loadLinkStaff } from "../settings/users/load-staff";

vi.mock("server-only", () => ({}));

const EXTRA = 62;
type Api = ReturnType<typeof createMockApi>;
type Q = { kind?: string; limit?: number; cursor?: string };

async function bigStore() {
  const store = createStore();
  const api = createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!) as unknown as { createContact(b: unknown): Promise<{ id: string; name: string }> };
  let last = { id: "", name: "" };
  for (let i = 0; i < EXTRA; i++) last = await api.createContact({ kind: "INTERNAL", name: `Bulk Person ${String(i).padStart(3, "0")}`, email: `bulk${i}@msp.example` });
  // a missing `active` means active (paging-fixtures.ts), only `active === false` is a deactivated person
  const activeCount = Object.values(store.paging.contacts).filter((c) => c.kind === "STAFF" && c.active !== false).length;
  return { store, last, activeCount };
}
const as = (store: ReturnType<typeof createStore>, who: string) => createMockApi(store, undefined, MOCK_USERS[who]!);

/** records the reader's listContacts calls and each answer's nextCursor, so that the cursor chain can be checked */
function spyContacts(api: Api) {
  const calls: Q[] = [];
  const nexts: (string | null)[] = [];
  const orig = api.listContacts.bind(api);
  (api as unknown as { listContacts: unknown }).listContacts = async (q: Q) => {
    calls.push({ ...q });
    const r = await orig(q as Parameters<typeof orig>[0]);
    nexts.push((r as { nextCursor: string | null }).nextCursor);
    return r;
  };
  return { calls, nexts };
}
function expectAllPagesRead(s: ReturnType<typeof spyContacts>, activeCount: number) {
  expect(activeCount).toBeGreaterThan(60);
  // more than 50 people cannot come in one page of 50: a reader that stops after the first page fails here
  expect(s.calls.length).toBeGreaterThanOrEqual(Math.ceil(activeCount / 50));
  expect(s.calls[0]!.cursor).toBeUndefined();
  for (let i = 1; i < s.calls.length; i++) expect(s.calls[i]!.cursor).toBe(s.nexts[i - 1]);
  expect(s.nexts[s.nexts.length - 1]).toBeNull();
}

describe("People loader", () => {
  it("an ADMIN gets one row per active staff member, reading every page, including the last one added", async () => {
    const { store, last, activeCount } = await bigStore();
    const api = as(store, "usr-haeun");
    const spy = spyContacts(api);
    const rows = await loadPeopleRows(api, true);
    expectAllPagesRead(spy, activeCount);
    expect(rows).toHaveLength(activeCount);
    expect(rows.map((r) => r.id)).toContain(last.id);
  });

  it("an OPERATOR or VIEWER reads /staff only: no listContacts call, one row per active staff member", async () => {
    const { store, last, activeCount } = await bigStore();
    for (const who of ["usr-minjae", "usr-sora"]) {
      const api = as(store, who);
      const spy = spyContacts(api);
      const rows = await loadPeopleRows(api, false);
      expect(spy.calls).toHaveLength(0);
      expect(rows).toHaveLength(activeCount);
      expect(rows.map((r) => r.id)).toContain(last.id);
    }
  });
});

describe("Users › Link loader", () => {
  it("the Link choices are as many as the active staff, reading every page, including the last one added", async () => {
    const { store, last, activeCount } = await bigStore();
    const api = as(store, "usr-haeun");
    const spy = spyContacts(api);
    const r = await loadLinkStaff(api);
    expectAllPagesRead(spy, activeCount);
    expect(r.truncated).toBe(false);
    const options = buildLinkOptions({ contacts: r.staff, users: [] });
    expect(options).toHaveLength(activeCount);
    expect(options.map((o) => o.id)).toContain(last.id);
  });

  it("more than 1000 staff: stops after 20 pages with 1000 people and truncated=true", async () => {
    const person = (i: number) => ({ id: `ct_${i}`, name: `P ${String(i).padStart(4, "0")}`, kind: "INTERNAL", active: true });
    const listContacts = vi.fn(async (q: { cursor?: string }) => {
      const from = q.cursor === undefined ? 0 : Number(q.cursor.slice(1));
      return { items: Array.from({ length: Math.min(50, 1001 - from) }, (_, k) => person(from + k)), nextCursor: from + 50 < 1001 ? `c${from + 50}` : null };
    });
    const r = await loadLinkStaff({ listContacts } as unknown as Parameters<typeof loadLinkStaff>[0]);
    expect(listContacts).toHaveBeenCalledTimes(20);
    expect(r.staff).toHaveLength(1000);
    expect(r.truncated).toBe(true);
  });
});
