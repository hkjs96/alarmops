"use client";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Card, clearSpot, ConfirmDialog } from "@alarmops/design-system";
import type { OverrideRequestInput, RotationShiftRow, RotationShifts, RotationSummary, StaffSummary } from "@/lib/api/types";
import { useShell } from "@/components/ShellContext";
import { callAction } from "@/lib/session-ended";
import { kstShort } from "@/lib/rotations";
import {
  bannerText, expiryOf, expiryText, fieldMessages, kstClock, kstEndClock, overrideErrorText, partsOf, pendingFor, rangeText, rowActions,
  type ButtonState, type Part, type Pending, type RowActions,
} from "@/lib/overrides";
import { MSP_WIDE_NARROWED, narrowedAdmin } from "@/lib/msp-wide";
import { acceptOverride, declineOverride, requestOverride } from "./actions";

const optionText = (p: Part): string => `${rangeText(p.start, p.end)}${p.name ? ` · ${p.name}` : ""}`;
const iso = (ms: number): string => new Date(ms).toISOString();

/** "Junho Park" for one holder; "Junho Park · Jiwoo Han 18:00–23:00 · Junho Park" when the row changes hands. A stretch that is not the row's scheduled holder carries its hours (KST). */
function holdersText(row: RotationShiftRow): string {
  const hs = row.holders;
  if (!hs || hs.length === 0) return row.name ?? "Nobody";
  const names = (n: string | null) => n ?? "Nobody";
  if (hs.length === 1) return names(hs[0]!.name);
  return hs.map((h) => (h.contactId === row.contactId ? names(h.name) : `${names(h.name)} ${kstClock(h.start)}–${kstEndClock(h.start, h.end)}`)).join(" · ");
}
/** the row is not held the way it is scheduled */
const differsFromSchedule = (row: RotationShiftRow): boolean => Boolean(row.holders && (row.holders.length !== 1 || row.holders[0]!.contactId !== row.contactId));

type Mode = "cover" | "swap";

