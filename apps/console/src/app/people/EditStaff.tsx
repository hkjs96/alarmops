"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@alarmops/design-system";
import { useShell } from "@/components/ShellContext";
import { callAction } from "@/lib/session-ended";
import { errorLine } from "@/lib/errors";
import { SLACK_ID_BAD } from "@/lib/users";
import type { PersonRow } from "@/lib/people-view";
import { updateStaffContact } from "./actions";

type Key = "name" | "email" | "phone" | "slack";
const ACTION_KEY: Record<Key, "name" | "email" | "phone" | "slackUserId"> = { name: "name", email: "email", phone: "phone", slack: "slackUserId" };
const NAME_MAX = 80;
const KEEP_ONE = "Keep at least one way to reach them: an e-mail, a phone number or a Slack id. Nothing was changed.";
const FIELD_BAD: Record<Key, string> = {
  name: "Enter a name of 1 to 80 characters.",
  email: "This e-mail address is not valid.",
  phone: "This phone is not valid. Use digits, spaces and dashes.",
  slack: SLACK_ID_BAD,
};
const RESET_LABEL = { SLACK: "Slack", EMAIL: "E-mail", SMS: "SMS and Call" } as const;

/**
 * People › MSP staff › "Edit…" (ADMIN with access to all customers; the page does not render it for anybody else; #306). The dialog shows the masked
 * values and "Set" / "Not set" only: the original values are never on the page. A blank field means "keep"; Remove clears a channel on purpose.
 * A new value turns a verified channel back to not verified, so that is said before saving (the same value keeps it; the server decides).
 */
