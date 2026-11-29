"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Card, clearSpot, ConfirmDialog, EmptyState } from "@alarmops/design-system";
import type { RotationCadence, RotationPreview, RotationShifts, RotationSummary, RotationUsage, RotationUsageStep, StaffSummary } from "@/lib/api/types";
import { hasRole, roleReason, useShell } from "@/components/ShellContext";
import { callAction } from "@/lib/session-ended";
import {
  DAY_NAMES, NAME_MAX, VERSION_CONFLICT_TEXT, WHAT, buildChange, customersText, draftKey, draftProblems, handoverText, hhmm, kstShort, parseHhmm, peopleText,
  rotationErrorText, saveLabel, type PreviewState, type RotationDraft,
} from "@/lib/rotations";
import { createRotation, deleteRotation, previewRotation, saveRotation } from "./actions";
import "./rotations.css";

export interface RotationsScreenProps {
  /** the shared (MSP) rotations and the customers' own ones */
  rotations: RotationSummary[];
  staff: StaffSummary[];
  /** of the selected shared rotation (`?r=`) */
  usage?: RotationUsage;
  shifts?: RotationShifts;
  /** every customer the user can see: the real id (not derived from the slug), the slug of /c/{slug} and the tree, and the name */
  customers?: { id: string; slug: string; name: string }[];
}

const COVER_WHY_ID = "rot-cover-why";
const stepWords = (steps: RotationUsageStep[]): string => {
  const own = steps.filter((s) => s.level === "CUSTOMER").map((s) => `step ${s.stepIndex}`);
  return [...own, ...(steps.some((s) => s.level !== "CUSTOMER") ? ["project or service override"] : [])].join(", ");
};

/** Pick staff from a select and add them to a list (the edit form and the create form). */
function AddStaff({ staff, taken, onAdd, selectId, testIds }: { staff: StaffSummary[]; taken: readonly string[]; onAdd: (id: string) => void; selectId: string; testIds: { select: string; add: string } }) {
  const [pick, setPick] = useState("");
  const free = staff.filter((s) => !taken.includes(s.contactId));
  return (
    <div className="rt-add">
      <label htmlFor={selectId} className="rt-l">Add staff</label>
      <select id={selectId} className="inp" value={pick} data-testid={testIds.select} onChange={(e) => setPick(e.target.value)}>
        <option value="">+ Add staff…</option>
        {free.map((s) => <option key={s.contactId} value={s.contactId}>{s.name}{s.title ? ` · ${s.title}` : ""}</option>)}
      </select>
      <button type="button" className="btn" data-testid={testIds.add} disabled={!pick} onClick={() => { if (pick) { onAdd(pick); setPick(""); } }}>Add</button>
    </div>
  );
}

