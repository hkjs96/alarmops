import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, EmptyState } from "@alarmops/design-system";
import { getApi, nowMs } from "@/lib/api";
import { plural } from "@/lib/plural";
import { isHidden } from "@/lib/api/client";
import type { RotationSummary } from "@/lib/api/types";
import { SubNav } from "@/components/SubNav";
import { ScopeEcho } from "@/components/ShellContext";
import type { SP } from "@/lib/query";
import { VerifyStaffEmail } from "./VerifyEmail";
import { canFindInSlack, slackFoundByEmail, canVerifyEmail, canVerifySlack, noSignInLinked, chipsOf, hasUnappliedFilter, onShiftNow, type PersonRow } from "@/lib/people-view";
import { roleAtLeast } from "@/lib/roles";
import { loadPeople } from "./load-people";
import { MSP_WIDE_NARROWED, canManageMspWide, narrowedAdmin } from "@/lib/msp-wide";
import { AddStaff } from "./AddStaff";
import { EditStaff } from "./EditStaff";
import { VerifyStaffSlack } from "./VerifySlack";
import { FindStaffInSlack } from "./FindInSlack";
import "./people.css";

/**
 * People › MSP staff (docs/ui/screens/oncall-people.md; API-CONTRACT §8.3 GET /staff, §8.4 GET /contacts?kind=INTERNAL, D-35, D-41).
 * Every MSP staff member reads the list: an ADMIN from /contacts (masked values, how many customers each person is a Responder of), an
 * OPERATOR or VIEWER from /staff (names and channel states only, so no Contact or Customers column). A portal user gets "Not found".
 * Customers' own people, a person panel, search and the filter by customer are later changes: the page says when the address has a filter.
 */
export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const api = await getApi();
  const me = await api.me();
  if (me.kind === "CUSTOMER") notFound();
  const admin = roleAtLeast(me.role, "ADMIN");
  const mspWide = canManageMspWide(me);

  let rows: PersonRow[] = [];
  let rotations: RotationSummary[] = [];
  let failed = false;
  let truncated = false;
  try {
    const [people, rot] = await Promise.all([
      loadPeople(api, admin),
      api.listRotations().catch(() => [] as RotationSummary[]),
    ]);
    rows = people.rows;
    truncated = people.truncated;
    rotations = rot;
  } catch (e) {
    if (isHidden(e)) notFound();
    failed = true;
  }
  // which staff people have a sign-in linked (GET /users: an admin with all customers); a failed or refused read means no statement is made
  let linkedIds: Set<string> | undefined;
  if (admin && !failed) {
    try {
      linkedIds = new Set((await api.listUsers({ kind: "INTERNAL" })).items.filter((u) => u.status !== "DISABLED" && u.contactId).map((u) => u.contactId!));
    } catch { linkedIds = undefined; }
  }
  // Edit… and Mark Slack verified… need an admin with access to all customers: GET /users answering is the proof, so a refused read hides them (fail-closed)
  const canManageStaff = admin && linkedIds !== undefined;
  const unfiltered = !hasUnappliedFilter(sp);
  const shifts = onShiftNow(rotations, nowMs());

  return (
    <div className="page">
      <div className="ph"><div><h1 tabIndex={-1}>People</h1><div className="desc">Everyone who is paged or notified</div></div></div>
      <SubNav />
      <p className="sm mut">Showing <ScopeEcho />.</p>
      <Card title="MSP staff">
        <div className="pp-bar">
          <p data-testid="pp-count">{failed ? "The list could not be loaded." : `${truncated ? `Showing ${rows.length} people (list cut at 1000 records)` : `${rows.length} ${rows.length === 1 ? "person" : "people"}`}. ${admin ? "E-mail addresses and numbers are shown masked." : "Contact details are not shown to your role."}`}</p>
          <AddStaff canAdd={mspWide} reason={narrowedAdmin(me) ? MSP_WIDE_NARROWED : "Adding staff needs the Admin role."} />
        </div>
        {truncated && !failed ? (
          <p className="pp-note" role="status" data-testid="pp-truncated">This list shows the first 1000 staff records only; more exist. Search and filters come in a later change.</p>
        ) : null}
        {unfiltered ? null : (
          <p className="pp-note" role="status" data-testid="pp-unfiltered">This list is not filtered yet: it shows all MSP staff. Filtering People by customer comes in a later change.</p>
        )}
        {failed ? (
          <div className="co-err" role="alert"><span>The people could not be loaded. Reload the page to try again.</span></div>
        ) : rows.length === 0 ? (
          <EmptyState title="No staff yet" detail={admin ? "Add the first staff member above." : "An admin adds MSP staff here."} />
        ) : (
          <table className="pp-table" data-testid="pp-table">
            <thead><tr>
              <th scope="col">Person</th><th scope="col">Kind</th>
              {admin ? <th scope="col">Customers</th> : null}
              {admin ? <th scope="col">Contact</th> : null}
              <th scope="col">Channels needing action</th>
              <th scope="col">On shift now</th>
            </tr></thead>
            <tbody>
              {rows.map((p) => {
                const chips = chipsOf(p);
                const on = shifts.get(p.id) ?? [];
                return (
                  <tr key={p.id} tabIndex={-1} data-testid="people-row" data-person={p.id}>
                    <td className="pp-c-name"><span className="pp-name">{p.name}</span></td>
                    <td data-label="Kind">Staff</td>
                    {admin ? <td data-label="Customers" data-testid="people-customers" title={`Responder for ${plural(p.customerCount ?? 0, "customer")}`}>{p.customerCount ?? 0}</td> : null}
                    {admin ? (
                      <td data-label="Contact">
                        <span className="pp-mono">{[p.emailMasked, p.phoneMasked].filter(Boolean).join(" · ") || "—"}</span>
                        {p.emailMasked && p.channels.EMAIL === "VERIFIED" ? <span className="pp-ok" data-testid="pp-email-verified"><span aria-hidden="true">✓</span> E-mail verified</span> : null}
                        {noSignInLinked(p, linkedIds) ? <span className="pp-nolink" data-testid="pp-no-login"><span aria-hidden="true">▲</span> No sign-in linked, so no summary e-mail copies. <Link href="/settings/users">Settings › Users</Link></span> : null}
                        {canVerifyEmail(p, mspWide) ? <VerifyStaffEmail id={p.id} name={p.name} emailMasked={p.emailMasked!} signInLinked={linkedIds === undefined ? undefined : linkedIds.has(p.id)} /> : null}
                        {canManageStaff ? <EditStaff person={p} /> : null}
                        {slackFoundByEmail(p) ? <span className="pp-ok" data-testid="pp-slack-verified-lookup"><span aria-hidden="true">✓</span> Slack found by e-mail</span> : null}
                        {canFindInSlack(p, mspWide && canManageStaff) ? <FindStaffInSlack id={p.id} name={p.name} /> : null}
                        {canVerifySlack(p, canManageStaff) ? <VerifyStaffSlack id={p.id} name={p.name} /> : null}
                      </td>
                    ) : null}
                    <td data-label="Channels needing action">
                      {chips.length === 0 ? <span>None</span> : (
                        <ul className="pp-chips">
                          {chips.map((c) => <li key={c.key} className={`pp-chip${c.state === "LINK_SENT" ? " sent" : ""}`}><span aria-hidden="true">{c.state === "LINK_SENT" ? "◔" : "▲"}</span><span>{c.text}</span></li>)}
                        </ul>
                      )}
                    </td>
                    <td data-label="On shift now">
                      {on.length === 0 ? "—" : <ul className="pp-shift">{on.map((t) => <li key={t}>{t}</li>)}</ul>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
