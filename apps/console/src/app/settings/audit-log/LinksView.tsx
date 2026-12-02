import Link from "next/link";
import { Card, EmptyState } from "@alarmops/design-system";
import type { ConsoleApi } from "@/lib/api/client";
import type { UserContactLinkEntry } from "@/lib/api/types";
import { kstDateTime } from "@/lib/format";
import { WIDEN, parsePages, periodPhrase, rangePhrase } from "@/lib/audit-range";
import { NO_PEOPLE, chipName, loadPeople, withPicked, type People } from "@/lib/audit-people";
import { ReadPagesError, readPages } from "@/lib/api/read-pages";
import { isId } from "@/lib/validate";
import { FilterChips, type Chip } from "./FilterChips";
import { PeopleFilters } from "./PeopleFilters";
import { PAGE_SIZE, PagingFooter, countLine } from "./Paging";
import { linkAccessDenied, linkErrorMessage, parseLinkQuery } from "@/lib/link-review";
import type { SP } from "@/lib/query";
import { SubNav } from "@/components/SubNav";
import { AuditTabs } from "./AuditTabs";
import { PeriodFields } from "./PeriodFields";
import { RevealFilters } from "./RevealFilters";

const BASE = "/settings/audit-log";
/** a name that filters by that id (a plain name when there is no usable id); the hint is the link's description, not part of its name */
function nameLink(href: string | undefined, name: string, hint: string) {
  return href ? <Link className="rr-name" href={href} title={hint}>{name}</Link> : name;
}
const person = (p: { id: string; name: string | null } | null) => (p ? p.name ?? p.id : "—");
function actorText(a: UserContactLinkEntry["actor"]): string {
  if (a.kind === "SYSTEM") return "System";
  if (a.kind === "USER") return a.name ?? a.id ?? "Unknown";
  return a.kind;
}

/**
 * Settings › Audit log › Login ↔ staff links (D-35 ⑤, #221): who linked or unlinked a login and a staff member, and when.
 * ADMIN of all customers only; the API answers everyone else with 403/404 and the words come from linkErrorMessage.
 * Only names and ids are drawn, never a contact value. The page says "recorded": nothing is sent from this record.
 */
