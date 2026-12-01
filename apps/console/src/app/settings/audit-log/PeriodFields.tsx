"use client";
import { useState } from "react";
import { RANGE_LABEL, type AuditRange } from "@/lib/audit-range";

const OPTIONS: AuditRange[] = ["24h", "7d", "30d", "custom"];

/**
 * The Period control shared by both Audit log views: a select (Last 24 hours / Last 7 days / Last 30 days / Custom) and the From / To
 * days (KST). From and To only count for Custom, so otherwise they are hidden and disabled (so they are neither checked nor sent with the form).
 * To cannot be set before From (min / max); a reversed pair that arrives in the address gets the rule sentence tied to To.
 */
type Props = { range: AuditRange; fromDay?: string; toDay?: string; tab?: "rr" | "ul"; rangeError?: string };

/** Keyed by the Period in the address, so a new address (Clear filters, Back) resets the local state to what was actually loaded. */
export function PeriodFields(props: Props) {
  return <PeriodFieldsInner key={`${props.range}|${props.fromDay ?? ""}|${props.toDay ?? ""}`} {...props} />;
}

function PeriodFieldsInner({ range, fromDay, toDay, tab = "rr", rangeError }: Props) {
  const [r, setR] = useState<AuditRange>(range);
  const [from, setFrom] = useState(fromDay ?? "");
  const [to, setTo] = useState(toDay ?? "");
  const custom = r === "custom";
  const errId = `${tab}-range-err`;
  return (
    <>
      <label><span>Period</span>
        <select className="inp" name="range" value={r} onChange={(e) => setR(e.target.value as AuditRange)} data-testid={`${tab}-period`}>
          {OPTIONS.map((o) => <option key={o} value={o}>{RANGE_LABEL[o]}</option>)}
        </select>
      </label>
      <label hidden={!custom}><span>From</span>
        <input className="inp" type="date" name="from" value={from} max={to || undefined} disabled={!custom} onChange={(e) => setFrom(e.target.value)} data-testid={`${tab}-from`} />
      </label>
      <label hidden={!custom}><span>To</span>
        <input className="inp" type="date" name="to" value={to} min={from || undefined} disabled={!custom} onChange={(e) => setTo(e.target.value)} data-testid={`${tab}-to`}
          aria-invalid={rangeError ? true : undefined} aria-describedby={rangeError ? errId : undefined} />
      </label>
      {rangeError && custom ? <p id={errId} className="co-err rr-range-err" data-testid={`${tab}-range`}>{rangeError}</p> : null}
    </>
  );
}
