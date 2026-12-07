"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@alarmops/design-system";
import { useShell } from "@/components/ShellContext";
import { callAction } from "@/lib/session-ended";
import { errorLine } from "@/lib/errors";
import { markStaffEmailVerified } from "./actions";

const NOTE_MAX = 300;

/**
 * People › MSP staff › "Mark e-mail verified…" (ADMIN only; the page does not render it for anybody else). A confirmation first: whose address
 * (name and masked e-mail), a warning that this is a statement by the admin, and an optional note. The full address is never on the page.
 * The API writes the history and the audit row; here a success reads the list again and says so.
 */
export function VerifyStaffEmail({ id, name, emailMasked, signInLinked }: { id: string; name: string; emailMasked: string; /** true = some sign-in is linked to this person; false or unknown = the page does not know of one */ signInLinked?: boolean }) {
  const router = useRouter();
  const { toast } = useShell();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function confirm() {
    if (busy) return;
    setBusy(true); setErr(null);
    const r = await callAction(() => markStaffEmailVerified(id, note));
    setBusy(false);
    if (!r.ok) {
      setErr(r.code === "FORBIDDEN" || r.code === "ROLE_REQUIRED" ? "Only an admin with access to all customers can do this. Nothing was changed." : r.code === "VALIDATION_FAILED" ? "This person has no e-mail address to verify. Nothing was changed." : errorLine(r, { what: "Marking the e-mail verified" }));
      return;
    }
    setOpen(false); setNote("");
    if (signInLinked === true) toast(`E-mail of ${name} is marked verified. Summary copies now apply, if their sign-in is active and the address is on the company domain. Recorded in the audit log.`);
    else toast(`E-mail of ${name} is marked verified. For summary copies they also need a sign-in linked to them (Settings › Users). Recorded in the audit log.`, { label: "Open Settings › Users", href: "/settings/users" });
    router.refresh();
  }

  return (
    <>
      <button type="button" className="btn pp-verify" data-testid="pp-verify-btn" onClick={() => { setErr(null); setOpen(true); }}>Mark e-mail verified…</button>
      <ConfirmDialog
        open={open}
        title={`Mark the e-mail of ${name} as verified?`}
        confirmLabel={busy ? "Working…" : "Mark e-mail verified"}
        busy={busy}
        onConfirm={() => { void confirm(); }}
        onCancel={() => { if (!busy) setOpen(false); }}
      >
        <div className="pp-vdlg">
          <p style={{ marginTop: 0 }}><b>{name}</b> · <span className="pp-mono">{emailMasked}</span></p>
          <p><b>Only do this if you know this address belongs to this person.</b> This sends nothing.</p>
          <p>Summary e-mail copies go to staff whose sign-in is linked to this person (Settings › Users › Link…) and active, whose e-mail is verified and on the company domain.</p>
          <div className="pp-f">
            <label htmlFor="pp-verify-note">Note (optional, saved in the audit log)</label>
            <input id="pp-verify-note" className="inp" value={note} maxLength={NOTE_MAX} onChange={(e) => setNote(e.target.value)} placeholder="For example: confirmed in person" autoComplete="off" data-testid="pp-verify-note" />
          </div>
          {err ? <p className="pp-err" role="alert" data-testid="pp-verify-error"><span aria-hidden="true">✕ </span>{err}</p> : null}
        </div>
      </ConfirmDialog>
    </>
  );
}