export function RotationsScreen({ rotations, staff, usage, shifts, customers = [] }: RotationsScreenProps) {
  const router = useRouter();
  const shell = useShell();
  const admin = hasRole(shell.user, "ADMIN");
  const roleWhy = roleReason(shell.user, "ADMIN", WHAT);
  const msp = rotations.filter((r) => r.scope === "MSP");
  const selected = msp.find((r) => r.id === usage?.rotationId) ?? msp.find((r) => r.id === shifts?.rotationId) ?? msp[0] ?? null;
  const [creating, setCreating] = useState(false);
  const [result, setResult] = useState<{ text: string; order?: string[]; forId: string | null } | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState(0);
  const say = (text: string, forId: string | null, order?: string[]) => { setResult({ text, order, forId }); setSaid((n) => n + 1); };
  useEffect(() => { if (said > 0) resultRef.current?.focus(); }, [said]);
  const shown = result && (result.forId === null || result.forId === selected?.id) ? result : null;

  const treeCustomer = shell.sel?.customer;
  // ids and slugs are different things (a real customer id is not `cus_<slug>`): they are matched through the customers list, never derived
  const known = new Map<string, { id: string; slug: string; name: string }>();
  for (const c of usage?.customers ?? []) known.set(c.id, { id: c.id, slug: c.slug, name: c.name });
  for (const c of customers) known.set(c.id, c);
  const treeInfo = treeCustomer ? [...known.values()].find((c) => c.slug === treeCustomer) : undefined;
  const nameOfCustomer = (id: string): string => known.get(id)?.name ?? id;
  const customerRotations = rotations.filter((r) => r.scope === "CUSTOMER" && (!treeCustomer || (treeInfo !== undefined && r.customerId === treeInfo.id)));

  return (
    <>
      <p className="sm mut rt-intro">Shared MSP rotations. Many customers&rsquo; call orders name them, so a change reaches all of those customers at once.</p>
      <div className="rt-bar">
        {msp.length > 0 ? (
          <nav className="rt-seg" data-testid="rot-segment" aria-label="Shared rotations">
            {msp.map((r) => (
              <Link key={r.id} href={`/call-order/rotations?r=${encodeURIComponent(r.id)}`} aria-current={r.id === selected?.id ? "page" : undefined} onClick={() => { setResult(null); setCreating(false); }}>{r.name}</Link>
            ))}
          </nav>
        ) : null}
        {admin
          ? <button type="button" className="btn" onClick={() => { setCreating(true); setResult(null); }}>New shared rotation</button>
          : <p className="sm mut" data-testid="rot-why" role="note">{roleWhy} You can read every rotation.</p>}
      </div>

      <div className="rt-result" role="status" tabIndex={-1} ref={resultRef} data-testid="rot-result-live">
        {shown ? (
          <div data-testid="rot-result">
            <span aria-hidden="true">✓</span> <span>{shown.text}</span>
            {shown.order ? <p className="sm" style={{ margin: "4px 0 0" }}>New order: {shown.order.join(" → ")}</p> : null}
          </div>
        ) : null}
      </div>

      {creating && admin ? (
        <CreateForm staff={staff} onCancel={() => setCreating(false)}
          onDone={(r) => { setCreating(false); say(`Created “${r.name}” with ${peopleText(r.members.length)}. No call order uses it yet: choose it in a customer’s call order.`, null); router.push(`/call-order/rotations?r=${encodeURIComponent(r.id)}`); router.refresh(); }} />
      ) : null}

      {selected ? (
        <RotationPanel key={`${selected.id}:${selected.version}`} selected={selected} usage={usage} shifts={shifts} staff={staff} admin={admin} roleWhy={roleWhy}
          onSaved={(text, order) => say(text, selected.id, order)} onEditStart={() => setResult(null)}
          onDeleted={(text) => { say(text, null); router.push("/call-order/rotations"); router.refresh(); }} />
      ) : (
        <Card title="Order"><EmptyState title="No shared rotations yet" detail={admin ? "Create the first one with New shared rotation." : "An admin can create the first one."} /></Card>
      )}

      <Card title="Customer rotations" className="rt-card">
        <p className="sm mut" style={{ marginTop: 0 }}>A customer&rsquo;s own rotation covers only that customer. It is read-only here.</p>
        {customerRotations.length === 0 ? (
          <p className="sm" data-testid="rot-cust-none">{treeCustomer ? `No customer rotations for ${treeInfo?.name ?? treeCustomer}.` : "No customer rotations."}</p>
        ) : (
          <div role="table" aria-label="Customer rotations" className="rt-cust">
            <div role="rowgroup" className="rt-cust-head">
              <div role="row" className="rt-cust-r">
                <div role="columnheader">Name</div><div role="columnheader">Customer</div><div role="columnheader">Members</div><div role="columnheader">On shift now</div>
              </div>
            </div>
            <div role="rowgroup">
              {customerRotations.map((r) => (
                <div role="row" key={r.id} className="rt-cust-r">
                  <div className="rt-cust-card" data-testid="rot-cust-row" data-rotation={r.id}>
                    <div role="cell" className="rt-c-name"><b>{r.name}</b></div>
                    <div role="cell" data-label="Customer">{r.customerId ? nameOfCustomer(r.customerId) : "—"}</div>
                    <div role="cell" data-label="Members">
                      <ul className="rt-badges" aria-label={`People in ${r.name}`}>
                        {r.members.map((m) => (
                          <li key={m.contactId} data-badge="">{m.name}
                            {m.kind === "CUSTOMER" ? <span className="rt-tag">Customer</span> : null}
                            {m.role === "NOTIFY_ONLY" ? <span className="rt-tag"><span aria-hidden="true">○ </span>Notify only</span> : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div role="cell" data-label="On shift now">{r.onShift?.name ?? "—"}</div>
                    {r.customerId && known.get(r.customerId) ? <div role="cell" className="rt-c-edit"><Link className="rt-link" href={`/c/${encodeURIComponent(known.get(r.customerId)!.slug)}/call-order`}>Edit from the customer&rsquo;s call order</Link></div> : null}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>
    </>
  );
}

/** One shared rotation: the read areas, and, for an admin who pressed Edit, the editor. Made again for every new version, so a saved rotation starts from the new props. */
function RotationPanel({ selected, usage, shifts, staff, admin, roleWhy, onSaved, onEditStart, onDeleted }: {
  selected: RotationSummary; usage?: RotationUsage; shifts?: RotationShifts; staff: StaffSummary[]; admin: boolean; roleWhy: string;
  onSaved: (text: string, order: string[]) => void; onEditStart: () => void; onDeleted: (text: string) => void;
}) {
  const router = useRouter();
  const shell = useShell();
  const baseId = useId();
  const treeCustomer = shell.sel?.customer;

  // the version and the saved values are always the props': nothing is copied into state at mount
  const original: RotationDraft = { name: selected.name, members: selected.members.map((m) => m.contactId), handover: { ...selected.handover } };
  const names: Record<string, string> = {};
  for (const s of staff) names[s.contactId] = s.name;
  for (const m of selected.members) names[m.contactId] = m.name;

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<RotationDraft>(original);
  const [preview, setPreview] = useState<PreviewState>({ status: "idle" });
  const [nonce, setNonce] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [delConfirm, setDelConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ text: string; reload: boolean } | null>(null);
  const [inUse, setInUse] = useState<RotationUsage | null>(null);
  const errRef = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  useEffect(() => { if (err) errRef.current?.focus({ preventScroll: true }); }, [err]);

  // only the "Used by" note reads this: it is what the page saw. The affected list and N come from the preview.
  const live = (usage?.customers ?? []).filter((c) => c.status !== "TERMINATED");
  const change = buildChange(original, draft);
  const problems = draftProblems(draft);
  const key = draftKey(draft);

  // what the draft does to the customers, asked again 250 ms after the last change
  useEffect(() => {
    if (!editing || !admin) return;
    const c = buildChange(original, draft);
    if (!c || Object.keys(draftProblems(draft)).length > 0) {
      setPreview({ status: "idle" });
      // A draft that was changed and came back to what this page started from is "nothing changed" only if the rotation is still that
      // one. Ask the server once more (the same people, in the same order) so that someone else's save in the meantime is seen now,
      // not at the next Save.
      if (!c && touched.current && Object.keys(draftProblems(draft)).length === 0) {
        let gone = false;
        const t = setTimeout(async () => {
          const r = await callAction(() => previewRotation(selected.id, { members: original.members }));
          if (gone || !r.ok || r.data.version === selected.version) return;
          setPreview({ status: "error", key, message: VERSION_CONFLICT_TEXT });
          setErr({ text: VERSION_CONFLICT_TEXT, reload: true });
        }, 250);
        return () => { gone = true; clearTimeout(t); };
      }
      return;
    }
    setPreview({ status: "loading", key });
    let cancelled = false;
    const t = setTimeout(async () => {
      const r = await callAction(() => previewRotation(selected.id, c));
      if (cancelled) return;
      if (!r.ok) { setPreview({ status: "error", key, message: rotationErrorText(r) }); return; }
      // the rotation changed under us: this preview is of a newer version than the page we are editing from
      if (r.data.version !== selected.version) {
        setPreview({ status: "error", key, message: VERSION_CONFLICT_TEXT });
        setErr({ text: VERSION_CONFLICT_TEXT, reload: true });
        return;
      }
      setPreview({ status: "ready", key, preview: r.data });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, editing, selected.id, selected.version, nonce, admin]);

  const ready: RotationPreview | null = preview.status === "ready" && preview.key === key ? preview.preview : null;
  const gate = ((): { enabled: boolean; reason: string | null } => {
    if (!admin) return { enabled: false, reason: roleWhy };
    if (busy) return { enabled: false, reason: "Saving…" };
    if (!change) return { enabled: false, reason: "Nothing has changed yet." };
    const problem = problems.name ?? problems.members;
    if (problem) return { enabled: false, reason: problem };
    if (preview.status === "error") return { enabled: false, reason: "The effect could not be checked." };
    if (!ready) return { enabled: false, reason: "Checking what this change does…" };
    return { enabled: true, reason: null };
  })();

  const startEdit = () => { onEditStart(); touched.current = false; setDraft(original); setPreview({ status: "idle" }); setErr(null); setInUse(null); setEditing(true); };
  const stopEdit = () => { setEditing(false); setErr(null); setPreview({ status: "idle" }); setConfirm(false); };
  const edit = (d: RotationDraft) => { touched.current = true; setDraft(d); setErr(null); };
  const move = (i: number, by: -1 | 1) => {
    const m = [...draft.members];
    const j = i + by;
    if (j < 0 || j >= m.length) return;
    [m[i], m[j]] = [m[j]!, m[i]!];
    edit({ ...draft, members: m });
  };

  async function doSave() {
    if (!ready || !change || busy || !gate.enabled) return;
    setBusy(true); setErr(null);
    const r = await callAction(() => saveRotation(selected.id, change, selected.version, ready.previewHash));
    setBusy(false);
    setConfirm(false);
    if (!r.ok) {
      // nothing was saved: pressing Save and confirming again is a retry on purpose, not a double tap
      // (the same-spot guard would swallow that press at the dialog's button when it comes within its window)
      clearSpot();
      setErr({ text: rotationErrorText(r), reload: r.code === "VERSION_CONFLICT" });
      // a preview that no longer holds is asked again, by itself; the draft stays as it is
      if (r.code === "PREVIEW_STALE") setNonce((n) => n + 1);
      return;
    }
    setEditing(false); setPreview({ status: "idle" });
    onSaved(`Saved “${r.data.name}” for ${customersText(r.data.affected)}.`, r.data.members.map((m) => m.name));
    router.refresh();
  }

  async function doDelete() {
    if (busy) return;
    setBusy(true); setErr(null);
    const r = await callAction(() => deleteRotation(selected.id, selected.version));
    setBusy(false);
    setDelConfirm(false);
    if (!r.ok) {
      const u = r.details?.usage as RotationUsage | undefined;
      if (r.code === "IN_USE" && u && Array.isArray(u.customers)) setInUse(u);
      setErr({ text: rotationErrorText(r), reload: r.code === "VERSION_CONFLICT" });
      return;
    }
    onDeleted(`Deleted “${selected.name}”.`);
  }

  // who is reached, and how many, is what the server previewed (the same list the hash covers), not the usage read with the page
  const reached = ready?.customers ?? [];
  const nSave = ready?.totals.customers ?? reached.length;
  const saveText = ready ? saveLabel(nSave) : "Save rotation";
  const hoShown = editing ? draft.handover : selected.handover;
  const rows = (shifts?.rows ?? []).slice(0, selected.cadence === "DAILY" ? 8 : 4);
  const memberIds = editing ? draft.members : original.members;

  return (
    <>
      <Card title="Order" className="rt-card" data-testid="rot-order" data-version={selected.version} data-rotation={selected.id}
        actions={admin && !editing ? (
          <span className="rt-actions">
            <button type="button" className="btn" onClick={startEdit}>Edit members &amp; order</button>
            <button type="button" className="btn danger" data-testid="rot-delete" onClick={() => setDelConfirm(true)}>Delete</button>
          </span>
        ) : null}>
        <h3 className="rt-name">{editing ? draft.name.trim() || selected.name : selected.name}</h3>
        <p className="sm mut rt-meta">{selected.cadence === "DAILY" ? "Daily" : "Weekly"} · handover {handoverText(selected.cadence, hoShown)} · {peopleText(memberIds.length)}</p>

        {editing ? (
          <div className="rt-form">
            <div className="rt-f">
              <label htmlFor={`${baseId}-name`} className="rt-l">Name</label>
              <input id={`${baseId}-name`} className="inp" type="text" value={draft.name} maxLength={NAME_MAX + 20} autoComplete="off" data-testid="rot-name"
                onChange={(e) => edit({ ...draft, name: e.target.value })} aria-invalid={Boolean(problems.name)} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} />
              {problems.name ? <p className="rt-bad">{problems.name}</p> : null}
            </div>
            <div className="rt-f rt-ho">
              <div>
                <label htmlFor={`${baseId}-time`} className="rt-l">Handover time (KST)</label>
                <input id={`${baseId}-time`} className="inp" type="time" step={60} value={hhmm(draft.handover.minute)} data-testid="rot-time"
                  onChange={(e) => { const m = parseHhmm(e.target.value); if (m !== null) edit({ ...draft, handover: { ...draft.handover, minute: m } }); }} />
              </div>
              {selected.cadence === "WEEKLY" ? (
                <div>
                  <label htmlFor={`${baseId}-dow`} className="rt-l">Handover day</label>
                  <select id={`${baseId}-dow`} className="inp" value={draft.handover.dow ?? 0} data-testid="rot-dow" onChange={(e) => edit({ ...draft, handover: { ...draft.handover, dow: Number(e.target.value) } })}>
                    {DAY_NAMES.map((d, n) => <option key={d} value={n}>{d}</option>)}
                  </select>
                </div>
              ) : null}
            </div>
            <p className="sm mut" data-testid="rot-cadence">Cadence can&rsquo;t change. Create a new rotation instead.</p>
          </div>
        ) : null}

        <p className="sm mut rt-legend">1 = on shift now, 2 = next shift. The order goes around the list.</p>
        <ol className="rt-members" aria-label={`People in ${selected.name}, in order`}>
          {memberIds.map((id, i) => {
            const name = names[id] ?? id;
            const now = !editing && selected.onShift?.contactId === id;
            const next = !editing && selected.next === name && !now;
            return (
              <li key={id} data-testid="rot-member" data-contact={id}>
                <span className="rt-who">{name}</span>
                <span className="rt-note">
                  {now && selected.onShift ? <><span aria-hidden="true">● </span>On shift until {kstShort(selected.onShift.until)} KST</> : null}
                  {next ? <><span aria-hidden="true">▷ </span>Next</> : null}
                </span>
                {editing ? (
                  <span className="rt-mv">
                    <button type="button" className="btn" aria-label={`Move ${name} up`} disabled={i === 0 || busy} onClick={() => move(i, -1)}><span aria-hidden="true">↑</span></button>
                    <button type="button" className="btn" aria-label={`Move ${name} down`} disabled={i === memberIds.length - 1 || busy} onClick={() => move(i, 1)}><span aria-hidden="true">↓</span></button>
                    <button type="button" className="btn" aria-label={`Remove ${name} from this rotation`} disabled={busy} onClick={() => edit({ ...draft, members: draft.members.filter((m) => m !== id) })}><span aria-hidden="true">✕</span></button>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>
        {editing ? (
          <>
            {problems.members ? <p className="rt-bad">{problems.members}</p> : null}
            <AddStaff staff={staff} taken={draft.members} selectId={`${baseId}-add`} testIds={{ select: "rot-edit-add-select", add: "rot-edit-add" }} onAdd={(id) => edit({ ...draft, members: [...draft.members, id] })} />

            <div className="rt-preview" aria-live="polite" data-testid="rot-preview">
              {preview.status === "idle" ? <p className="sm mut">{change ? "Fix the problem above to see what this change does." : "Change the name, the people or the handover time to see what it does to each customer."}</p> : null}
              {preview.status === "loading" ? <p className="sm mut">Checking what this change does…</p> : null}
              {preview.status === "error" ? <p className="rt-bad">{preview.message} <button type="button" className="btn sm" onClick={() => setNonce((n) => n + 1)}>Check again</button></p> : null}
              {ready ? (
                <div data-testid="rot-affects">
                  <h3 className="rt-h">This change affects {customersText(ready.totals.customers)}</h3>
                  <ul className="rt-aff" data-testid="rot-affected">{ready.customers.map((c) => <li key={c.id}>{c.name}</li>)}</ul>
                  <p className="rt-next">Next shift: <b data-testid="rot-next-shift">{`${ready.nextShift.before ?? "—"} → ${ready.nextShift.after ?? "—"}`}</b></p>
                  <ol className="rt-rows">
                    {ready.rows.map((row, n) => {
                      const body = (
                        <>
                          <span className="rt-when">{kstShort(row.start)} – {kstShort(row.end)} KST</span>
                          <span className="rt-ba">{row.changed ? <>{row.before ?? "—"} → <b>{row.after ?? "—"}</b></> : <>{row.after ?? "—"} (no change)</>}</span>
                          {row.kept ? <span className="rt-tag"><span aria-hidden="true">◆ </span>Kept</span> : null}
                        </>
                      );
                      return <li key={`${row.start}-${n}`} data-testid="rot-preview-row">{n === 1 ? <div className="rt-row" data-testid="rot-next-shift-row">{body}</div> : <div className="rt-row">{body}</div>}</li>;
                    })}
                  </ol>
                  {ready.rows.some((r) => r.kept) ? <p className="sm mut">Shifts in progress or with a cover request stay as they are; change them with cover or swap.</p> : null}
                  <p className="sm mut">Steps that page everyone in Responders do not change.</p>
                </div>
              ) : null}
            </div>
          </>
        ) : null}

        {err ? (
          <div className="co-err rt-err" role="alert" tabIndex={-1} ref={errRef} data-testid="rot-error">
            <span>{err.text}</span>
            {err.reload ? <button type="button" className="btn" data-testid="rot-reload" onClick={() => { stopEdit(); router.refresh(); }}>Reload</button> : null}
          </div>
        ) : null}

        {inUse ? (
          <div className="rt-inuse" data-testid="rot-in-use">
            <h3 className="rt-h">Still used by {customersText(inUse.customers.length)}</h3>
            <ul>{inUse.customers.map((c) => <li key={c.id}><b>{c.name}</b> — {stepWords(c.steps)}</li>)}</ul>
            <p className="sm" style={{ margin: 0 }}>Remove it from these call orders first.</p>
          </div>
        ) : null}

        {editing ? (
          <div className="rt-acts">
            <button type="button" className="btn pri" data-testid="rot-save" disabled={!gate.enabled} aria-describedby={gate.reason ? `${baseId}-why` : undefined}
              onClick={() => { if (gate.enabled) { shell.clearToast(); setConfirm(true); } }}>{saveText}</button>
            <button type="button" className="btn" data-testid="rot-discard" onClick={stopEdit} disabled={busy}>Discard</button>
          </div>
        ) : null}
        {editing && gate.reason ? <p className="sm mut" id={`${baseId}-why`} data-testid="rot-save-why">{gate.reason}</p> : null}
      </Card>

      <Card title="Next shifts" className="rt-card">
        {rows.length === 0 ? <p className="sm mut">No shifts to show.</p> : (
          <ul className="rt-shifts" data-testid="rot-shifts">
            {rows.map((s, n) => (
              <li key={`${s.start}-${n}`} data-testid="rot-shift-row">
                <span className="rt-when">{kstShort(s.start)} – {kstShort(s.end)} KST</span>
                <span className="rt-sw"><b>{s.name ?? "Nobody"}</b>
                  {s.pinned ? <span className="rt-tag"><span aria-hidden="true">◆ </span>Kept as before</span> : null}
                  {s.leave ? <span className="rt-tag">for {s.leave.replacementName ?? "someone"} (leave)</span> : null}
                  {s.overrides.map((o) => <span key={`${o.contactId}-${o.startAt}`} className="rt-tag"><span aria-hidden="true">{o.status === "ACCEPTED" ? "✓ " : "… "}</span>{o.kind === "SWAP" ? "Swap" : "Cover"} {o.status === "ACCEPTED" ? "accepted" : "requested"}: {o.name}</span>)}
                </span>
                <span className="rt-btns">
                  <button type="button" className="btn" disabled aria-describedby={COVER_WHY_ID}>Cover or swap</button>
                  <button type="button" className="btn" disabled aria-describedby={COVER_WHY_ID}>Swap with me</button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="sm mut" id={COVER_WHY_ID} style={{ marginBottom: 0 }}>Cover and swap come in a later update.</p>
      </Card>

      <Card title="Used by" className="rt-card">
        {live.length > 0 ? <p className="sm mut" style={{ marginTop: 0 }} data-testid="rot-apply-all">Changes apply to all {live.length} {live.length === 1 ? "customer" : "customers"} below.</p> : null}
        {(usage?.customers ?? []).length === 0 ? <p className="sm mut" style={{ margin: 0 }}>No call order uses this rotation yet.</p> : (
          <ul className="rt-used">
            {(usage?.customers ?? []).map((c) => {
              const sel = treeCustomer !== undefined && treeCustomer === c.slug;
              return (
                <li key={c.id} data-testid="rot-used-row" data-status={c.status} data-selected={sel ? "true" : undefined} aria-current={sel ? "true" : undefined}>
                  <b>{c.name}</b>
                  {sel ? <span className="rt-tag"><span aria-hidden="true">● </span>Selected in the tree</span> : null}
                  {c.status !== "ACTIVE" ? <span className="rt-tag"><span aria-hidden="true">{c.status === "TERMINATED" ? "✕ " : "‖ "}</span>{c.status === "TERMINATED" ? "Terminated" : "Suspended"}</span> : null}
                  <span className="rt-steps">{stepWords(c.steps)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <div className="rt-dlgwrap">
        <ConfirmDialog
          open={confirm && Boolean(ready)}
          title={`${saveText}?`}
          confirmLabel={busy ? "Saving…" : saveText}
          cancelLabel="Cancel" busy={busy}
          onConfirm={() => { void doSave(); }} onCancel={() => { if (!busy) setConfirm(false); }}
        >
          {ready ? (
            <div data-testid="rot-dialog">
              <p style={{ marginTop: 0 }}>This change reaches {customersText(ready.totals.customers)} at once. It is saved for all of them together and written to the audit log.</p>
              {draft.name.trim() !== selected.name ? <p>Name: <s>{selected.name}</s> → <b>{draft.name.trim()}</b></p> : null}
              <p>Next shift: <b>{ready.nextShift.before ?? "—"} → {ready.nextShift.after ?? "—"}</b></p>
              <ul data-testid="rot-dialog-customers">{ready.customers.map((c) => <li key={c.id}>{c.name}</li>)}</ul>
              <p className="sm mut">The shift now and shifts with a cover request stay as they are.</p>
            </div>
          ) : null}
        </ConfirmDialog>
        <ConfirmDialog
          open={delConfirm}
          title={`Delete “${selected.name}”?`}
          confirmLabel={busy ? "Deleting…" : "Delete rotation"}
          cancelLabel="Cancel" danger busy={busy}
          onConfirm={() => { void doDelete(); }} onCancel={() => { if (!busy) setDelConfirm(false); }}
        >
          <p style={{ marginTop: 0 }}>The rotation and its cover requests are removed. If a call order still uses it, nothing is deleted and you see which ones.</p>
        </ConfirmDialog>
      </div>
    </>
  );
}

function CreateForm({ staff, onCancel, onDone }: { staff: StaffSummary[]; onCancel: () => void; onDone: (r: RotationSummary) => void }) {
  const baseId = useId();
  const [name, setName] = useState("");
  const [cadence, setCadence] = useState<RotationCadence>("DAILY");
  const [minute, setMinute] = useState(540);
  const [dow, setDow] = useState(1);
  const [members, setMembers] = useState<string[]>([]);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  // Esc leaves the form
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector('[data-testid="confirm-dialog"]')) onCancel(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);
  const nameOf = (id: string) => staff.find((s) => s.contactId === id)?.name ?? id;
  const p = draftProblems({ name, members });

  async function submit() {
    setTouched(true);
    if (p.name || p.members || busy) return;
    setBusy(true); setErr(null);
    const r = await callAction(() => createRotation({ scope: "MSP", name: name.trim(), cadence, handover: cadence === "WEEKLY" ? { minute, dow } : { minute }, members }));
    setBusy(false);
    if (!r.ok) { setErr(rotationErrorText(r, { what: "Creating a rotation" })); return; }
    onDone(r.data);
  }
  return (
    <Card title="New shared rotation" className="rt-card">
      <form className="rt-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate aria-label="New shared rotation" data-testid="rot-new">
        <div className="rt-f">
          <label htmlFor={`${baseId}-name`} className="rt-l">Name</label>
          <input id={`${baseId}-name`} ref={first} className="inp" type="text" value={name} maxLength={NAME_MAX + 20} autoComplete="off" data-testid="rot-new-name" onChange={(e) => setName(e.target.value)} aria-invalid={touched && Boolean(p.name)} />
          {touched && p.name ? <p className="rt-bad">{p.name}</p> : null}
        </div>
        <div className="rt-f rt-ho">
          <div>
            <label htmlFor={`${baseId}-cad`} className="rt-l">Cadence</label>
            <select id={`${baseId}-cad`} className="inp" value={cadence} onChange={(e) => setCadence(e.target.value as RotationCadence)}>
              <option value="DAILY">Daily</option><option value="WEEKLY">Weekly</option>
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-time`} className="rt-l">Handover time (KST)</label>
            <input id={`${baseId}-time`} className="inp" type="time" step={60} value={hhmm(minute)} onChange={(e) => { const m = parseHhmm(e.target.value); if (m !== null) setMinute(m); }} />
          </div>
          {cadence === "WEEKLY" ? (
            <div>
              <label htmlFor={`${baseId}-dow`} className="rt-l">Handover day</label>
              <select id={`${baseId}-dow`} className="inp" value={dow} onChange={(e) => setDow(Number(e.target.value))}>{DAY_NAMES.map((d, n) => <option key={d} value={n}>{d}</option>)}</select>
            </div>
          ) : null}
        </div>
        <div className="rt-f">
          <span className="rt-l">People, in order (the first is on shift now)</span>
          <ol className="rt-members" aria-label="People in the new rotation">
            {members.map((id) => (
              <li key={id} data-testid="rot-new-member"><span className="rt-who">{nameOf(id)}</span>
                <span className="rt-mv"><button type="button" className="btn" aria-label={`Remove ${nameOf(id)} from the new rotation`} onClick={() => setMembers(members.filter((m) => m !== id))}><span aria-hidden="true">✕</span></button></span>
              </li>
            ))}
            {members.length === 0 ? <li className="sm mut">Nobody yet.</li> : null}
          </ol>
          <AddStaff staff={staff} taken={members} selectId={`${baseId}-add`} testIds={{ select: "rot-add-select", add: "rot-add" }} onAdd={(id) => setMembers([...members, id])} />
          {touched && p.members ? <p className="rt-bad">{p.members}</p> : null}
        </div>
        <p className="sm mut">The cadence can&rsquo;t be changed later. No call order uses a new rotation yet, so there is nothing to preview.</p>
        {err ? <div className="co-err rt-err" role="alert" data-testid="rot-create-error">{err}</div> : null}
        <div className="rt-acts">
          <button type="submit" className="btn pri" data-testid="rot-create" disabled={busy}>{busy ? "Creating…" : "Create rotation"}</button>
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>Cancel</button>
        </div>
      </form>
    </Card>
  );
}