export function NextShifts({ rotation, shifts, staff, serverNow }: { rotation: RotationSummary; shifts?: RotationShifts; staff: StaffSummary[]; serverNow?: number }) {
  const router = useRouter();
  const shell = useShell();
  const me = shell.user;
  const base = useId();
  // serverNow is passed only in mock mode (dev/e2e), where the server clock is frozen: the screen then stays on it and does
  // not tick. On a real server it is undefined and the screen uses the browser clock, re-read every minute.
  const [nowMs, setNowMs] = useState(() => serverNow ?? Date.now());
  useEffect(() => {
    if (serverNow !== undefined) { setNowMs(serverNow); return; }
    setNowMs(Date.now());
    const t = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(t);
  }, [serverNow]);
  const allRows = shifts?.rows ?? [];
  const rows = allRows.slice(0, rotation.cadence === "DAILY" ? 8 : 4);
  const mine = partsOf(allRows, me.contactId, nowMs);
  const pending = pendingFor(allRows, me);

  /** a narrowed ADMIN: the one reason (shown once above the banners and the list) that every off button points to instead of repeating it */
  const narrowedWhyId = `${base}-narrowed`;
  const narrowedShown = narrowedAdmin(me) && (rows.some((r) => { const a = rowActions(r, me, nowMs, mine); return [a.cover, a.swap].some((b) => b.why === MSP_WIDE_NARROWED); })
    || pending.some((p) => [p.accept, p.decline].some((b) => b.why === MSP_WIDE_NARROWED)));

  const [open, setOpen] = useState<{ index: number; mode: Mode } | null>(null);
  const [notice, setNoticeText] = useState<string | null>(null);
  /** a refusal (nothing was changed) is shown as an error, without the success tick */
  const [noticeBad, setNoticeBad] = useState(false);
  /** the row whose form sent the request: its result shows in that row, where the form was. null = the top of the card (accept, decline) */
  const [noticeRow, setNoticeRow] = useState<number | null>(null);
  const setNotice = (text: string | null, bad = false, row: number | null = null) => { setNoticeText(text); setNoticeBad(bad && text !== null); setNoticeRow(text === null ? null : row); };
  const [ask, setAsk] = useState<{ id: string; action: "accept" | "decline" } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [bannerErr, setBannerErr] = useState<Record<string, string>>({});
  const noticeRef = useRef<HTMLDivElement>(null);
  const openers = useRef<Record<string, HTMLButtonElement | null>>({});
  useEffect(() => {
    const el = noticeRef.current;
    if (!notice || !el) return;
    el.focus({ preventScroll: true });
    // a result in a row far down the page must come into view
    if (noticeRow !== null) el.scrollIntoView?.({ block: "nearest" });
  }, [notice, noticeRow]);

  const closeForm = (restore = true) => {
    const was = open;
    setOpen(null);
    if (restore && was) setTimeout(() => openers.current[`${was.index}:${was.mode}`]?.focus(), 0);
  };
  const asked = pending.find((p) => p.id === ask?.id) ?? null;

  async function answer() {
    if (!ask || !asked || busy) return;
    setBusy(true);
    const r = await callAction(() => (ask.action === "accept" ? acceptOverride(rotation.id, ask.id) : declineOverride(rotation.id, ask.id, note.trim() || undefined)));
    setBusy(false);
    setAsk(null);
    setNote("");
    if (!r.ok) {
      // nothing was changed: pressing again is a retry on purpose, not a double tap
      clearSpot();
      const text = overrideErrorText(r, { action: ask.action, me, to: asked.to.name });
      setBannerErr((e) => ({ ...e, [asked.id]: text }));
      // a request that is not pending any more is read again, so it leaves the banners; its words stay in the notice
      if (r.code === "OVERRIDE_NOT_PENDING") { setNotice(text, true); router.refresh(); }
      return;
    }
    setBannerErr((e) => { const n = { ...e }; delete n[asked.id]; return n; });
    setNotice(ask.action === "accept" ? `Accepted. ${asked.to.name} is on shift for ${rangeText(asked.main.startAt, asked.main.endAt)}.` : "Declined. Nothing changes on the shifts.");
    router.refresh();
  }

  const noticeNode = (
    <div className={noticeBad ? "rt-notice bad" : "rt-notice"} role={noticeBad ? "alert" : "status"} tabIndex={-1} ref={noticeRef} data-testid="rot-notice">{notice ? (noticeBad ? notice : <><span aria-hidden="true">✓ </span>{notice}</>) : null}</div>
  );

  return (
    <>
      {noticeRow === null ? noticeNode : null}
      {narrowedShown ? <p className="sm mut" id={narrowedWhyId} data-testid="rot-narrowed-why">{MSP_WIDE_NARROWED}</p> : null}
      {pending.length > 0 ? (
        <div className="rt-banners" data-testid="rot-banners">
          {pending.map((p) => <Banner key={p.id} p={p} me={me} error={bannerErr[p.id]} narrowedWhyId={narrowedWhyId} onAsk={(action) => { setNote(""); setAsk({ id: p.id, action }); }} />)}
        </div>
      ) : null}

      <Card title="Next shifts" className="rt-card">
        <p className="sm mut" style={{ marginTop: 0 }}>Ask someone to cover a shift you hold, or offer to swap with theirs. Nothing changes until the person asked accepts.</p>
        {rows.length === 0 ? <p className="sm mut">No shifts to show.</p> : (
          <ul className="rt-shifts" data-testid="rot-shifts">
            {rows.map((s, n) => {
              const act = rowActions(s, me, nowMs, mine);
              const whyId = `${base}-why-${n}`;
              const reasons = [...new Set([act.cover, act.swap].flatMap((b) => (b.shown && !b.on && b.why && b.why !== MSP_WIDE_NARROWED ? [b.why] : [])))];
              const whyFor = (b: ButtonState) => (b.why === MSP_WIDE_NARROWED ? narrowedWhyId : whyId);
              const isOpen = open?.index === n;
              return (
                <li key={`${s.start}-${n}`} data-testid="rot-shift-row">
                  <span className="rt-when">{kstShort(s.start)} – {kstShort(s.end)} KST</span>
                  <span className="rt-sw"><b>{holdersText(s)}</b>
                    {differsFromSchedule(s) && s.name ? <span className="sm mut"> (scheduled: {s.name})</span> : null}
                    {s.pinned ? <span className="rt-tag"><span aria-hidden="true">◆ </span>Kept as before</span> : null}
                    {s.leave ? <>{" "}<span className="rt-tag">for {s.leave.replacement?.name ?? "someone"} (leave)</span></> : null}
                    {s.overrides.map((o) => <span key={`${o.id}-${o.side}`} className="rt-tag"><span aria-hidden="true">{o.status === "ACCEPTED" ? "✓ " : "… "}</span>{o.kind === "SWAP" ? "Swap" : "Cover"} {o.status === "ACCEPTED" ? "accepted" : "requested"}: {o.name}</span>)}
                  </span>
                  <span className="rt-btns">
                    {act.cover.shown ? <RowButton label="Cover or swap" state={act.cover} whyId={whyFor(act.cover)} refFn={(el) => { openers.current[`${n}:cover`] = el; }} onPress={() => { setNotice(null); setOpen({ index: n, mode: "cover" }); }} /> : null}
                    {act.swap.shown ? <RowButton label="Swap with me" state={act.swap} whyId={whyFor(act.swap)} refFn={(el) => { openers.current[`${n}:swap`] = el; }} onPress={() => { setNotice(null); setOpen({ index: n, mode: "swap" }); }} /> : null}
                  </span>
                  {reasons.length > 0 ? <p className="sm mut rt-why" id={whyId} data-testid="rot-row-why">{reasons.join(" ")}</p> : null}
                  {notice && noticeRow === n ? noticeNode : null}
                  {isOpen ? (
                    <RequestForm key={`${s.start}:${open!.mode}`} rotationId={rotation.id} row={s} act={act} mode={open!.mode} me={me} staff={staff} allRows={allRows} mine={mine} nowMs={nowMs}
                      onClose={() => closeForm()}
                      onSent={(text) => { closeForm(false); setNotice(text, false, n); router.refresh(); }} />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <ConfirmDialog
        open={ask !== null && asked !== null}
        title={ask?.action === "decline" ? "Decline this request?" : "Accept this request?"}
        confirmLabel={busy ? "Working…" : ask?.action === "decline" ? "Decline request" : "Accept request"}
        cancelLabel="Cancel" danger={ask?.action === "decline"} busy={busy} defaultFocus={ask?.action === "decline" ? "field" : "cancel"}
        onConfirm={() => { void answer(); }} onCancel={() => { if (!busy) { setAsk(null); setNote(""); } }}
      >
        {asked ? (
          <div data-testid="rot-answer-dialog">
            <p style={{ marginTop: 0 }}>{bannerText(asked, me)}</p>
            {ask?.action === "accept"
              ? <p>{asked.to.name} is on call for {rangeText(asked.main.startAt, asked.main.endAt)}, from the moment you accept. It is written to the audit log.</p>
              : (
                <div>
                  <label htmlFor={`${base}-note`} className="rt-l">Note (optional)</label>
                  <input id={`${base}-note`} className="inp" type="text" maxLength={500} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
                  <p className="sm mut" style={{ marginBottom: 0 }}>The shifts stay as they are.</p>
                </div>
              )}
          </div>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

/** A request button that is off stays in the tab order (aria-disabled), says nothing when pressed, and points to its reason in the row. */
function RowButton({ label, state, whyId, refFn, onPress }: { label: string; state: ButtonState; whyId: string; refFn: (el: HTMLButtonElement | null) => void; onPress: () => void }) {
  return (
    <button type="button" ref={refFn} className="btn" aria-disabled={state.on ? undefined : "true"}
      aria-describedby={state.on ? undefined : whyId} onClick={() => { if (state.on) onPress(); }}>{label}</button>
  );
}

function Banner({ p, me, error, narrowedWhyId, onAsk }: { narrowedWhyId: string; p: Pending; me: Parameters<typeof bannerText>[1]; error?: string; onAsk: (a: "accept" | "decline") => void }) {
  const id = useId();
  const whyId = `${id}-why`;
  const why = [p.accept, p.decline].find((b) => !b.on)?.why ?? null;
  const shared = why === MSP_WIDE_NARROWED;
  const btn = (label: "Accept" | "Decline", s: ButtonState, action: "accept" | "decline") => (
    <button type="button" className={`btn${action === "accept" ? " pri" : ""}`} aria-disabled={s.on ? undefined : "true"} aria-describedby={s.on ? undefined : shared ? narrowedWhyId : whyId} onClick={() => { if (s.on) onAsk(action); }}>{label}</button>
  );
  return (
    <section className="rt-banner" data-testid="rot-banner" data-override-id={p.id} aria-label={`Request for ${p.kind === "SWAP" ? "a swap" : "a cover"}`}>
      <p className="rt-banner-t">{bannerText(p, me)}</p>
      <p className="sm mut rt-banner-x">{expiryText(p.main)}</p>
      <div className="rt-banner-b">{btn("Accept", p.accept, "accept")}{btn("Decline", p.decline, "decline")}</div>
      {why && !shared ? <p className="sm mut" id={whyId}>{why}</p> : null}
      {error ? <p className="rt-bad" role="alert" data-testid="rot-banner-error">{error}</p> : null}
    </section>
  );
}

interface FormProps {
  rotationId: string; row: RotationShiftRow; act: RowActions; mode: Mode; me: Parameters<typeof rowActions>[1]; staff: StaffSummary[];
  allRows: readonly RotationShiftRow[]; mine: readonly Part[]; nowMs: number; onClose: () => void; onSent: (text: string) => void;
}

/** The request form of one row. Cover or swap: When (a part I hold; an admin: any part somebody holds), To, Kind, and for a swap Their shift. Swap with me: Their shift (the part of this row), Your shift. */
function RequestForm({ rotationId, act, mode, me, staff, allRows, mine, nowMs, onClose, onSent }: FormProps) {
  const base = useId();
  const swapMode = mode === "swap";
  const whenParts = swapMode ? act.swapParts : act.coverParts;
  const [kind, setKind] = useState<"COVER" | "SWAP">(swapMode ? "SWAP" : "COVER");
  const [when, setWhen] = useState("0");
  const [to, setTo] = useState("");
  const [their, setTheir] = useState("");
  const [yours, setYours] = useState("0");
  /** changing When changes who gives the shift up and which shifts can be swapped: the choices that depended on it start again */
  const changeWhen = (v: string) => {
    setWhen(v);
    setTheir("");
    setYours("0");
    const next = whenParts[Number(v)];
    if (!swapMode && next?.contactId && next.contactId === to) setTo("");
  };
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => { first.current?.focus({ preventScroll: false }); }, []);

  const whenPart = whenParts[Number(when)] ?? whenParts[0];
  const myPart = swapMode ? mine.filter((p) => !whenPart || !(p.start < whenPart.end && whenPart.start < p.end))[Number(yours)] : undefined;
  /** the person who gives the shift up: me, or for an admin the holder of the part */
  const fromId = swapMode ? me.contactId ?? null : whenPart?.contactId ?? null;
  const toId = swapMode ? whenPart?.contactId ?? "" : to;
  const toName = swapMode ? whenPart?.name ?? "" : staff.find((s) => s.contactId === to)?.name ?? "";
  const mineOptions = swapMode ? mine.filter((p) => !whenPart || !(p.start < whenPart.end && whenPart.start < p.end)) : [];
  /** SWAP with Cover or swap: the shifts of the person asked, from every row read (the next 62 days) */
  const theirOptions: Part[] = swapMode ? [] : kind === "SWAP" && to ? partsOf(allRows, to, nowMs).filter((p) => !whenPart || !(p.start < whenPart.end && whenPart.start < p.end)) : [];
  const theirPart = swapMode ? whenPart : their === "" ? (theirOptions.length === 1 ? theirOptions[0] : undefined) : theirOptions[Number(their)];
  const primary: Part | undefined = swapMode ? myPart : whenPart;
  const secondary: Part | undefined = kind === "SWAP" ? theirPart : undefined;

  const problem = ((): string | null => {
    if (!whenPart) return "There is nothing to ask for here.";
    if (swapMode) return myPart ? null : "You have no shift in the next 62 days to give in exchange.";
    if (!to) return "Choose who to ask.";
    if (kind === "SWAP") {
      if (theirOptions.length === 0) return `${toName} has no shift in the next 62 days to swap with you.`;
      if (!theirPart) return "Choose their shift.";
    }
    return null;
  })();

  const peopleToAsk = staff.filter((s) => s.contactId !== me.contactId && s.contactId !== fromId);
  const expiry = primary ? expiryOf(nowMs, secondary ? [primary, secondary] : [primary]) : null;
  const who = toName || "the person you ask";

  async function send() {
    if (problem || busy || !primary) return;
    const body: OverrideRequestInput = {
      kind: swapMode ? "SWAP" : kind, startAt: primary.start, endAt: primary.end, toContactId: toId,
      ...(secondary ? { swapStartAt: secondary.start, swapEndAt: secondary.end } : {}),
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    };
    setBusy(true); setErr(null); setFields({});
    const r = await callAction(() => requestOverride(rotationId, body));
    setBusy(false);
    if (!r.ok) {
      clearSpot();
      setFields(fieldMessages(r));
      setErr(overrideErrorText(r, { action: "request", me, to: toName }));
      return;
    }
    onSent(`${body.kind === "SWAP" ? "Swap" : "Cover"} requested: ${toName}. ${expiry ? `It expires ${kstShort(iso(Date.parse(r.data.expiresAt ?? iso(expiry))))} KST if nobody answers.` : ""}`.trim());
  }

  const bad = (...names: string[]) => names.some((n) => fields[n]);
  const msg = (...names: string[]) => names.map((n) => fields[n]).find(Boolean);
  const fieldNote = (id: string, ...names: string[]) => (bad(...names) ? <p className="rt-bad" id={id}>{msg(...names)}</p> : null);

  return (
    <form className="rt-req" data-testid="rot-req-form" aria-label={swapMode ? "Swap with me" : "Cover or swap"} noValidate
      onSubmit={(e) => { e.preventDefault(); void send(); }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      {!swapMode ? <p className="sm" style={{ margin: 0 }}>Shift of <b data-testid="rot-req-from">{whenPart?.name ?? "—"}{whenPart?.contactId && whenPart.contactId === me.contactId ? " (you)" : ""}</b></p> : null}
      <div className="rt-req-g">
        <div className="rt-f">
          <label htmlFor={`${base}-kind`} className="rt-l">Kind</label>
          <select id={`${base}-kind`} className="inp" value={kind} disabled={swapMode} onChange={(e) => { setKind(e.target.value === "SWAP" ? "SWAP" : "COVER"); setTheir(""); }}>
            <option value="COVER">Cover</option><option value="SWAP">Swap</option>
          </select>
        </div>
        <div className="rt-f">
          <label htmlFor={`${base}-when`} className="rt-l">{swapMode ? "Their shift" : "When"}</label>
          <select id={`${base}-when`} ref={first} className="inp" value={when} onChange={(e) => changeWhen(e.target.value)} aria-invalid={bad("startAt", "endAt", ...(swapMode ? ["swapStartAt", "toContactId"] : []))} aria-describedby={bad("startAt", "endAt") ? `${base}-when-e` : undefined}>
            {whenParts.map((p, i) => <option key={`${p.start}-${i}`} value={String(i)}>{optionText(p)}</option>)}
          </select>
          {fieldNote(`${base}-when-e`, "startAt", "endAt")}
        </div>
        {swapMode ? (
          <>
            <div className="rt-f">
              <span className="rt-l">To</span>
              <p className="rt-fixed" data-testid="rot-req-to">{toName || "—"}</p>
            </div>
            <div className="rt-f">
              <label htmlFor={`${base}-yours`} className="rt-l">Your shift</label>
              <select id={`${base}-yours`} className="inp" value={yours} onChange={(e) => setYours(e.target.value)} aria-invalid={bad("startAt")}>
                {mineOptions.map((p, i) => <option key={`${p.start}-${i}`} value={String(i)}>{optionText(p)}</option>)}
              </select>
            </div>
          </>
        ) : (
          <>
            <div className="rt-f">
              <label htmlFor={`${base}-to`} className="rt-l">To</label>
              <select id={`${base}-to`} className="inp" value={to} onChange={(e) => { setTo(e.target.value); setTheir(""); }} aria-invalid={bad("toContactId")} aria-describedby={bad("toContactId") ? `${base}-to-e` : undefined}>
                <option value="">Choose a person…</option>
                {peopleToAsk.map((s) => <option key={s.contactId} value={s.contactId}>{s.name}</option>)}
              </select>
              {fieldNote(`${base}-to-e`, "toContactId")}
            </div>
            {kind === "SWAP" && to ? (
              <div className="rt-f">
                <label htmlFor={`${base}-their`} className="rt-l">Their shift</label>
                <select id={`${base}-their`} className="inp" value={theirOptions.length === 1 && their === "" ? "0" : their} onChange={(e) => setTheir(e.target.value)} aria-invalid={bad("swapStartAt", "swapEndAt")} aria-describedby={bad("swapStartAt", "swapEndAt") ? `${base}-their-e` : undefined}>
                  <option value="">Choose their shift…</option>
                  {theirOptions.map((p, i) => <option key={`${p.start}-${i}`} value={String(i)}>{optionText(p)}</option>)}
                </select>
                {fieldNote(`${base}-their-e`, "swapStartAt", "swapEndAt")}
              </div>
            ) : null}
          </>
        )}
      </div>
      <div className="rt-f">
        <label htmlFor={`${base}-reason`} className="rt-l">Reason</label>
        <input id={`${base}-reason`} className="inp" type="text" placeholder="Optional" maxLength={500} autoComplete="off" value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={bad("reason")} aria-describedby={`${base}-reason-n`} />
        <p className="sm mut" id={`${base}-reason-n`} style={{ margin: "4px 0 0" }}>Shown to the person you ask.</p>
        {fieldNote(`${base}-reason-e`, "reason")}
      </div>
      {primary?.started ? <p className="sm" data-testid="rot-req-started">This shift has already started. If {who} accepts, they take over from that moment until {kstShort(primary.end)} KST.</p> : null}
      {expiry !== null ? <p className="sm mut" data-testid="rot-req-expiry">Expires {kstShort(iso(expiry))} KST if nobody answers.</p> : null}
      {err ? <p className="rt-bad" role="alert" data-testid="rot-req-error">{err}</p> : null}
      {problem ? <p className="sm mut" id={`${base}-why`} data-testid="rot-req-why">{problem}</p> : null}
      <div className="rt-acts">
        <button type="submit" className="btn pri" data-testid="rot-req-submit" aria-disabled={problem || busy ? "true" : undefined} aria-describedby={problem ? `${base}-why` : undefined}
          onClick={(e) => { if (problem || busy) e.preventDefault(); }}>{busy ? "Sending…" : "Send request"}</button>
        <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}
