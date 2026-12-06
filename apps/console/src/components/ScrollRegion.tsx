"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import "./scroll-region.css";

export interface ScrollRegionProps {
  /** accessible name of the scroll area (a role=region that can take the focus) */
  label: string;
  /** test ids of the fades are `${testIdPrefix}-fade-start` / `-fade-end`; the scroll area also gets the class `${testIdPrefix}-scroll` */
  testIdPrefix: string;
  children: ReactNode;
}

/**
 * A table's own scroll area (tablet widths). Edge fades say which side has more; they show only on the side that overflows, never take a click,
 * and are narrower than the scroll padding so a focused button and its ring are not under one. A focused element scrolls into view (nearest).
 * The page itself never scrolls sideways. Shared by Settings › Users and Settings › Integrations (MSP channels).
 */
export function ScrollRegion({ label, testIdPrefix, children }: ScrollRegionProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ start: false, end: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const start = el.scrollLeft > 1;
      const end = el.scrollWidth - el.clientWidth - el.scrollLeft > 1;
      setEdge((e) => (e.start === start && e.end === end ? e : { start, end }));
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => { el.removeEventListener("scroll", measure); ro?.disconnect(); };
  }, []);
  return (
    <div className="sr-wrap">
      <div ref={ref} className={`sr-scroll ${testIdPrefix}-scroll`} role="region" aria-label={label} tabIndex={0}
        onFocus={(e) => { if (e.target !== e.currentTarget) e.target.scrollIntoView({ block: "nearest", inline: "nearest" }); }}>
        {children}
      </div>
      <span className="sr-fade sr-fade-start" data-testid={`${testIdPrefix}-fade-start`} data-on={edge.start ? "1" : "0"} aria-hidden="true" />
      <span className="sr-fade sr-fade-end" data-testid={`${testIdPrefix}-fade-end`} data-on={edge.end ? "1" : "0"} aria-hidden="true" />
    </div>
  );
}
