import type { ConsoleApi } from "@/lib/api/client";
import { readAllStaffContacts } from "@/lib/api/read-all";

/** The staff a login can be linked to: every page of /contacts?kind=INTERNAL. A failed read throws (no partial list). */
export async function loadLinkStaff(api: Pick<ConsoleApi, "listContacts">) {
  const r = await readAllStaffContacts(api);
  return { staff: r.items.map((c) => ({ id: c.id, name: c.name, kind: c.kind, active: c.active, emailUnverified: Boolean(c.emailMasked) && c.channels?.EMAIL?.status !== undefined && c.channels.EMAIL.status !== "VERIFIED" && c.channels.EMAIL.status !== "NOT_SET" })), truncated: r.truncated };
}
