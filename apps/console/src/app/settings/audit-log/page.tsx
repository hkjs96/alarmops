import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, EmptyState } from "@alarmops/design-system";
import { getApi } from "@/lib/api";
import { ApiError, isHidden } from "@/lib/api/client";
import type { ContactRevealEntry, ContactRevealQuery } from "@/lib/api/types";
import { WIDEN, parseAuditRange, parsePages, periodPhrase, rangePhrase } from "@/lib/audit-range";
import { NO_PEOPLE, chipName, idParam, loadPeople, withPicked, type People } from "@/lib/audit-people";
import { ReadPagesError, readPages } from "@/lib/api/read-pages";
import { FilterChips, type Chip } from "./FilterChips";
import { PeopleFilters } from "./PeopleFilters";
import { PAGE_SIZE, PagingFooter, countLine } from "./Paging";
import { PeriodFields } from "./PeriodFields";
import { RevealFilters } from "./RevealFilters";
import { AuditTabs } from "./AuditTabs";
import { LinksView } from "./LinksView";
import { SubNav } from "@/components/SubNav";
import { kstDateTime } from "@/lib/format";
import { isId, isSlug } from "@/lib/validate";
import type { SP } from "@/lib/query";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
const BASE = "/settings/audit-log";
const CHANNEL: Record<ContactRevealEntry["channel"], string> = { PHONE: "Phone", EMAIL: "Email", SLACK: "Slack" };

/**
 * Settings › Audit log, the review view of contact reveals (D-35): who opened whose contact, for which customer and
 * why, when, and who was told. Never a contact value. Emergency reveals first by default, because those are the ones
 * somebody has to look at. ADMIN sees every customer; other staff see the customers they are Responders of. A portal
 * user has no such list (404).
 */
