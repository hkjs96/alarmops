"use client";
import Link from "next/link";
import { TabStrip } from "@alarmops/design-system";
import { usePathname } from "next/navigation";
import { sectionFor } from "@/lib/nav";
import { useContext } from "react";
import { isPortal, ShellContext } from "./ShellContext";

export function SubNav() {
  const pathname = usePathname();
  // pages rendered outside the shell (tests) have no user: they are staff pages
  const user = useContext(ShellContext)?.user;
  const s = sectionFor(pathname);
  if (!s || s.sub.length === 0) return null;
  // a portal user has no Rotations and no Templates (404); with one tab left there is no tab line
  const tabs = user && isPortal(user) ? s.sub.filter((x) => !x.staffOnly) : s.sub;
  if (tabs.length <= 1) return null;
  // the tab with the longest matching address; a panel (/c/…) belongs to the section's first tab
  const on = tabs.filter((x) => pathname === x.href || pathname.startsWith(x.href + "/")).sort((a, b) => b.href.length - a.href.length)[0] ?? (pathname.startsWith("/c/") ? tabs[0] : undefined);
  return (
    <TabStrip className="subnav" wrapClassName="subnav-w" label={`${s.label} sections`}>
      {tabs.map((x) => (
        <Link key={x.href} href={x.href} aria-selected={x === on} aria-current={x === on ? "page" : undefined}>
          {x.label}
        </Link>
      ))}
    </TabStrip>
  );
}