export function EditStaff({ person }: { person: PersonRow }) {
  const router = useRouter();
  const { toast } = useShell();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<Record<Key, string>>({ name: person.name, email: "", phone: "", slack: "" });
  const [rm, setRm] = useState<Record<"email" | "phone" | "slack", boolean>>({ email: false, phone: false, slack: false });
  const [bad, setBad] = useState<Partial<Record<Key, string>>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const has = { email: Boolean(person.emailMasked), phone: Boolean(person.phoneMasked), slack: person.channels.SLACK !== undefined && person.channels.SLACK !== "NOT_SET" };
  const verified = { email: person.channels.EMAIL === "VERIFIED", phone: person.channels.SMS === "VERIFIED" || person.channels.VOICE === "VERIFIED", slack: person.channels.SLACK === "VERIFIED" };
  const typed = { email: v.email.trim() !== "", phone: v.phone.trim() !== "", slack: v.slack.trim() !== "" };

  const warnings: string[] = [];
  if (typed.slack) warnings.push(verified.slack
    ? "A new Slack user id turns Slack back to not verified: the row will show “Slack: Needs action: not verified” until an admin uses Mark Slack verified…. The same id it has now keeps it verified."
    : "A new Slack user id starts not verified: the row will show “Slack: Needs action: not verified” until an admin uses Mark Slack verified….");
  if (typed.email) warnings.push(verified.email
    ? "A new e-mail turns E-mail back to not verified until an admin uses Mark e-mail verified…. The same address it has now keeps it verified."
    : "A new e-mail starts not verified.");
  if (typed.phone) warnings.push(verified.phone
    ? "A new phone number turns SMS and Call back to not verified. The same number it has now keeps them verified."
    : "A new phone number starts not verified for SMS and Call.");
  if (rm.slack && has.slack && verified.slack) warnings.push("Removing the Slack user id clears Slack: it will show as not set.");
  if (rm.email && has.email && verified.email) warnings.push("Removing the e-mail clears the verified e-mail.");
  if (rm.phone && has.phone && verified.phone) warnings.push("Removing the phone number clears SMS and Call.");

  const reset = () => { setV({ name: person.name, email: "", phone: "", slack: "" }); setRm({ email: false, phone: false, slack: false }); setBad({}); setGeneral(null); };
  const set = (k: Key, value: string) => setV((x) => ({ ...x, [k]: value }));

  async function confirm() {
    if (busy) return;
    setBad({}); setGeneral(null);
    const name = v.name.trim();
    if (!name || name.length > NAME_MAX) { setBad({ name: FIELD_BAD.name }); return; }
    const newValue = { email: typed.email, phone: typed.phone, slack: typed.slack };
    const left = (["email", "phone", "slack"] as const).some((k) => newValue[k] || (has[k] && !rm[k]));
    if (!left) { setGeneral(KEEP_ONE); return; }
    const removed = (["email", "phone", "slack"] as const).filter((k) => rm[k] && has[k] && !newValue[k]);
    const input = {
      ...(name !== person.name ? { name } : {}),
      ...(typed.email ? { email: v.email } : {}), ...(typed.phone ? { phone: v.phone } : {}), ...(typed.slack ? { slackUserId: v.slack } : {}),
      ...(removed.length ? { remove: removed.map((k) => ACTION_KEY[k] as "email" | "phone" | "slackUserId") } : {}),
    };
    if (Object.keys(input).length === 0) { setGeneral("Nothing to change."); return; }
    setBusy(true);
    const r = await callAction(() => updateStaffContact(person.id, input));
    setBusy(false);
    if (!r.ok) {
      if (r.code === "FORBIDDEN" || r.code === "ROLE_REQUIRED") { setGeneral("Only an admin with access to all customers can do this. Nothing was changed."); return; }
      if (r.code === "ALREADY_EXISTS") { setBad({ slack: "This Slack user id is already on another person. Nothing was changed." }); return; }
      if (r.code === "VALIDATION_FAILED") {
        const fields = Array.isArray(r.details?.fields) ? (r.details!.fields as { field: string; message: string }[]) : [];
        const mine: Partial<Record<Key, string>> = {};
        let rest = false;
        for (const f of fields) {
          const k = (Object.keys(ACTION_KEY) as Key[]).find((x) => ACTION_KEY[x] === f.field);
          // "email" with no e-mail typed is the server's last-channel rule, not a problem of the e-mail field
          if (!k || (k === "email" && !typed.email)) { rest = true; continue; }
          if (!mine[k]) mine[k] = k === "slack" ? FIELD_BAD.slack : f.message || FIELD_BAD[k];
        }
        if (Object.keys(mine).length) { setBad(mine); return; }
        if (rest) { setGeneral(KEEP_ONE); return; }
      }
      setGeneral(errorLine(r, { what: "Saving the changes" }));
      return;
    }
    setOpen(false); reset();
    const lost = r.data.verificationReset;
    const tail = lost.length ? ` ${lost.map((k) => RESET_LABEL[k]).join(", ")} ${lost.length === 1 && lost[0] !== "SMS" ? "is" : "are"} not verified: ${lost.includes("SLACK") ? "an admin can use Mark Slack verified… on the row" : "it needs to be verified again"}.` : "";
    toast(`Saved ${person.name}. Recorded in the audit log.${tail}`);
    router.refresh();
  }

  const field = (k: Key, label: string, current: string, opts: { removable: boolean; type?: string }) => {
    const id = `pp-edit-${person.id}-${k}`;
    return (
      <div className="pp-f" key={k}>
        <label htmlFor={id}>{label}</label>
        {k === "name" ? null : <p className="pp-hint" data-testid={`pp-edit-${k}-current`}>Now: {current}. Leave empty to keep.</p>}
        <input id={id} className={`inp${bad[k] ? " bad" : ""}`} value={v[k]} autoComplete="off" spellCheck={false}
          maxLength={k === "name" ? NAME_MAX : 254} onChange={(e) => set(k, e.target.value)} data-testid={`pp-edit-${k}`}
          aria-invalid={bad[k] ? true : undefined} aria-describedby={bad[k] ? `${id}-err` : undefined} />
        {opts.removable ? (
          <label className="pp-rm"><input type="checkbox" checked={rm[k as "email" | "phone" | "slack"]} onChange={(e) => setRm((x) => ({ ...x, [k]: e.target.checked }))} data-testid={`pp-edit-remove-${k}`} />
            <span>Remove</span></label>
        ) : null}
        {bad[k] ? <p className="pp-bad" id={`${id}-err`} role="alert" data-testid={`pp-edit-${k}-error`}>{bad[k]}</p> : null}
      </div>
    );
  };

  return (
    <>
      <button type="button" className="btn pp-verify" data-testid="pp-edit-btn" aria-label={`Edit ${person.name}`} onClick={() => { reset(); setOpen(true); }}>Edit…</button>
      <ConfirmDialog
        open={open}
        title={`Edit ${person.name}`}
        confirmLabel={busy ? "Working…" : "Save"}
        busy={busy}
        defaultFocus="field"
        onConfirm={() => { void confirm(); }}
        onCancel={() => { if (!busy) setOpen(false); }}
      >
        <div className="pp-vdlg">
          {field("name", "Name", "", { removable: false })}
          {field("email", "E-mail", person.emailMasked || "Not set", { removable: has.email })}
          {field("phone", "Phone", person.phoneMasked || "Not set", { removable: has.phone })}
          {field("slack", "Slack user id", has.slack ? "Set" : "Not set", { removable: has.slack })}
          {warnings.length ? (
            <div className="pp-warn" role="status" data-testid="pp-edit-warning">
              <ul>{warnings.map((w) => <li key={w}><span aria-hidden="true">▲ </span>{w}</li>)}</ul>
            </div>
          ) : null}
          {general ? <p className="pp-err" role="alert" data-testid="pp-edit-error"><span aria-hidden="true">✕ </span>{general}</p> : null}
        </div>
      </ConfirmDialog>
    </>
  );
}
