import Link from "next/link";
import type { AuditRange } from "@/lib/audit-range";

/**
 * The two views of Settings › Audit log. Plain links. The Period (range, and from / to for Custom) stays when you change view: it is one
 * record seen two ways. Everything else (mode, customer, action, page) belongs to one view and is dropped.
 */
export function AuditTabs({ current, range, fromDay, toDay }: { current: "reveals" | "links"; range?: AuditRange; fromDay?: string; toDay?: string }) {
  const keep = new URLSearchParams();
  if (range && range !== "24h") keep.set("range", range);
  if (range === "custom") {
    if (fromDay) keep.set("from", fromDay);
    if (toDay) keep.set("to", toDay);
  }
  const href = (view?: "links") => {
    const p = new URLSearchParams(view ? { view } : {});
    for (const [k, v] of keep) p.set(k, v);
    const s = p.toString();
    return `/settings/audit-log${s ? `?${s}` : ""}`;
  };
  const tabs = [
    { id: "reveals", label: "Contact reveals", href: href() },
    { id: "links", label: "Login ↔ staff links", href: href("links") },
  ] as const;
  return (
    <nav className="tabs al-tabs" aria-label="Audit log views" data-testid="audit-tabs">
      {tabs.map((t) => (
        <Link key={t.id} href={t.href} aria-selected={t.id === current} aria-current={t.id === current ? "page" : undefined}>{t.label}</Link>
      ))}
    </nav>
  );
}
