"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Banner, Card, ConfirmDialog, Mark } from "@alarmops/design-system";
import type { Shape } from "@alarmops/design-system";
import type { Offboarding, OffboardStep, OffboardStepKey, OffboardStepState } from "@/lib/api/types";
import { hasRole, roleReason, useShell } from "@/components/ShellContext";
import { errorLine } from "@/lib/errors";
import { kstDateTime } from "@/lib/format";
import { callAction } from "@/lib/session-ended";
import { disableOverdueDays, step5Guidance, type AccountNumbers } from "@/lib/bus-status";
import { markOffboardingStep } from "./actions";

const LABEL: Record<OffboardStepKey, string> = {
  PAGING_STOPPED: "Paging stopped",
  ALARMS_DELETED: "AlarmOps-managed alarms deleted",
  CUSTOMER_STACK_REMOVED: "Connection stack removed by the customer",
  ACCOUNTS_DISABLED: "AWS accounts disabled in AlarmOps",
  BUS_ALLOWLIST_REMOVED: "Removed from the central event bus allow list",
};
const ACCOUNTS_WARNING = "Mark done disables ALL of this customer's AWS accounts in AlarmOps. This cannot be undone from the console. The engine then removes them from the bus allow list. Connection details (role ARN, ExternalId) are deleted when offboarding is complete.";
const STEP5_WARNING = "The engine does not change Done again once it is set. Mark it done only if describe-event-bus shows no acct- statement for this customer's accounts.";
const HELP: Record<OffboardStepKey, string> = {
  PAGING_STOPPED: "Nobody is paged for this customer any more.",
  ALARMS_DELETED: "AlarmOps deletes only the alarms it manages (tagged ManagedBy=AlarmOps). If an account could not be reached, check it by hand and mark it done with a note.",
  CUSTOMER_STACK_REMOVED: "Only the customer can do this, in its own AWS account. Ask them to delete the connection stack, then mark it done.",
  ACCOUNTS_DISABLED: ACCOUNTS_WARNING,
  BUS_ALLOWLIST_REMOVED: "The engine marks this Done by itself once the customer's accounts are off the central event bus allow list. A person marks it only when the guidance below says so.",
};
const STATE: Record<OffboardStepState, { label: string; shape: Shape; cls: string }> = {
  DONE: { label: "Done", shape: "chk", cls: "res" },
  PENDING: { label: "Pending", shape: "ring", cls: "info" },
  MANUAL: { label: "Needs a person", shape: "tri", cls: "warn" },
};
const DAY = 86_400_000; // retention date only; the overdue rule lives in lib/bus-status
/** what an engine code means for the person who has to act (the code itself stays below it) */
function humanDetail(d: string): string | null {
  if (d.includes("CAPABILITY_DISABLED")) return "This account has no AlarmWriter role. Delete the AlarmOps alarms by hand, then mark this step done.";
  if (d.includes("COMMAND_PUBLISH_FAILED")) return "Alarm deletion could not be sent for this account. Delete the AlarmOps alarms by hand, then mark this step done.";
  return null;
}

/**
 * The offboarding checklist of a terminated customer (D-43, D-45). Five steps, each DONE / PENDING / MANUAL. An ADMIN
 * marks a MANUAL step done; ALARMS_DELETED needs a note of what was checked (the API refuses it without).
 */
