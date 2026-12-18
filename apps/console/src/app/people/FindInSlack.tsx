"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@alarmops/design-system";
import { useShell } from "@/components/ShellContext";
import { callAction } from "@/lib/session-ended";
import { slackLookupFailureText, slackLookupText } from "@/lib/slack-lookup";
import { findStaffInSlack } from "./actions";

/**
 * People › MSP staff › "Find in Slack…" (an ADMIN with access to all customers, a person with a verified e-mail and no Slack id; the page offers it to nobody else; #398).
 * A confirmation first (one DM goes to the person). The request is sent ONCE per confirm and never again by itself: a DM goes out before the link is
 * written, so a retry could send a second one. Every refusal stays inside the dialog.
 */
export function FindStaffInSlack({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const { toast } = useShell();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);

  async function confirm() {
    if (busy) return;
    setBusy(true); setLine(null);
    const r = await callAction(() => findStaffInSlack(id));
    setBusy(false);
    if (!r.ok) { setLine(slackLookupFailureText(r)); return; }
    if (r.data.result !== "LINKED") { setLine(slackLookupText(r.data.reason)); return; }
    setOpen(false);
    toast(`Slack of ${name} is linked and verified (found by e-mail). Recorded in the audit log.`);
    router.refresh();
  }

  return (
    <>
      <button type="button" className="btn pp-verify" data-testid="pp-slack-find-btn" onClick={() => { setLine(null); setOpen(true); }}>Find in Slack…</button>
      <ConfirmDialog
        open={open}
        title={`Find ${name} in Slack?`}
        confirmLabel={busy ? "Working…" : "Find and send DM"}
        busy={busy}
        onConfirm={() => { void confirm(); }}
        onCancel={() => { if (!busy) setOpen(false); }}
      >
        <div className="pp-vdlg">
          <p style={{ marginTop: 0 }}><b>{name}</b></p>
          <p>AlarmOps looks for this person in Slack by their company e-mail and sends <b>one Slack DM</b>. If the DM is delivered, their Slack is linked and marked verified, and the change is recorded in the audit log. Otherwise nothing is saved.</p>
          <p>This can take a few seconds. Do not press it again while it works: a second try may send a second DM.</p>
          {line ? <p className="pp-err" role="alert" data-testid="pp-slack-find-result"><span aria-hidden="true">✕ </span>{line}</p> : null}
        </div>
      </ConfirmDialog>
    </>
  );
}
