import Link from "next/link";
import { notFound } from "next/navigation";
import { Card } from "@alarmops/design-system";
import { getApi, isMock, nowMs } from "@/lib/api";
import { isHidden } from "@/lib/api/client";
import type { RotationShifts, RotationSummary, RotationUsage, StaffSummary } from "@/lib/api/types";
import type { SP } from "@/lib/query";
import { horizonOf } from "@/lib/override-horizon";
import { SubNav } from "@/components/SubNav";
import { RotationsScreen } from "./RotationsScreen";

/**
 * Call order › Rotations (API-CONTRACT §8.3 `/rotations`, D-26, D-41, docs/ui/screens/oncall-rotations.md). Everything is read here, on the
 * server; `?r=` chooses the shared rotation, so following a link reads again. Reading is for all MSP staff (a portal user gets "Not found");
 * the writes are admin actions (actions.ts) and the screen shows the reason to the others.
 */
export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const want = typeof sp.r === "string" ? sp.r : undefined;
  const api = await getApi();
  const me = await api.me();
  if (me.kind === "CUSTOMER") notFound();

  let rotations: RotationSummary[] = [];
  let staff: StaffSummary[] = [];
  let usage: RotationUsage | undefined;
  let shifts: RotationShifts | undefined;
  let customers: { id: string; slug: string; name: string }[] = [];
  let failed = false;
  // the server's "now" (frozen in mock mode; the real clock otherwise): the horizon is read from it. Only the frozen
  // mock clock is passed to the screen; a real server leaves the browser clock to the screen
  const now = nowMs();
  try {
    const [shared, own, people] = await Promise.all([api.listRotations({ scope: "MSP" }), api.listRotations({ scope: "CUSTOMER" }), api.listStaff()]);
    staff = people;
    // a link to a rotation that is gone (just deleted) shows the first one instead of an error
    const pick = shared.find((r) => r.id === want) ?? shared[0];
    // the customers' people are badges in Customer rotations: who is a customer's person and who is Notify only comes from Responders
    const customerIds = [...new Set(own.flatMap((r) => (r.customerId ? [r.customerId] : [])))];
    const [responders, tree, u, s] = await Promise.all([
      Promise.all(customerIds.map(async (id) => [id, await api.getResponders(id).catch(() => null)] as const)),
      api.scopeTree().catch(() => null),
      pick ? api.getRotationUsage(pick.id) : Promise.resolve(undefined),
      // 62 days ahead: a request can be made for that far, and the banners and the swap choices read every row of it
      pick ? api.getRotationShifts(pick.id, { to: horizonOf(now) }) : Promise.resolve(undefined),
    ]);
    usage = u;
    shifts = s;
    customers = (tree?.customers ?? []).map((c) => ({ id: c.id, slug: c.slug, name: c.name }));
    const roles = new Map(responders.flatMap(([cid, r]) => (r ? r.people.map((p) => [`${cid}/${p.contactId}`, p.role] as const) : [])));
    rotations = [
      ...shared,
      ...own.map((r) => ({
        ...r,
        members: r.members.map((m) => {
          const role = r.customerId ? roles.get(`${r.customerId}/${m.contactId}`) : undefined;
          return role ? { ...m, kind: "CUSTOMER" as const, role } : { ...m, kind: "STAFF" as const };
        }),
      })),
    ];
  } catch (e) {
    if (isHidden(e)) notFound();
    failed = true;
  }

  return (
    <div className="page">
      <div className="ph"><div><h1 tabIndex={-1}>Rotations</h1><div className="desc">Call order · shared rotations</div></div></div>
      <SubNav />
      {failed ? (
        <Card accent="red" title="Could not load the rotations">
          <p className="sm" style={{ marginTop: 0 }}>Nothing was changed. Try again.</p>
          <div className="row"><Link className="btn" href={want ? `/call-order/rotations?r=${encodeURIComponent(want)}` : "/call-order/rotations"}>Retry</Link></div>
        </Card>
      ) : (
        <RotationsScreen serverNow={isMock() ? now : undefined} rotations={rotations} staff={staff} usage={usage} shifts={shifts} customers={customers} />
      )}
    </div>
  );
}
