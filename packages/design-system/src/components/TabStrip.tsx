"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";

/** keep in step with .tabs scroll-padding-inline (styles.css): the current tab is left this far from an edge that has a fade */
const FADE_CLEAR = 28;

/**
 * The tab line of a screen (a <nav class="tabs"> of links). It scrolls sideways when the tabs do not fit (phones), and says so:
 * - the current tab (aria-current / aria-selected) is scrolled fully into view when the strip appears or the current tab changes;
 * - an edge fade shows on the side that has hidden tabs (only while the strip overflows; follows scroll and resize);
 * - a tab that gets focus is scrolled fully into view (inline: nearest).
 * The fades are drawn over the strip with pointer-events: none (they never take a click) and keep clear of the focus ring: the
 * strip's scroll-padding is wider than the fade, so a tab is never left under it.
 */
export function TabStrip({ label, className, wrapClassName, testId, children }: { label: string; className?: string; wrapClassName?: string; testId?: string; children: ReactNode }) {
  const nav = useRef<HTMLElement>(null);
  const lastCurrent = useRef<Element | null>(null);
  const [fade, setFade] = useState({ start: false, end: false });

  const measure = () => {
    const n = nav.current;
    if (!n) return;
    const max = n.scrollWidth - n.clientWidth;
    // 1px of slack: fractional widths must not leave a fade on a strip that fits
    const start = max > 1 && Math.abs(n.scrollLeft) > 1;
    const end = max > 1 && Math.abs(n.scrollLeft) < max - 1;
    setFade((f) => (f.start === start && f.end === end ? f : { start, end }));
  };

  // after every render: a new current tab is brought into view (once per tab), then the fades are measured
  useEffect(() => {
    const n = nav.current;
    if (!n) return;
    const cur = n.querySelector('[aria-current="page"], [aria-selected="true"]');
    // sideways only: scrollIntoView would also move the page up to the strip, and a screen that re-mounts the strip (a panel
    // opening or closing) must leave the page where it is
    if (cur && cur !== lastCurrent.current) {
      const r = cur.getBoundingClientRect(), b = n.getBoundingClientRect();
      const pad = Math.min(FADE_CLEAR, b.width / 4);
      if (r.left < b.left + pad) n.scrollLeft -= b.left + pad - r.left;
      else if (r.right > b.right - pad) n.scrollLeft += r.right - (b.right - pad);
    }
    lastCurrent.current = cur;
    measure();
  });

  useEffect(() => {
    const n = nav.current;
    if (!n) return;
    const onFocus = (e: FocusEvent) => {
      const t = e.target;
      if (t instanceof Element && typeof t.scrollIntoView === "function") t.scrollIntoView({ inline: "nearest", block: "nearest" });
    };
    n.addEventListener("scroll", measure, { passive: true });
    n.addEventListener("focusin", onFocus);
    window.addEventListener("resize", measure);
    // the tabs change width when fonts load or a count appears
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (ro) { ro.observe(n); for (const c of Array.from(n.children)) ro.observe(c); }
    return () => {
      n.removeEventListener("scroll", measure);
      n.removeEventListener("focusin", onFocus);
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, []);

  return (
    <div className={["tabs-wrap", wrapClassName].filter(Boolean).join(" ")}>
      <nav ref={nav} className={["tabs", className].filter(Boolean).join(" ")} aria-label={label} data-testid={testId}>{children}</nav>
      <span className="tabs-fade tabs-fade-start" data-testid="tabs-fade-start" data-on={fade.start ? "1" : "0"} aria-hidden="true" />
      <span className="tabs-fade tabs-fade-end" data-testid="tabs-fade-end" data-on={fade.end ? "1" : "0"} aria-hidden="true" />
    </div>
  );
}
