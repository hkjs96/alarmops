import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, EmptyState } from "@alarmops/design-system";
import { getApi } from "@/lib/api";
import { ApiError, isHidden } from "@/lib/api/client";
import type { ContactRevealEntry, ContactRevealQuery } from "@/lib/api/types";
import { CURSOR, WIDEN, parseAuditRange, periodPhrase, rangePhrase } from "@/lib/audit-range";
import { PeriodFields } from "./PeriodFields";
import { RevealFilters } from "./RevealFilters";
import { AuditTabs } from "./AuditTabs";
import { LinksView } from "./LinksView";
import { SubNav } from "@/components/SubNav";
import { kstDateTime } from "@/lib/format";
import { isSlug } from "@/lib/validate";
import type { SP } from "@/lib/query";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
const CHANNEL: Record<ContactRevealEntry["channel"], string> = { PHONE: "Phone", EMAIL: "Email", SLACK: "Slack" };

/**
 * Settings › Audit log, the review view of contact reveals (D-35): who opened whose contact, for which customer and
 * why, when, and who was told. Never a contact value. Emergency reveals first by default, because those are the ones
 * somebody has to look at. ADMIN sees every customer; other staff see the customers they are Responders of. A portal
 * user has no such list (404).
 */
export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const api = await getApi();
  const me = await api.me();
  if (me.kind === "CUSTOMER") notFound();
  // the second view of this screen: who linked or unlinked a login and a staff member (?view=links). Any other value is the reveal log.
  if (one(sp.view) === "links") return <LinksView sp={sp} api={api} />;

  const modeParam = one(sp.mode);
  const mode: ContactRevealQuery["mode"] | "ALL" = modeParam === "ALL" ? "ALL" : modeParam === "NORMAL" ? "NORMAL" : "EMERGENCY";
  const customer = isSlug(one(sp.customer)) ? one(sp.customer) : undefined;
  const period = parseAuditRange(sp);
  const { range, fromDay, toDay, rangeError } = period;
  const c = one(sp.cursor);
  const cursor = c && CURSOR.test(c) ? c : undefined;
  const filtered = mode !== "EMERGENCY" || Boolean(customer) || range !== "24h";
  const phrase = rangePhrase(range);
  const when = periodPhrase(range, fromDay, toDay);

  let items: ContactRevealEntry[] = [];
  let next: string | null = null;
  let customers: { slug: string; name: string }[] = [];
  let error: string | null = null;
  if (me.role === "VIEWER") {
    error = "The reveal log needs the Operator role. You are signed in as Viewer.";
  } else {
    try {
      customers = (await api.scopeTree()).customers.map((c) => ({ slug: c.slug, name: c.name }));
      // a reversed From / To is not sent: the list is still asked for (without a period or page), so who may look is decided first (403 / 404 as for any period)
      const r = await api.listContactReveals({
        ...(mode !== "ALL" ? { mode } : {}), ...(customer ? { customer } : {}),
        ...(rangeError ? {} : { ...(period.apiFrom ? { from: period.apiFrom } : {}), ...(period.apiTo ? { to: period.apiTo } : {}), ...(cursor ? { cursor } : {}) }),
      });
      if (!rangeError) { items = r.items; next = r.nextCursor; }
    } catch (e) {
      if (isHidden(e) && !(e instanceof ApiError && e.status === 403)) notFound();
      error = e instanceof ApiError && e.status === 403 ? "You do not have access to the reveal log." : "Could not load the reveal log. Try again.";
    }
  }
  const qs = (extra: Record<string, string>) => {
    const p = new URLSearchParams();
    if (modeParam) p.set("mode", mode);
    if (customer) p.set("customer", customer);
    p.set("range", range);
    if (range === "custom") {
      if (fromDay) p.set("from", fromDay);
      if (toDay) p.set("to", toDay);
    }
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    const s = p.toString();
    return s ? `?${s}` : "";
  };

  return (
    <div className="page">
      <div className="ph"><div><h1 tabIndex={-1}>Audit log</h1><div className="desc">Who opened whose contact details, and why. The values themselves are never kept.</div></div></div>
      <SubNav />
      <AuditTabs current="reveals" range={range} fromDay={fromDay} toDay={toDay} />
      <Card title={mode === "EMERGENCY" ? "Emergency reveals" : mode === "NORMAL" ? "Normal reveals" : "All reveals"}>
        <RevealFilters>
          <label><span>Show</span>
            <select className="inp" name="mode" defaultValue={mode} data-testid="rr-mode">
              <option value="EMERGENCY">Emergency reveals only</option>
              <option value="NORMAL">Normal reveals only</option>
              <option value="ALL">All reveals</option>
            </select>
          </label>
          <label><span>Customer</span>
            <select className="inp" name="customer" defaultValue={customer ?? ""} data-testid="rr-customer">
              <option value="">All customers</option>
              {customers.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
            </select>
          </label>
          <PeriodFields tab="rr" range={range} fromDay={fromDay} toDay={toDay} rangeError={rangeError} />
          <button type="submit" className="btn pri" data-testid="rr-apply">Apply filters</button>
          {filtered ? <Link className="btn" href="/settings/audit-log" data-testid="rr-clear">Clear filters</Link> : null}
        </RevealFilters>
        {range === "custom" ? <p className="sm mut">Dates are KST days.</p> : null}
        {error ? <div className="co-err" role="alert" data-testid="rr-error">{error}</div> : rangeError ? null : items.length === 0 ? (
          customer
            ? <EmptyState title={`No reveals match${when ? ` ${when}` : ""}`} detail={`${mode === "EMERGENCY" ? "Showing emergency reveals only. " : ""}${WIDEN}, or change or clear the filters, to see more.`} />
            : <EmptyState title={`No ${mode === "EMERGENCY" ? "emergency reveals" : mode === "NORMAL" ? "normal reveals" : "reveals"}${when ? ` ${when}` : ""}`} detail={`${WIDEN} to see older reveals.`} />
        ) : (
          <>
            <p className="sm mut" data-testid="rr-count">{items.length} {items.length === 1 ? "reveal" : "reveals"}{next ? " on this page" : ""}{phrase ? ` ${phrase}` : ""}, newest first. “Told” is who is recorded to be told, the primary Responder; nothing is sent yet. A dash means nobody (a normal reveal).</p>
            <table className="rr-table" data-testid="reveal-table">
              <thead><tr><th scope="col">When</th><th scope="col">Type</th><th scope="col">Who</th><th scope="col">Contact</th><th scope="col">Customer</th><th scope="col">Reason</th><th scope="col"><abbr title="Who is recorded to be told (nothing is sent yet). A dash means nobody (a normal reveal).">Told</abbr></th></tr></thead>
              <tbody>
                {items.map((e) => (
                  <tr key={e.id} data-testid="reveal-row" data-mode={e.mode}>
                    <td data-label="When">{kstDateTime(e.at)}</td>
                    <td data-label="Type"><span className="rr-mode" data-testid="rr-row-mode"><span aria-hidden="true">{e.mode === "EMERGENCY" ? "▲" : "●"}</span>{e.mode === "EMERGENCY" ? "Emergency" : "Normal"}</span></td>
                    <td data-label="Who">{e.actor.name}</td>
                    <td data-label="Contact">{e.contact.name} · {CHANNEL[e.channel]}</td>
                    <td data-label="Customer">{e.org.customer?.name ?? "—"}</td>
                    <td data-label="Reason">{e.reason ?? "—"}</td>
                    <td data-label="Told" title={e.notified.length ? undefined : "Nobody recorded (normal reveal)"}>{e.notified.length ? e.notified.map((n) => n.name).join(", ") : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {next ? <p><Link className="btn" href={qs({ ...(range !== "custom" && period.asof ? { asof: period.asof } : {}), cursor: next })} data-testid="rr-older">Older reveals</Link></p> : null}
          </>
        )}
      </Card>
    </div>
  );
}