/** a name that filters by that id (a plain name when the id is not an id); the hint is the link's description, not part of its name */
function nameLink(href: string | undefined, name: string, hint: string) {
  return href ? <Link className="rr-name" href={href} title={hint}>{name}</Link> : name;
}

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
  const actorUserId = idParam(sp.actorUserId);
  const contactId = idParam(sp.contactId);
  // an old `cursor` is not sent any more (the screen pages by `pages`); an old link shows the newest page, its `asof` is only read with pages 2 and up
  const period = parseAuditRange({ ...sp, cursor: undefined });
  const pages = parsePages(sp);
  const { range, fromDay, toDay, rangeError } = period;
  const filtered = mode !== "EMERGENCY" || Boolean(customer) || Boolean(actorUserId) || Boolean(contactId) || range !== "24h";
  const phrase = rangePhrase(range);
  const when = periodPhrase(range, fromDay, toDay);

  let items: ContactRevealEntry[] = [];
  let next: string | null = null;
  let customers: { slug: string; name: string }[] = [];
  let error: string | null = null;
  let later: { shown: number } | undefined;
  let people: People = NO_PEOPLE;
  if (me.role === "VIEWER") {
    error = "The reveal log needs the Operator role. You are signed in as Viewer.";
  } else {
    // the scope tree is read once; the log and the choices each handle its failure on their own
    const tree = api.scopeTree().then((t) => ({ t }), (e: unknown) => ({ e }));
    // the choices are read beside the log; each list that fails only leaves out its own box
    const peopleP = loadPeople(api, { admin: me.role === "ADMIN", users: true, staff: true, customerSlug: customer, tree: tree.then((r) => ("t" in r ? r.t : null)) });
    try {
      const tr = await tree;
      if ("e" in tr) throw tr.e;
      customers = tr.t.customers.map((c) => ({ slug: c.slug, name: c.name }));
      const base: ContactRevealQuery = {
        ...(mode !== "ALL" ? { mode } : {}), ...(customer ? { customer } : {}),
        ...(actorUserId ? { actorUserId } : {}), ...(contactId ? { contactId } : {}),
      };
      if (rangeError) {
        // a reversed From / To is not sent: the list is still asked for (without a period or page), so who may look is decided first (403 / 404 as for any period)
        await api.listContactReveals(base);
      } else {
        const win = { ...(period.apiFrom ? { from: period.apiFrom } : {}), ...(period.apiTo ? { to: period.apiTo } : {}) };
        try {
          const r = await readPages((cursor) => api.listContactReveals({ ...base, ...win, ...(cursor ? { cursor } : {}) }), pages);
          items = r.items; next = r.nextCursor;
        } catch (e) {
          if (!(e instanceof ReadPagesError)) throw e;
          items = (e.partial as { items: ContactRevealEntry[] }).items; later = { shown: items.length };
        }
      }
    } catch (e) {
      if (isHidden(e) && !(e instanceof ApiError && e.status === 403)) notFound();
      error = e instanceof ApiError && e.status === 403 ? "You do not have access to the reveal log."
        : e instanceof ApiError && e.status === 400 ? "Some filters were not valid. Clear the filters and try again."
        : "Could not load the reveal log. Try again.";
    }
    people = await peopleP;
  }
  const names = new Map<string, string>();
  for (const e of items) { names.set(e.actor.id, e.actor.name); names.set(e.contact.id, e.contact.name); }
  const qs = (extra: Record<string, string | undefined>, omit: string[] = []) => {
    const p = new URLSearchParams();
    if (modeParam) p.set("mode", mode);
    if (customer) p.set("customer", customer);
    if (actorUserId) p.set("actorUserId", actorUserId);
    if (contactId) p.set("contactId", contactId);
    p.set("range", range);
    if (range === "custom") {
      if (fromDay) p.set("from", fromDay);
      if (toDay) p.set("to", toDay);
    }
    for (const [k, v] of Object.entries(extra)) if (v !== undefined) p.set(k, v);
    for (const k of omit) p.delete(k);
    const s = p.toString();
    return `${BASE}${s ? `?${s}` : ""}`;
  };
  /** the same filters and Period with one more person picked: a new question, so it starts again at page 1 at a new "now" */
  const customerName = customer ? customers.find((c) => c.slug === customer)?.name : undefined;
  const contactHint = customerName ? `Staff and ${customerName} people.` : "Staff only. Pick a Customer to search its people.";
  const chips: Chip[] = [
    ...(actorUserId ? [{ label: "Who", name: chipName(actorUserId, names, people.users), removeHref: qs({}, ["actorUserId"]) }] : []),
    ...(contactId ? [{ label: "Contact", name: chipName(contactId, names, people.contacts), removeHref: qs({}, ["contactId"]) }] : []),
  ];
  const only = (key: "actorUserId" | "contactId", id: string) => (isId(id) ? qs({ [key]: id }) : undefined);
  const sameAsof = range !== "custom" && period.asof ? period.asof : undefined;
  const moreHref = qs({ pages: String(pages + 1), asof: sameAsof });
  const retryHref = qs({ pages: String(pages), asof: sameAsof });
  const firstNewRowId = pages > 1 ? items[(pages - 1) * PAGE_SIZE]?.id : undefined;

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
            <select className="inp" name="customer" defaultValue={customer ?? ""} data-testid="rr-customer" data-autosubmit="">
              <option value="">All customers</option>
              {customers.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
            </select>
          </label>
          <PeopleFilters partial={people.partial} boxes={[
            { label: "Who", name: "actorUserId", options: withPicked(people.users, actorUserId, names), picked: actorUserId },
            { label: "Contact", name: "contactId", options: withPicked(people.contacts, contactId, names), picked: contactId, hint: contactHint },
          ]} />
          <PeriodFields tab="rr" range={range} fromDay={fromDay} toDay={toDay} rangeError={rangeError} />
          <div className="rr-actions">
            <button type="submit" className="btn pri" data-testid="rr-apply">Apply filters</button>
            {filtered ? <Link className="btn" href="/settings/audit-log" data-testid="rr-clear">Clear filters</Link> : null}
          </div>
        </RevealFilters>
        <FilterChips chips={chips} />
        {range === "custom" ? <p className="sm mut">Dates are KST days.</p> : null}
        {error ? <div className="co-err" role="alert" data-testid="rr-error">{error}</div> : rangeError ? null : items.length === 0 ? (
          customer || actorUserId || contactId
            ? <EmptyState title={`No reveals match${when ? ` ${when}` : ""}`} detail={`${mode === "EMERGENCY" ? "Showing emergency reveals only. " : ""}${WIDEN}, or change or clear the filters, to see more.`} />
            : <EmptyState title={`No ${mode === "EMERGENCY" ? "emergency reveals" : mode === "NORMAL" ? "normal reveals" : "reveals"}${when ? ` ${when}` : ""}`} detail={`${WIDEN} to see older reveals.`} />
        ) : (
          <>
            <p className="sm mut" data-testid="rr-count" aria-live="polite">{countLine(items.length, { one: "reveal", many: "reveals" }, phrase, items[0]!.at, items[items.length - 1]!.at)} “Told” is who is recorded to be told, the primary Responder; nothing is sent yet. A dash means nobody (a normal reveal).</p>
            <table className="rr-table" data-testid="reveal-table">
              <thead><tr><th scope="col">When</th><th scope="col">Type</th><th scope="col">Who</th><th scope="col">Contact</th><th scope="col">Customer</th><th scope="col">Reason</th><th scope="col"><abbr title="Who is recorded to be told (nothing is sent yet). A dash means nobody (a normal reveal).">Told</abbr></th></tr></thead>
              <tbody>
                {items.map((e) => (
                  <tr key={e.id} data-testid="reveal-row" data-mode={e.mode} data-row-id={e.id} tabIndex={e.id === firstNewRowId ? -1 : undefined}>
                    <td data-label="When">{kstDateTime(e.at)}</td>
                    <td data-label="Type"><span className="rr-mode" data-testid="rr-row-mode"><span aria-hidden="true">{e.mode === "EMERGENCY" ? "▲" : "●"}</span>{e.mode === "EMERGENCY" ? "Emergency" : "Normal"}</span></td>
                    <td data-label="Who">{nameLink(only("actorUserId", e.actor.id), e.actor.name, "Show only reveals by this person")}</td>
                    <td data-label="Contact">{nameLink(only("contactId", e.contact.id), e.contact.name, "Show only reveals of this contact")} · {CHANNEL[e.channel]}</td>
                    <td data-label="Customer">{e.org.customer?.name ?? "—"}</td>
                    <td data-label="Reason">{e.reason ?? "—"}</td>
                    <td data-label="Told" title={e.notified.length ? undefined : "Nobody recorded (normal reveal)"}>{e.notified.length ? e.notified.map((n) => n.name).join(", ") : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <PagingFooter prefix="rr" plural="reveals" pages={pages} hasMore={next !== null} moreHref={moreHref} failed={later ? { shown: later.shown, retryHref } : undefined} firstNewRowId={firstNewRowId} />
          </>
        )}
      </Card>
    </div>
  );
}