export function OffboardingCard({ customerId, customerName, off, accounts }: { customerId: string; customerName: string; off: Offboarding; accounts?: AccountNumbers }) {
  const shell = useShell();
  const router = useRouter();
  const admin = hasRole(shell.user, "ADMIN");
  const [ask, setAsk] = useState<OffboardStep | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const errBox = useRef<HTMLDivElement>(null);
  useEffect(() => { if (err) { errBox.current?.focus({ preventScroll: true }); errBox.current?.scrollIntoView({ block: "nearest" }); } }, [err]);

  /** back to the step's button when the dialog closes without a change; after a change the step has no button, so the checklist */
  const refocus = (key: OffboardStepKey, done = false) => { setTimeout(() => { document.querySelector<HTMLElement>(done ? "[data-testid=offboarding]" : `[data-testid=ob-mark-${key}]`)?.focus(); }, 0); };
  const noteNeeded = ask?.key === "ALARMS_DELETED";
  const ready = !noteNeeded || note.trim().length > 0;
  const done = off.steps.filter((s) => s.state === "DONE").length;
  const overdueDays = disableOverdueDays(off, Date.now());
  const purge = new Date(Date.parse(off.startedAt) + 30 * DAY).toISOString();

  const step4Done = off.steps.some((x) => x.key === "ACCOUNTS_DISABLED" && x.state === "DONE");
  const guidance = (s: OffboardStep) => step5Guidance(s, accounts, { step4Done, offboardingId: off.id });

  async function mark() {
    if (!ask || busy || !ready) return;
    setBusy(true); setErr(null);
    const r = await callAction(() => markOffboardingStep(customerId, ask.key, note.trim() || undefined));
    setBusy(false);
    if (!r.ok) { setErr(errorLine(r, { what: "Marking a step done", where: customerName })); setStale(r.code === "STEP_NOT_MANUAL" || r.code === "NOT_FOUND"); return; }
    const label = LABEL[ask.key];
    setAsk(null);
    refocus(ask.key, true);
    shell.toast(`Marked done: ${label}.`);
    router.refresh();
  }

  return (
    <Card title="Offboarding checklist" actions={<span className="mono xs" data-testid="ob-progress">{done} of {off.steps.length} done</span>}>
      <div data-testid="offboarding" tabIndex={-1} data-complete={off.completedAt ? "1" : undefined}>
        {off.residual.count > 0 ? (
          <Banner tone="amber">
            <span data-testid="ob-cleanup"><b>Cleanup needed.</b> Events still arriving from this customer: <b>{off.residual.count}</b>{off.residual.lastEventAt ? <>, last at {kstDateTime(off.residual.lastEventAt)}</> : null}. No incident is opened and nobody is paged. Finish the steps below: the alarms or the connection stack are still sending.</span>
          </Banner>
        ) : null}
        <p className="sm mut" style={{ marginTop: 0 }}>
          Terminated {kstDateTime(off.startedAt)}. Reason: {off.reason}
          {off.completedAt ? <> Completed {kstDateTime(off.completedAt)}.</> : null}
        </p>
        <ol className="off-steps">
          {off.steps.map((s) => {
            const m = STATE[s.state];
            return (
              <li key={s.key} className="off-step" data-testid={`ob-step-${s.key}`} data-state={s.state}>
                <span className={`st ${m.cls} off-state`} data-testid="ob-state"><Mark shape={m.shape} />{m.label}</span>
                <div className="off-main">
                  <div className="b">{LABEL[s.key]}</div>
                  <div className="sm mut">{HELP[s.key]}</div>
                  {s.key === "ACCOUNTS_DISABLED" && overdueDays !== null ? (
                    <div className="st warn off-overdue" data-testid="ob-overdue"><Mark shape="tri" />Overdue · {overdueDays} days since offboarding started</div>
                  ) : null}
                  {s.key === "BUS_ALLOWLIST_REMOVED" && guidance(s).text ? <div className="sm" data-testid="ob-guidance" data-kind={guidance(s).kind}>{guidance(s).text}</div> : null}
                  {s.detail ? <div className="sm off-detail" data-testid="ob-detail">{humanDetail(s.detail) ? <div>{humanDetail(s.detail)}</div> : null}<div className={humanDetail(s.detail) ? "mono xs mut" : undefined}>{s.detail}</div></div> : null}
                  {s.state === "DONE" && s.at ? <div className="xs mut">Done {kstDateTime(s.at)}{s.byUserId ? " by a person" : ""}</div> : null}
                </div>
                {s.state === "MANUAL" ? (
                  <button type="button" className="btn sm off-mark" data-testid={`ob-mark-${s.key}`} disabled={!admin} aria-describedby={!admin ? "ob-why" : undefined}
                    aria-label={`Mark done: ${LABEL[s.key]}`} onClick={() => { setAsk(s); setNote(""); setErr(null); setStale(false); shell.clearToast(); }}>Mark done…</button>
                ) : null}
              </li>
            );
          })}
        </ol>
        {!admin ? <p className="sm mut" id="ob-why">{roleReason(shell.user, "ADMIN", "Marking a step done")}</p> : null}
        <p className="sm mut" style={{ marginBottom: 0 }} data-testid="ob-retention">
          Data: contacts and incident details of {customerName} are deleted on {kstDateTime(purge).slice(0, 10)} (30 days after termination). Until then an Admin can export its incident history as CSV for the customer.
        </p>
      </div>

      <ConfirmDialog
        open={ask !== null} title={ask ? `Mark done: ${LABEL[ask.key]}?` : ""} busy={busy} confirmDisabled={!ready} defaultFocus="field"
        confirmLabel={busy ? "Working…" : "Mark done"} cancelLabel="Not done yet"
        onConfirm={() => { void mark(); }} onCancel={() => { if (!busy && ask) { const k = ask.key; setAsk(null); refocus(k); } }}
      >
        {ask ? (
          <div>
            {ask.key === "ACCOUNTS_DISABLED" ? <Banner tone="amber"><b>Disables all accounts.</b> {ACCOUNTS_WARNING}</Banner> : null}
            {ask.key === "BUS_ALLOWLIST_REMOVED" ? <Banner tone="amber">{STEP5_WARNING}</Banner> : null}
            {ask.key === "ACCOUNTS_DISABLED" ? null : <p style={{ marginTop: 0 }}>{HELP[ask.key]} Mark it done only when it really is: AlarmOps cannot check it for you.</p>}
            {ask.detail ? <p className="sm mut">AlarmOps recorded: {ask.detail}</p> : null}
            <label className="cs-f"><span className="b sm">{noteNeeded ? "What did you check? (required)" : "Note (optional)"}</span>
              <textarea className="inp cs-ta" data-testid="ob-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            {err ? (
              <div className="co-err cs-errbox" role="alert" tabIndex={-1} ref={errBox} data-testid="ob-err" style={{ marginTop: 8 }}>
                <span>{err}</span>
                {stale ? <button type="button" className="btn sm" onClick={() => { setAsk(null); router.refresh(); }}>Reload</button> : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>
    </Card>
  );
}