export async function LinksView({ sp, api }: { sp: SP; api: ConsoleApi }) {
  // an old `cursor` is not sent any more (the screen pages by `pages`); an old link shows the newest page
  const { api: query, ui, rangeError } = parseLinkQuery({ ...sp, cursor: undefined });
  const pages = parsePages(sp);
  const people_filtered = Boolean(ui.userId || ui.contactId || ui.actorUserId);
  const filtered = Boolean(ui.action || people_filtered || ui.range !== "24h");
  const phrase = rangePhrase(ui.range);
  const when = periodPhrase(ui.range, ui.fromDay, ui.toDay);
  let items: UserContactLinkEntry[] = [];
  let next: string | null = null;
  let error: string | null = null;
  let denied = false;
  let later: { shown: number } | undefined;
  // the choices are read beside the log, for an ADMIN only (this view is for ADMIN of all customers; the API decides); each list that fails only leaves out its own box
  let admin = false;
  try { admin = (await api.me()).role === "ADMIN"; } catch { /* the log read below says what is wrong */ }
  const peopleP = loadPeople(api, { admin, users: true, staff: true });
  try {
    if (rangeError) {
      // a reversed From / To is not sent: ask for one row without a period, so who may look is decided first (403 / 404 as for any other period)
      await api.listUserContactLinks({ limit: 1 });
    } else {
      try {
        const r = await readPages((cursor) => api.listUserContactLinks({ ...query, ...(cursor ? { cursor } : {}) }), pages);
        items = r.items; next = r.nextCursor;
      } catch (e) {
        if (!(e instanceof ReadPagesError)) throw e;
        items = (e.partial as { items: UserContactLinkEntry[] }).items; later = { shown: items.length };
      }
    }
  } catch (e) {
    denied = linkAccessDenied(e);
    error = linkErrorMessage(e, denied ? (await api.me()).role : undefined);
  }
  const people: People = denied ? NO_PEOPLE : await peopleP;
  const names = new Map<string, string>();
  for (const e of items) {
    if (e.user.name) names.set(e.user.id, e.user.name);
    for (const x of [e.before, e.after]) if (x?.name) names.set(x.id, x.name);
    if (e.actor.id && e.actor.name) names.set(e.actor.id, e.actor.name);
  }
  const href = (extra: Record<string, string | undefined>, omit: string[] = []) => {
    const p = new URLSearchParams({ view: "links" });
    if (ui.action) p.set("action", ui.action);
    if (ui.userId) p.set("userId", ui.userId);
    if (ui.contactId) p.set("contactId", ui.contactId);
    if (ui.actorUserId) p.set("actorUserId", ui.actorUserId);
    p.set("range", ui.range);
    if (ui.range === "custom") {
      if (ui.fromDay) p.set("from", ui.fromDay);
      if (ui.toDay) p.set("to", ui.toDay);
    }
    for (const [k, v] of Object.entries(extra)) if (v !== undefined) p.set(k, v);
    for (const k of omit) p.delete(k);
    return `${BASE}?${p.toString()}`;
  };
  const chips: Chip[] = [
    ...(ui.userId ? [{ label: "Login", name: chipName(ui.userId, names, people.users), removeHref: href({}, ["userId"]) }] : []),
    ...(ui.contactId ? [{ label: "Staff", name: chipName(ui.contactId, names, people.contacts), removeHref: href({}, ["contactId"]) }] : []),
    ...(ui.actorUserId ? [{ label: "By", name: chipName(ui.actorUserId, names, people.users), removeHref: href({}, ["actorUserId"]) }] : []),
  ];
  /** the same filters and Period with one more key picked: a new question, so it starts again at page 1 at a new "now" */
  const only = (key: "userId" | "contactId" | "actorUserId", id: string | null | undefined) => (id && isId(id) ? href({ [key]: id }) : undefined);
  const sameAsof = ui.range !== "custom" && ui.asof ? ui.asof : undefined;
  const moreHref = href({ pages: String(pages + 1), asof: sameAsof });
  const retryHref = href({ pages: String(pages), asof: sameAsof });
  const firstNewRowId = pages > 1 ? items[(pages - 1) * PAGE_SIZE]?.id : undefined;

  return (
    <div className="page">
      <div className="ph"><div><h1 tabIndex={-1}>Audit log</h1><div className="desc">Who linked or unlinked a login and a staff member. Recorded for review.</div></div></div>
      <SubNav />
      <AuditTabs current="links" range={ui.range} fromDay={ui.fromDay} toDay={ui.toDay} />
      <Card title="Login ↔ staff links">
        {denied ? null : (
        <RevealFilters label="Filter link changes" testId="ul-filters">
          <input type="hidden" name="view" value="links" />
          <label><span>Action</span>
            <select className="inp" name="action" defaultValue={ui.action ?? ""} data-testid="ul-filter-action">
              <option value="">All</option>
              <option value="LINK">Link</option>
              <option value="UNLINK">Unlink</option>
            </select>
          </label>
          <PeopleFilters partial={people.partial} boxes={[
            { label: "Login", name: "userId", options: withPicked(people.users, ui.userId, names), picked: ui.userId },
            { label: "Staff", name: "contactId", options: withPicked(people.contacts, ui.contactId, names), picked: ui.contactId },
            { label: "By", name: "actorUserId", options: withPicked(people.users, ui.actorUserId, names), picked: ui.actorUserId },
          ]} />
          <PeriodFields tab="ul" range={ui.range} fromDay={ui.fromDay} toDay={ui.toDay} rangeError={rangeError} />
          <div className="rr-actions">
            <button type="submit" className="btn pri" data-testid="ul-apply">Apply</button>
            {filtered ? <Link className="btn" href={`${BASE}?view=links`} data-testid="ul-clear">Clear filters</Link> : null}
          </div>
        </RevealFilters>
        )}
        {denied ? null : <FilterChips chips={chips} />}
        {denied ? null : <p className="sm mut">Dates are KST days.</p>}
        {error ? <div className="co-err" role="alert" data-testid="ul-error">{error}</div> : rangeError ? null : items.length === 0 ? (
          ui.action || people_filtered
            ? <EmptyState title={`No link changes match these filters${when ? ` ${when}` : ""}`} detail={`${WIDEN}, or change or clear the filters, to see more.`} />
            : <EmptyState title={`No link changes${when ? ` ${when}` : ""}`} detail={`${WIDEN} to see older changes.`} />
        ) : (
          <>
            <p className="sm mut" data-testid="ul-count" aria-live="polite">{countLine(items.length, { one: "change", many: "changes" }, phrase, items[0]!.at, items[items.length - 1]!.at)} Each change is recorded with who made it.</p>
            <table className="rr-table" data-testid="ul-table">
              <thead><tr><th scope="col">When</th><th scope="col">Change</th><th scope="col">By</th><th scope="col">Login</th><th scope="col">Staff before</th><th scope="col">Staff after</th></tr></thead>
              <tbody>
                {items.map((e) => (
                  <tr key={e.id} data-testid="ul-row" data-action={e.action} data-row-id={e.id} tabIndex={e.id === firstNewRowId ? -1 : undefined}>
                    <td data-label="When" data-testid="ul-time">{kstDateTime(e.at)}</td>
                    <td data-label="Change"><span className="rr-mode" data-testid="ul-action"><span aria-hidden="true">{e.action === "LINK" ? "◆" : "◇"}</span>{e.action}</span></td>
                    <td data-label="By" data-testid="ul-actor">{e.actor.kind === "USER" ? nameLink(only("actorUserId", e.actor.id), actorText(e.actor), "Show only changes made by this person") : actorText(e.actor)}</td>
                    <td data-label="Login">{nameLink(only("userId", e.user.id), person(e.user), "Show only changes for this login")}</td>
                    <td data-label="Staff before">{nameLink(only("contactId", e.before?.id), person(e.before), "Show only changes for this staff member")}</td>
                    <td data-label="Staff after">{nameLink(only("contactId", e.after?.id), person(e.after), "Show only changes for this staff member")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {!error && !rangeError && items.length > 0 ? (
          <PagingFooter prefix="ul" plural="changes" pages={pages} hasMore={next !== null} moreHref={moreHref} failed={later ? { shown: later.shown, retryHref } : undefined} firstNewRowId={firstNewRowId} />
        ) : null}
      </Card>
    </div>
  );
}
