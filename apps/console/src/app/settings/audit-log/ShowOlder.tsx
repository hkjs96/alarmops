"use client";
import Link from "next/link";
import { useEffect } from "react";
import { isSameSpot, markSpot } from "@alarmops/design-system";

/** set by a press on Show 50 older; the next render that brings new rows takes it and puts the focus on the first new row */
let wantFocus = false;

/**
 * "Show 50 older": a plain link to the same address with one more page (`pages`), so it works without script and the address is shareable.
 * The scroll position stays (the new rows are under the old ones). A second press at the same spot within a moment does nothing,
 * so a double tap does not bring two pages at once.
 */
export function ShowOlder({ href, testId, count }: { href: string; testId: string; count: number }) {
  return (
    <Link
      className="btn"
      href={href}
      scroll={false}
      data-testid={testId}
      onClick={(e) => {
        if (isSameSpot(e)) { e.preventDefault(); return; }
        markSpot(e);
        wantFocus = true;
      }}
    >
      Show {count} older
    </Link>
  );
}

/** Rendered with the first row that came with the last press (`rowId`); moves the focus there once, only after Show 50 older. */
export function FocusNewRow({ rowId }: { rowId: string | undefined }) {
  useEffect(() => {
    if (!wantFocus || !rowId) return;
    wantFocus = false;
    document.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(rowId)}"]`)?.focus({ preventScroll: true });
  }, [rowId]);
  return null;
}
