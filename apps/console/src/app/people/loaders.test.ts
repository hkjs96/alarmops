/**
 * The server-side readers of People and Settings › Users, tested as pure functions on a mock store with 60+ active staff
 * (the mock mode has no /api/v1 and making dozens of people through the UI is heavy, so no e2e for this).
 *
 * Assumed names (the pages call these instead of reading inline):
 *   loadPeopleRows(api, admin: boolean): Promise<PersonRow[]>            in app/people/load-people.ts   (an ADMIN reads every page of /contacts?kind=INTERNAL, active only)
 *   loadLinkStaff(api): Promise<{ staff: LinkContact[]; truncated: boolean }>   in app/settings/users/load-staff.ts
 * Expected counts are the store's own number of active staff, not what the readers return.
 */
import { describe, expect, it, vi } from "vitest";
import { MOCK_USERS, createMockApi, createStore } from "@/lib/api/mock/mock-api";
import { buildLinkOptions } from "@/app/settings/users/link-options";
import { loadPeopleRows } from "./load-people";
import { loadLinkStaff } from "../settings/users/load-staff";

vi.mock("server-only", () => ({}));

const EXTRA = 62;
async function bigStore() {
  const store = createStore();
  const api = createMockApi(store, undefined, MOCK_USERS["usr-haeun"]!) as unknown as { createContact(b: unknown): Promise<{ id: string; name: string }> };
  let last = { id: "", name: "" };
  for (let i = 0; i < EXTRA; i++) last = await api.createContact({ kind: "INTERNAL", name: `Bulk Person ${String(i).padStart(3, "0")}`, email: `bulk${i}@msp.example` });
  const active = Object.values(store.paging.contacts).filter((c) => c.kind === "STAFF" && c.active);
  return { store, last, activeCount: active.length };
}
const as = (store: ReturnType<typeof createStore>, who: string) => createMockApi(store, undefined, MOCK_USERS[who]!);

describe("People loader", () => {
  it("an ADMIN gets one row per active staff member, including the last one added", async () => {
    const { store, last, activeCount } = await bigStore();
    expect(activeCount).toBeGreaterThan(60);
    const rows = await loadPeopleRows(as(store, "usr-haeun"), true);
    expect(rows).toHaveLength(activeCount);
    expect(rows.map((r) => r.id)).toContain(last.id);
  });
});

describe("Users › Link loader", () => {
  it("the Link choices are as many as the active staff, including the last one added", async () => {
    const { store, last, activeCount } = await bigStore();
    const r = await loadLinkStaff(as(store, "usr-haeun"));
    expect(r.truncated).toBe(false);
    const options = buildLinkOptions({ contacts: r.staff, users: [] });
    expect(options).toHaveLength(activeCount);
    expect(options.map((o) => o.id)).toContain(last.id);
  });
});
