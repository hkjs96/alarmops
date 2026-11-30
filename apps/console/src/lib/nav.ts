/** Top menu of the scope shell (docs/ui/scope-variants.md §7, variant E). Settings sub-routes keep their tabs. */
export interface NavSection {
  key: string;
  label: string;
  /** short label for the phone bottom bar */
  short?: string;
  href: string;
  /** a portal user has no such page (404): the menu entry is not drawn for them */
  staffOnly?: boolean;
  /** first path segments that belong to this section */
  match: string[];
  sub: { label: string; href: string; /** a portal user has no such page (404): the tab is not drawn for them */ staffOnly?: boolean }[];
}

export const NAV: NavSection[] = [
  { key: "incidents", label: "Incidents", href: "/incidents", match: ["incidents", "c"], sub: [] },
  {
    key: "monitoring", label: "Monitoring", short: "Monitor", href: "/monitoring/alarms", match: ["monitoring"],
    sub: [
      { label: "Alarms", href: "/monitoring/alarms" },
      { label: "Resources", href: "/monitoring/resources" },
      { label: "Coverage gaps", href: "/monitoring/coverage-gaps" },
      { label: "Needs review", href: "/monitoring/needs-review" },
      { label: "Sync runs", href: "/monitoring/sync-runs" },
    ],
  },
  {
    // D-26: Rotations and Templates are tabs of Call order
    key: "call-order", label: "Call order", href: "/call-order", match: ["call-order"],
    sub: [
      { label: "Call order", href: "/call-order" },
      { label: "Rotations", href: "/call-order/rotations", staffOnly: true },
      { label: "Templates", href: "/call-order/templates", staffOnly: true },
    ],
  },
  { key: "people", label: "People", href: "/people", match: ["people"], sub: [], staffOnly: true },
  { key: "maintenance", label: "Maintenance", short: "Maint.", href: "/maintenance", match: ["maintenance"], sub: [] },
  // D-26: Customers is a top-level menu. The list is a stub for now; it lives in the shell like the others.
  { key: "customers", label: "Customers", href: "/customers", match: ["customers"], sub: [] },
  {
    key: "settings", label: "Settings", href: "/settings/msp-defaults", match: ["settings"],
    sub: [
      { label: "MSP defaults", href: "/settings/msp-defaults" },
      { label: "Severity mapping", href: "/settings/severity-mapping" },
      { label: "Suppression", href: "/settings/suppression" },
      { label: "Integrations", href: "/settings/integrations" },
      { label: "Users", href: "/settings/users" },
      { label: "Audit log", href: "/settings/audit-log" },
    ],
  },
];

/** Panel addresses are /c/<scope>/<screen>[/<id>]: the screen segment says which list the panel belongs to. */
export function panelListPath(pathname: string): string {
  return /^\/c\/.+\/call-order$/.test(pathname) ? "/call-order" : "/incidents";
}

export function sectionFor(pathname: string): NavSection | undefined {
  const seg = pathname.split("/")[1] ?? "";
  if (seg === "c") return NAV.find((s) => s.href === panelListPath(pathname)) ?? NAV[0];
  return NAV.find((s) => s.match.includes(seg));
}
