"use client";
import { useLayoutEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import type { FormEvent, ReactNode } from "react";

/**
 * The filter form of the reveal list. It still works as a plain GET form; with script it builds the address itself and
 * leaves out every empty field, so "All customers" is "no customer" and never `customer=`.
 *
 * A select marked `data-autosubmit` (the Customer box) submits the form as soon as a choice is made with the pointer or touch,
 * so what depends on it (the Contact choices) follows at once. A browser changes a closed select on every arrow key, so while
 * the keyboard is walking the options nothing is sent: the choice is sent on Enter or when focus leaves the box (WCAG 3.2.2).
 * The whole form goes, as Apply does: other inputs that were not applied yet are sent with it.
 */
export function RevealFilters({ children, label = "Filter reveals", testId = "reveal-filters" }: { children: ReactNode; label?: string; testId?: string }) {
  const router = useRouter();
  const byKeyboard = useRef(false);
  const pending = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  // The Apply / Clear group lines up with the boxes (it starts one label row down) only while it shares a line with them.
  // On its own line that offset would be an empty gap, so the form is flagged and CSS drops it. Wrapped = the previous visible
  // item starts at or right of the group's left edge, which does not depend on the offset itself.
  useLayoutEffect(() => {
    const f = form.current;
    if (!f) return;
    const check = () => {
      const a = f.querySelector<HTMLElement>(".rr-actions");
      let prev = a?.previousElementSibling as HTMLElement | null;
      while (prev && prev.offsetParent === null) prev = prev.previousElementSibling as HTMLElement | null;
      const wrapped = !!a && !!prev && prev.offsetLeft >= a.offsetLeft;
      if (wrapped) f.setAttribute("data-actions-wrapped", ""); else f.removeAttribute("data-actions-wrapped");
    };
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(f);
    for (const c of f.children) ro.observe(c);
    return () => ro.disconnect();
  }, []);
  function go(form: HTMLFormElement) {
    byKeyboard.current = false; pending.current = false;
    const p = new URLSearchParams();
    for (const [k, v] of new FormData(form)) if (typeof v === "string" && v.trim() !== "") p.set(k, v.trim());
    const s = p.toString();
    router.push("/settings/audit-log" + (s ? `?${s}` : ""));
  }
  const auto = (t: EventTarget) => t instanceof HTMLSelectElement && t.hasAttribute("data-autosubmit");
  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    go(e.currentTarget);
  }
  return (
    <form
      ref={form} method="get" className="rr-filters" data-testid={testId} aria-label={label} onSubmit={onSubmit}
      onPointerDown={(e) => { if (auto(e.target)) byKeyboard.current = false; }}
      onKeyDown={(e) => {
        if (!auto(e.target)) return;
        if (e.key === "Enter" && pending.current) { e.preventDefault(); go(e.currentTarget); }
        else if (e.key !== "Tab" && e.key !== "Enter") byKeyboard.current = true;
      }}
      onChange={(e) => {
        if (!auto(e.target)) return;
        if (byKeyboard.current) pending.current = true;
        else go(e.currentTarget);
      }}
      onBlur={(e) => {
        if (!auto(e.target)) return;
        if (pending.current) go(e.currentTarget);
        else byKeyboard.current = false;
      }}
    >{children}</form>
  );
}
