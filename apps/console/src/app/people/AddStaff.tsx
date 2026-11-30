"use client";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { callAction } from "@/lib/session-ended";
import { errorLine } from "@/lib/errors";
import { addStaffContact } from "./actions";

type FieldKey = "name" | "email" | "phone" | "slackUserId";
const FIELDS: FieldKey[] = ["name", "email", "phone", "slackUserId"];

/**
 * People › Add staff member (ADMIN). An inline form, not a dialog: Name, then at least one of E-mail, Phone, Slack user id. Errors of a field
 * stay beside it (aria-describedby) and the focus goes to the first one; any other error is one alert above the form. After a save the
 * list is read again and the new row takes the focus. For the others the button is aria-disabled with the reason beside it.
 */
export function AddStaff({ canAdd, reason }: { canAdd: boolean; reason: string }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<Record<FieldKey, string>>({ name: "", email: "", phone: "", slackUserId: "" });
  const [bad, setBad] = useState<Partial<Record<FieldKey, string>>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [said, setSaid] = useState(0);
  const toggle = useRef<HTMLButtonElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const inputs = useRef<Partial<Record<FieldKey, HTMLInputElement | null>>>({});
  const focusFirst = useRef<FieldKey | "alert" | null>(null);

  useEffect(() => { if (open) inputs.current.name?.focus(); }, [open]);
  // after a render that has the errors: the focus goes to the first one
  useEffect(() => {
    const f = focusFirst.current;
    if (!f) return;
    focusFirst.current = null;
    if (f === "alert") alertRef.current?.focus(); else inputs.current[f]?.focus();
  }, [bad, general]);
  useEffect(() => { if (said > 0) resultRef.current?.focus(); }, [said]);

  const label: Record<FieldKey, string> = { name: "Name", email: "E-mail", phone: "Phone", slackUserId: "Slack user id" };
  const set = (k: FieldKey, value: string) => setV((x) => ({ ...x, [k]: value }));
  const name = v.name.trim();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const local: Partial<Record<FieldKey, string>> = {};
    if (!name) local.name = "Enter a name (1 to 80 characters).";
    else if (name.length > 80) local.name = "Use at most 80 characters.";
    if (!v.email.trim() && !v.phone.trim() && !v.slackUserId.trim()) local.email = "Enter an e-mail, a phone number or a Slack user id.";
    if (Object.keys(local).length) { focusFirst.current = FIELDS.find((k) => local[k]) ?? null; setGeneral(null); setBad(local); return; }
    setBusy(true); setBad({}); setGeneral(null);
    const r = await callAction(() => addStaffContact({ name: v.name, email: v.email, phone: v.phone, slackUserId: v.slackUserId }));
    setBusy(false);
    if (!r.ok) {
      const fields = Array.isArray(r.details?.fields) ? (r.details!.fields as { field: string; message: string }[]) : [];
      const mine: Partial<Record<FieldKey, string>> = {};
      for (const f of fields) if ((FIELDS as string[]).includes(f.field) && !mine[f.field as FieldKey]) mine[f.field as FieldKey] = f.message || "This value is not valid.";
      // a Slack id that is taken is said beside the Slack field
      if (r.code === "ALREADY_EXISTS" && !mine.slackUserId) mine.slackUserId = "This Slack user is already a contact.";
      if (Object.keys(mine).length) { focusFirst.current = FIELDS.find((k) => mine[k]) ?? null; setBad(mine); return; }
      focusFirst.current = "alert";
      setGeneral(r.code === "INVALID_INPUT" ? r.message : errorLine(r, { what: "Adding staff" }));
      return;
    }
    setOpen(false);
    setV({ name: "", email: "", phone: "", slackUserId: "" });
    setResult(`${r.data.name} was added to MSP staff. Their channels are not verified yet: they show as Needs action until they are.`);
    setSaid((n) => n + 1);
    router.refresh();
    // the list is read again: the new row takes the focus when it arrives
    const newId = r.data.id;
    let tries = 0;
    const t = setInterval(() => {
      const row = document.querySelector<HTMLElement>(`[data-person="${CSS.escape(newId)}"]`);
      if (row) { row.focus(); clearInterval(t); } else if (++tries > 40) clearInterval(t);
    }, 100);
  }

  const why = `${id}-why`;
  return (
    <>
      <div className="pp-add">
        <button type="button" ref={toggle} className="btn pri" aria-expanded={canAdd ? open : undefined} aria-controls={canAdd ? `${id}-form` : undefined}
          aria-disabled={canAdd ? undefined : true} aria-describedby={canAdd ? undefined : why}
          onClick={() => { if (!canAdd) return; setOpen((o) => !o); setResult(""); }}>
          Add staff member
        </button>
        {canAdd ? null : <p className="pp-why" id={why}>{reason}</p>}
      </div>
      <div className="pp-result" role="status" tabIndex={-1} ref={resultRef} data-testid="pp-result" style={{ flexBasis: "100%" }}>
        {result ? <><span aria-hidden="true">✓</span><span>{result}</span></> : null}
      </div>
      {canAdd && open ? (
        <form className="pp-form" id={`${id}-form`} aria-label="Add staff member" noValidate onSubmit={(e) => { void submit(e); }} style={{ flexBasis: "100%" }}>
          {general ? <div className="pp-err" role="alert" tabIndex={-1} ref={alertRef} data-testid="pp-error">{general}</div> : null}
          {FIELDS.map((k) => (
            <div className="pp-f" key={k}>
              <label htmlFor={`${id}-${k}`}>{label[k]}{k === "name" ? "" : " (optional, one of the three is needed)"}</label>
              <input id={`${id}-${k}`} ref={(el) => { inputs.current[k] = el; }} className={`inp${bad[k] ? " bad" : ""}`} type={k === "email" ? "email" : "text"}
                inputMode={k === "phone" ? "tel" : k === "email" ? "email" : undefined} autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={k === "name" ? 100 : 254}
                value={v[k]} onChange={(e) => set(k, e.target.value)} aria-invalid={bad[k] ? true : undefined} aria-describedby={bad[k] ? `${id}-${k}-e` : undefined} />
              {bad[k] ? <p className="pp-bad" id={`${id}-${k}-e`}>{bad[k]}</p> : null}
            </div>
          ))}
          <p className="pp-hint">The e-mail, the number and the Slack id are shown masked afterwards. Every channel starts as not verified.</p>
          <div className="pp-acts">
            <button type="submit" className="btn pri" disabled={busy}>{busy ? "Adding…" : name ? `Add ${name} to MSP staff` : "Add to MSP staff"}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => { setOpen(false); setBad({}); setGeneral(null); setTimeout(() => toggle.current?.focus(), 0); }}>Cancel</button>
          </div>
        </form>
      ) : null}
    </>
  );
}
