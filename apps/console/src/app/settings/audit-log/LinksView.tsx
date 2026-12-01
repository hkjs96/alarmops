import Link from "next/link";
import { Card, EmptyState } from "@alarmops/design-system";
import type { ConsoleApi } from "@/lib/api/client";
import type { UserContactLinkEntry } from "@/lib/api/types";
import { kstDateTime } from "@/lib/format";
import { WIDEN, periodPhrase, rangePhrase } from "@/lib/audit-range";
import { linkAccessDenied, linkErrorMessage, parseLinkQuery } from "@/lib/link-review";
import type { SP } from "@/lib/query";
import { SubNav } from "@/components/SubNav";
import { AuditTabs } from "./AuditTabs";
import { PeriodFields } from "./PeriodFields";
import { RevealFilters } from "./RevealFilters";

const BASE = "/settings/audit-log";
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
  const { api: query, ui, rangeError } = parseLinkQuery(sp);
  const filtered = Boolean(ui.action || ui.range !== "24h");
  const phrase = rangePhrase(ui.range);
  const when = periodPhrase(ui.range, ui.fromDay, ui.toDay);
  let items: UserContactLinkEntry[] = [];
  let next: string | null = null;
  let error: string | null = null;
  let denied = false;
  try {
    // a reversed From / To is not sent: ask for one row without a period, so who may look is decided first (403 / 404 as for any other period)
    const r = await api.listUserContactLinks(rangeError ? { limit: 1 } : query);
    if (!rangeError) { items = r.items; next = r.nextCursor; }
  } catch (e) {
    denied = linkAccessDenied(e);
    error = linkErrorMessage(e, denied ? (await api.me()).role : undefined);
  }
  const href = (cursor?: string) => {
    const p = new URLSearchParams({ view: "links" });
    if (ui.action) p.set("action", ui.action);
    p.set("range", ui.range);
    if (ui.range === "custom") {
      if (ui.fromDay) p.set("from", ui.fromDay);
      if (ui.toDay) p.set("to", ui.toDay);
    } else if (cursor && ui.asof) p.set("asof", ui.asof);
    if (cursor) p.set("cursor", cursor);
    return `${BASE}?${p.toString()}`;
  };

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
          <PeriodFields tab="ul" range={ui.range} fromDay={ui.fromDay} toDay={ui.toDay} rangeError={rangeError} />
          <button type="submit" className="btn pri" data-testid="ul-apply">Apply</button>
          {filtered ? <Link className="btn" href={`${BASE}?view=links`} data-testid="ul-clear">Clear filters</Link> : null}
        </RevealFilters>
        )}
        {denied ? null : <p className="sm mut">Dates are KST days.</p>}
        {error ? <div className="co-err" role="alert" data-testid="ul-error">{error}</div> : rangeError ? null : items.length === 0 ? (
          ui.action
            ? <EmptyState title={`No link changes match these filters${when ? ` ${when}` : ""}`} detail={`${WIDEN}, or change or clear the filters, to see more.`} />
            : <EmptyState title={`No link changes${when ? ` ${when}` : ""}`} detail={`${WIDEN} to see older changes.`} />
        ) : (
          <>
            <p className="sm mut" data-testid="ul-count">{items.length} {items.length === 1 ? "change" : "changes"}{next ? " on this page" : ""}{phrase ? ` ${phrase}` : ""}, newest first. Each change is recorded with who made it.</p>
            <table className="rr-table" data-testid="ul-table">
              <thead><tr><th scope="col">When</th><th scope="col">Change</th><th scope="col">By</th><th scope="col">Login</th><th scope="col">Staff before</th><th scope="col">Staff after</th></tr></thead>
              <tbody>
                {items.map((e) => (
                  <tr key={e.id} data-testid="ul-row" data-action={e.action}>
                    <td data-label="When" data-testid="ul-time">{kstDateTime(e.at)}</td>
                    <td data-label="Change"><span className="rr-mode" data-testid="ul-action"><span aria-hidden="true">{e.action === "LINK" ? "◆" : "◇"}</span>{e.action}</span></td>
                    <td data-label="By" data-testid="ul-actor">{actorText(e.actor)}</td>
                    <td data-label="Login">{person(e.user)}</td>
                    <td data-label="Staff before">{person(e.before)}</td>
                    <td data-label="Staff after">{person(e.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {!error && !rangeError && (query.cursor || next) ? (
          <p className="rr-pager">
            {query.cursor ? <Link className="btn" href={href()} data-testid="ul-newest">Newest</Link> : null}
            {next ? <Link className="btn" href={href(next)} data-testid="ul-older">Older links</Link> : null}
          </p>
        ) : null}
      </Card>
    </div>
  );
}
