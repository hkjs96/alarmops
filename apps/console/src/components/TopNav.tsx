"use client";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "@alarmops/design-system";
import type { Digest, Role } from "@/lib/api/types";
import { NAV, sectionFor } from "@/lib/nav";
import { ThemeToggle } from "./ThemeToggle";
import { AccountMenu } from "./AccountMenu";
import { DigestBadge } from "./DigestBadge";

/**
 * Top menu. The Incidents badge is one number: open incidents in all customers (triggered or escalated, nobody
 * acknowledged). It does not change with the filter. Links carry the list filter so it follows the user across screens.
 */
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Menu items that do not fit move, from the end, into a "More" menu (priority+). The widths come from a hidden copy of every
 * item (aria-hidden, not focusable), so what is measured never depends on what is drawn: no loop. The server draws all items.
 */
function useFit(count: number) {
  const nav = useRef<HTMLElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(count);
  const measure = useCallback(() => {
    const n = nav.current, p = probe.current;
    if (!n || !p) return;
    const avail = n.clientWidth;
    if (avail <= 0) return; // the phone layout hides this menu
    const w = [...p.querySelectorAll<HTMLElement>("[data-i]")].map((e) => e.getBoundingClientRect().width);
    const more = p.querySelector<HTMLElement>("[data-more]")?.getBoundingClientRect().width ?? 0;
    const gap = parseFloat(getComputedStyle(p).columnGap) || 0;
    const all = w.reduce((a, b) => a + b, 0) + gap * Math.max(0, w.length - 1);
    let k = w.length;
    if (all > avail + 0.01) {
      k = 0;
      let used = more;
      for (const x of w) { if (used + gap + x > avail + 0.01) break; used += gap + x; k++; }
    }
    setFit((prev) => (prev === k ? prev : k));
  }, []);
  useIsoLayoutEffect(() => {
    measure();
    const ro = new ResizeObserver(() => measure());
    if (nav.current) ro.observe(nav.current);
    probe.current?.querySelectorAll("[data-i],[data-more]").forEach((e) => ro.observe(e));
    return () => ro.disconnect();
  }, [measure, count]);
  return { nav, probe, fit: Math.min(fit, count) };
}

export function TopNav({ openCount, userName, role, readOnly = false, scopeQuery, onOpenFinder, digest }: { openCount: number; userName: string; role: Role; readOnly?: boolean; scopeQuery: string; onOpenFinder?: () => void; digest?: Digest | null }) {
  const pathname = usePathname();
  const active = sectionFor(pathname)?.key;
  const item = (s: (typeof NAV)[number], short = false, extra: { hidden?: boolean; plain?: boolean } = {}) => (
    <Link key={s.key} href={s.href + scopeQuery} className={cx(active === s.key && "on")} aria-current={active === s.key ? "page" : undefined} hidden={extra.hidden}>
      {short ? s.short ?? s.label : s.label}
      {s.key === "incidents" && openCount > 0 ? (
        <span className="cnt" data-testid={short || extra.plain ? undefined : "nav-badge"} title={`${openCount} open incident${openCount === 1 ? "" : "s"} in all customers. Open = triggered or escalated, nobody has acknowledged it. This number does not change with the filter.`}>
          <span className="sr-only">open in all customers: </span>{openCount}
        </span>
      ) : null}
    </Link>
  );
  // a portal user has no People page (404): the entry is not drawn
  const menu = readOnly ? NAV.filter((s) => !s.staffOnly) : NAV;
  const settings = NAV.find((s) => s.key === "settings")!;
  const { nav, probe, fit } = useFit(menu.length);
  const moved = menu.slice(fit);
  const movedActive = moved.find((s) => s.key === active);
  const [more, setMore] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const listId = useId();
  useEffect(() => { setMore(false); }, [pathname, fit]);
  useEffect(() => {
    if (!more) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setMore(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setMore(false); box.current?.querySelector<HTMLElement>("button")?.focus(); } };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("focusin", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away, true); document.removeEventListener("focusin", away); document.removeEventListener("keydown", esc); };
  }, [more]);
  return (
    <>
      <header className="top">
        <Link href={"/incidents" + scopeQuery} className="logo" aria-label="AlarmOps home"><i />AlarmOps</Link>
        <nav className="nav hide-m" aria-label="Main" ref={nav}>
          {menu.map((s, i) => item(s, false, { hidden: i >= fit }))}
          <div className="nav-more" ref={box} hidden={moved.length === 0}>
            <button type="button" className={cx("nav-more-b", movedActive && "on")} aria-expanded={more} aria-controls={listId}
              aria-label={movedActive ? `More, current: ${movedActive.label}` : undefined} onClick={() => setMore((v) => !v)}>
              More<span aria-hidden="true" className="nav-more-c">▾</span>
            </button>
            <ul className="nav-more-m" id={listId} hidden={!more}>
              {moved.map((s) => <li key={s.key}>{item(s, false, { plain: true })}</li>)}
            </ul>
          </div>
          <div className="nav-probe" ref={probe} aria-hidden="true" inert>
            {menu.map((s) => (
              <span key={s.key} className="mi" data-i>{s.label}{s.key === "incidents" && openCount > 0 ? <span className="cnt">{openCount}</span> : null}</span>
            ))}
            <span className="mi" data-more>More<span className="nav-more-c">▾</span></span>
          </div>
        </nav>
        <div className="top-r">
          {readOnly ? <span className="ro-badge" data-testid="read-only-badge" title="You are signed in as a customer user. You can look at everything for your customer, but nothing can be changed here."><span aria-hidden="true" className="ro-ic">◇</span><span className="hide-m">Read-only view</span><span className="show-m-inline">Read-only</span></span> : null}
          <span className="health">PIPELINE OK · TICK 12s</span>
          {digest ? <DigestBadge digest={digest} /> : null}
          {onOpenFinder ? (
            <button type="button" className="btn hide-m finder-btn" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K"
              title="Filter this screen to a customer, project or service. You stay on this screen." onClick={onOpenFinder}>
              Filter to…<span className="kbd" aria-hidden="true">Ctrl K</span>
            </button>
          ) : null}
          <Link href={settings.href + scopeQuery} className={cx("btn ghost show-m-flex", active === "settings" && "on")}>Settings</Link>
          <ThemeToggle />
          <AccountMenu name={userName} role={role} />
        </div>
      </header>
      <nav className="bnav" aria-label="Main (mobile)">{menu.filter((s) => s.key !== "settings").map((s) => item(s, true))}</nav>
    </>
  );
}
