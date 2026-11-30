import Link from "next/link";

/** The two views of Settings › Audit log. Plain links; a tab change starts the other view with its own default filters. */
export function AuditTabs({ current }: { current: "reveals" | "links" }) {
  const tabs = [
    { id: "reveals", label: "Contact reveals", href: "/settings/audit-log" },
    { id: "links", label: "Login ↔ staff links", href: "/settings/audit-log?view=links" },
  ] as const;
  return (
    <nav className="tabs al-tabs" aria-label="Audit log views" data-testid="audit-tabs">
      {tabs.map((t) => (
        <Link key={t.id} href={t.href} aria-selected={t.id === current} aria-current={t.id === current ? "page" : undefined}>{t.label}</Link>
      ))}
    </nav>
  );
}
