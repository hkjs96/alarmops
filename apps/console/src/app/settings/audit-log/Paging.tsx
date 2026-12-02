import Link from "next/link";
import { kstDateTime } from "@/lib/format";
import { MAX_PAGES } from "@/lib/audit-range";
import { FocusNewRow, ShowOlder } from "./ShowOlder";

export const PAGE_SIZE = 50;

/** "Showing 100 reveals in the last 7 days · {oldest} – {newest} KST, newest first." (rows come newest first) */
export function countLine(n: number, noun: { one: string; many: string }, phrase: string | undefined, newestAt: string, oldestAt: string): string {
  return `Showing ${n} ${n === 1 ? noun.one : noun.many}${phrase ? ` ${phrase}` : ""} · ${kstDateTime(oldestAt)} – ${kstDateTime(newestAt)}, newest first.`;
}

/**
 * Under the table: Show 50 older (the server has more and fewer than 4 pages are shown), or the note that 200 is the most a screen holds,
 * or, when a later page could not be read, what is shown and a way to try again. `prefix` is the testid prefix (rr / ul).
 */
export function PagingFooter({ prefix, plural, pages, hasMore, moreHref, failed, firstNewRowId }: {
  prefix: "rr" | "ul"; plural: string; pages: number; hasMore: boolean; moreHref: string; failed?: { shown: number; retryHref: string }; firstNewRowId?: string;
}) {
  const cap = PAGE_SIZE * MAX_PAGES;
  return (
    <>
      <FocusNewRow rowId={firstNewRowId} />
      {failed ? (
        <div className="co-err" role="alert" data-testid={`${prefix}-more-error`}>
          Could not load all of the older rows. Showing {failed.shown}. <Link href={failed.retryHref} scroll={false}>Try again</Link>
        </div>
      ) : hasMore && pages < MAX_PAGES ? (
        <p className="rr-more"><ShowOlder href={moreHref} testId={`${prefix}-more`} count={PAGE_SIZE} /></p>
      ) : hasMore ? (
        <p className="sm mut rr-more" data-testid={`${prefix}-cap`}>Showing the newest {cap} {plural}. To see older ones, narrow the Period or the filters.</p>
      ) : null}
    </>
  );
}
