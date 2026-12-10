"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@alarmops/design-system";
import { useShell } from "@/components/ShellContext";
import { callAction } from "@/lib/session-ended";
import { errorLine } from "@/lib/errors";
import { markStaffSlackVerified } from "./actions";

const NOTE_MAX = 300;

/**
 * People › MSP staff › "Mark Slack verified…" (ADMIN with access to all customers; the page does not render it for anybody else; #306).
 * Like "Mark e-mail verified…": a confirmation with the name and an optional note. The Slack user id is never on the page.
 */
export function VerifyStaffSlack({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const { toast } = useShell();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function confirm() {
    if (busy) return;
    setBusy(true); setErr(null);
    const r = await callAction(() => markStaffSlackVerified(id, note));
    setBusy(false);
    if (!r.ok) {
      setErr(r.code === "FORBIDDEN" || r.code === "ROLE_REQUIRED" ? "Only an admin with access to all customers can do this. Nothing was changed." : r.code === "VALIDATION_FAILED" ? "This person has no Slack user id to verify. Nothing was changed." : errorLine(r, { what: "Marking Slack verified" }));
      return;
    }
    setOpen(false); setNote("");
    toast(`Slack of ${name} is marked verified. Recorded in the audit log.`);
    router.refresh();
  }

  return (
    <>
      <button type="button" className="btn pp-verify" data-testid="pp-slack-verify-btn" onClick={() => { setErr(null); setOpen(true); }}>Mark Slack verified…</button>
      <ConfirmDialog
        open={open}
        title={`Mark the Slack of ${name} as verified?`}
        confirmLabel={busy ? "Working…" : "Mark Slack verified"}
        busy={busy}
        onConfirm={() => { void confirm(); }}
        onCancel={() => { if (!busy) setOpen(false); }}
      >
        <div className="pp-vdlg">
          <p style={{ marginTop: 0 }}><b>{name}</b> · Slack user id is set</p>
          <p><b>Only do this if you know this Slack account belongs to this person.</b> This sends nothing.</p>
          <div className="pp-f">
            <label htmlFor="pp-slack-verify-note">Note (optional, saved in the audit log)</label>
            <input id="pp-slack-verify-note" className="inp" value={note} maxLength={NOTE_MAX} onChange={(e) => setNote(e.target.value)} placeholder="For example: confirmed in person" autoComplete="off" data-testid="pp-slack-verify-note" />
          </div>
          {err ? <p className="pp-err" role="alert" data-testid="pp-slack-verify-error"><span aria-hidden="true">✕ </span>{err}</p> : null}
        </div>
      </ConfirmDialog>
    </>
  );
}
