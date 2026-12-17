import Link from "next/link";
import { Card, CustomerStatusBadge, EmptyState } from "@alarmops/design-system";
import { getApi } from "@/lib/api";
import { SubNav } from "@/components/SubNav";
import { ScopeEcho } from "@/components/ShellContext";
import type { SP } from "@/lib/query";
import { parseScopeParams } from "@/lib/scope";
import { canManageMspWide, mspWideReason } from "@/lib/msp-wide";

/**
 * Customers: one card per customer with its status (never assumed ACTIVE: missing = unknown). The fuller list (sources,
 * coverage, setup) is in docs/ui/screens/customers.md; this carries what D-43 needs.
 * Cards rather than a table, so the same markup holds at 390 px.
 */
export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const scope = parseScopeParams(await searchParams);
  const api = await getApi();
  const [{ customers: all }, me] = await Promise.all([api.scopeTree(), api.me()]);
  // adding a customer is an Admin action (POST /customers); a portal user never sees this list's button
  const canAdd = canManageMspWide(me);
  // an admin whose range is narrowed gets the reason in words; a portal user and the other roles see no button and no note (as before)
  const addWhy = !canAdd && me.kind !== "CUSTOMER" && me.role === "ADMIN" ? mspWideReason(me, "Adding a customer") : null;
  const addBtn = canAdd ? <Link className="btn pri" href="/customers/new" data-testid="new-customer">New customer</Link> : null;
  // the filter of the address (the tree) narrows the list, like on the other screens
  const customers = scope.sel.customer ? all.filter((c) => c.slug === scope.sel.customer) : scope.sel.mine ? all.filter((c) => c.mine) : all;
  return (
    <div className="page">
      <div className="ph"><div><h1 tabIndex={-1}>Customers</h1><div className="desc">Each customer, its status and open incidents.</div></div><span className="sp" />{addBtn}</div>
      <SubNav />
      {addWhy ? <p className="sm mut" data-testid="new-customer-why" role="note">{addWhy}</p> : null}
      <p className="sm mut">Showing <ScopeEcho />.</p>
      {customers.length === 0 ? <Card><EmptyState title="No customers yet" detail="Customers appear here once they are connected." action={addBtn} /></Card> : (
        <ul className="cust-list" data-testid="customer-list">
          {customers.map((c) => (
            <li key={c.id} className="cust-item" data-testid="customer-item" data-slug={c.slug} data-row-key={c.id}>
              <Link className="cust-name" href={`/customers/${c.slug}`}>{c.name}</Link>
              {c.status ? <CustomerStatusBadge status={c.status} /> : <span className="sm mut">Status unknown</span>}
              <span className="sm mut">Open incidents <b className="mono">{c.openIncidents}</b></span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
