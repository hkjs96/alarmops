import type { ConsoleApi } from "@/lib/api/client";
import { readAllStaffContacts } from "@/lib/api/read-all";
import { fromContact, fromStaff, type PersonRow } from "@/lib/people-view";

type Api = Pick<ConsoleApi, "listContacts" | "listStaff">;

/** People's rows: an ADMIN reads every page of /contacts (active only), others read /staff (no pages). A failed read throws. */
export async function loadPeople(api: Api, admin: boolean): Promise<{ rows: PersonRow[]; truncated: boolean }> {
  let rows: PersonRow[];
  let truncated = false;
  if (admin) {
    const r = await readAllStaffContacts(api);
    truncated = r.truncated;
    rows = r.items.filter((c) => c.active).map(fromContact);
  } else {
    rows = (await api.listStaff()).map(fromStaff);
  }
  return { rows: rows.sort((a, b) => a.name.localeCompare(b.name)), truncated };
}

export async function loadPeopleRows(api: Api, admin: boolean): Promise<PersonRow[]> {
  return (await loadPeople(api, admin)).rows;
}
