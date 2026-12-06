"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Card, ConfirmDialog, EmptyState } from "@alarmops/design-system";
import { ScrollRegion } from "@/components/ScrollRegion";
import type { MspChannel } from "@/lib/api/types";
import { kstDateTime } from "@/lib/format";
import { callAction } from "@/lib/session-ended";
import { CHANNEL_ID_HINT, MAX_MSP_CHANNELS, channelErrorText, channelIdProblem, enableBlockedReason, testResultText } from "@/lib/msp-channels";
import { addMspChannel, sendMspChannelTest, updateMspChannel } from "./actions";
import "./integrations.css";

export interface MspChannelsProps {
  channels: MspChannel[];
  /** the list could not be read: the page says so and offers a retry */
  error?: string | null;
}

type Ask = { type: "enable" | "disable" | "edit"; channel: MspChannel };

/**
 * Settings › Integrations › MSP Slack channels (API-CONTRACT "구현 메모 #39 MSP 공용 채널"). A new channel is off and not verified; the order is
 * add → send a test message → enable. Until one is enabled the tick has no MSP destination. State is shown as shape + text, never colour alone.
 */
export function MspChannels({ channels, error }: MspChannelsProps) {
  const router = useRouter();
  const [result, setResult] = useState("");
  const resultRef = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState(0);
  const say = (text: string) => { setResult(text); setSaid((n) => n + 1); };
  // after the commit: the line is display:none while empty, and an element that is not shown cannot take the focus
  useEffect(() => { if (said > 0) resultRef.current?.focus(); }, [said]);

  // ---- add
  const [adding, setAdding] = useState(false);
  const addBtn = useRef<HTMLButtonElement>(null);
  const atCap = channels.length >= MAX_MSP_CHANNELS;

  // ---- test
  const [testing, setTesting] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, string>>({});
  async function sendTest(c: MspChannel) {
    if (testing) return;
    setTesting(c.id);
    const r = await callAction(() => sendMspChannelTest(c.id));
    setTesting(null);
    setTests((t) => ({ ...t, [c.id]: r.ok ? testResultText(r.data) : channelErrorText(r, { what: "Sending a test message" }) }));
    router.refresh();
  }

  // ---- enable / disable / change ID (a confirmation each)
  const [ask, setAsk] = useState<Ask | null>(null);
  const [idIn, setIdIn] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const errBox = useRef<HTMLDivElement>(null);
  useEffect(() => { if (err) { errBox.current?.focus({ preventScroll: true }); errBox.current?.scrollIntoView?.({ block: "nearest" }); } }, [err]);
  const begin = (type: Ask["type"], channel: MspChannel) => { setErr(null); setResult(""); setIdIn(channel.slackChannelId); setAsk({ type, channel }); };
  const close = () => { if (!busy) setAsk(null); };
  const target = ask?.channel;
  const idProblem = ask?.type === "edit" ? channelIdProblem(idIn) : null;
  const unchanged = ask?.type === "edit" && idIn.trim() === target?.slackChannelId;
  const othersEnabled = channels.some((c) => c.enabled && c.id !== target?.id);

  async function confirm() {
    if (!ask || busy) return;
    const { type, channel } = ask;
    setBusy(true); setErr(null);
    const next = idIn.trim();
    const r = await callAction(() => updateMspChannel(channel.id, type === "edit" ? { slackChannelId: next } : { enabled: type === "enable" }));
    setBusy(false);
    if (!r.ok) { setErr(channelErrorText(r, { what: "Changing a channel" })); return; }
    setAsk(null);
    say(type === "enable" ? `${channel.slackChannelId} is enabled. The MSP's alerts and the daily summary go to this channel from the next tick.`
      : type === "disable" ? `${channel.slackChannelId} is disabled. Nothing is sent to it any more.${othersEnabled ? "" : " No MSP channel is enabled now, so there is no MSP destination."}`
      : `The channel ID is now ${next}. The channel is off and not verified: send a test message, then enable it.`);
    router.refresh();
  }

  return (
    <>
      <div className="mc-bar">
        <p className="sm mut mc-count" data-testid="mc-count" style={{ margin: 0 }}>
          {error ? "The channels could not be loaded." : `${channels.length} of ${MAX_MSP_CHANNELS} MSP channels.`}
        </p>
        <button type="button" ref={addBtn} className="btn pri" data-testid="mc-add" aria-expanded={adding} aria-controls="mc-add-panel"
          aria-disabled={atCap ? "true" : undefined} aria-describedby={atCap ? "mc-cap" : undefined}
          onClick={() => { if (atCap) return; setAdding((a) => !a); setResult(""); }}>
          {adding ? "Close" : "Add channel"}
        </button>
      </div>
      {atCap ? <p className="mc-hint" id="mc-cap" data-testid="mc-cap">The limit of {MAX_MSP_CHANNELS} channels is reached, including the ones that are off. Change the ID of one you no longer use.</p> : null}

      <div className="mc-result" role="status" tabIndex={-1} ref={resultRef} data-testid="mc-result">
        {result ? <><span aria-hidden="true">✓</span><span>{result}</span></> : null}
      </div>

      {adding ? (
        <AddChannel
          onDone={(m) => { setAdding(false); say(m); router.refresh(); }}
          onCancel={() => { setAdding(false); setTimeout(() => addBtn.current?.focus(), 0); }} />
      ) : null}

      <Card title="MSP Slack channels">
        <p className="mc-hint" data-testid="mc-members-note">
          Everyone in these channels reads every MSP-level alert, so the channel&apos;s members must be staff admins and operators only. No customer users, no guests. Nothing is sent until a channel is enabled.
        </p>
        <p className="mc-hint" data-testid="mc-flow-note">
          Order: add the channel, send a test message, then enable it. A new channel is off, and until one is enabled there is no MSP destination for alerts.
        </p>
        {error ? (
          <div className="co-err" role="alert" data-testid="mc-error"><span>{error}</span> <Link className="btn sm" href="/settings/integrations">Try again</Link></div>
        ) : channels.length === 0 ? (
          <div data-testid="mc-empty"><EmptyState title="No MSP channel yet" detail="Add the shared Slack channel the MSP team reads. Nothing is sent to it until you send a test message and enable it." /></div>
        ) : (
          <ScrollRegion label="MSP Slack channels list" testIdPrefix="mc">
          <table className="mc-table" data-testid="mc-table">
            <thead><tr><th scope="col">Slack channel ID</th><th scope="col">State</th><th scope="col">Verification</th><th scope="col">Actions</th></tr></thead>
            <tbody>
              {channels.map((c) => {
                const why = enableBlockedReason(c);
                const whyId = `mc-why-${c.id}`;
                const busyTest = testing === c.id;
                return (
                  <tr key={c.id} data-testid="mc-row" data-channel={c.id} data-enabled={c.enabled ? "true" : "false"}>
                    <td className="mc-c-id"><span className="mc-id" data-testid="mc-id">{c.slackChannelId}</span></td>
                    <td data-label="State"><span className={`mc-st ${c.enabled ? "on" : "off"}`} data-testid="mc-state"><span aria-hidden="true">{c.enabled ? "●" : "○"}</span>{c.enabled ? "Enabled" : "Disabled"}</span></td>
                    <td data-label="Verification"><span className={`mc-ver ${c.verifiedAt ? "ok" : "no"}`} data-testid="mc-verified">{c.verifiedAt ? `Verified at ${kstDateTime(c.verifiedAt)}` : "Not verified"}</span></td>
                    <td className="mc-c-acts" data-label="Actions">
                      <div className="mc-acts" role="group" aria-label={`Actions for ${c.slackChannelId}`}>
                        <button type="button" className="btn" data-testid="mc-test" aria-busy={busyTest || undefined} aria-disabled={testing ? "true" : undefined} onClick={() => { void sendTest(c); }}>
                          {busyTest ? "Sending…" : "Send test message"}
                        </button>
                        {c.enabled
                          ? <button type="button" className="btn" data-testid="mc-disable" onClick={() => begin("disable", c)}>Disable…</button>
                          : <button type="button" className="btn" data-testid="mc-enable" aria-disabled={why ? "true" : undefined} aria-describedby={why ? whyId : undefined}
                              onClick={() => { if (!why) begin("enable", c); }}>Enable…</button>}
                        <button type="button" className="btn" data-testid="mc-edit" onClick={() => begin("edit", c)}>Change ID…</button>
                      </div>
                      {!c.enabled && why ? <p className="mc-note" id={whyId} data-testid="mc-why">{why}</p> : null}
                      <p className="mc-test-result" role="status" data-testid="mc-test-result">{tests[c.id] ?? ""}</p>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </ScrollRegion>
        )}
      </Card>

      <div className="mc-dlgwrap">
        <ConfirmDialog
          open={ask !== null}
          title={!target || !ask ? "" : ask.type === "enable" ? `Enable ${target.slackChannelId}?` : ask.type === "disable" ? `Disable ${target.slackChannelId}?` : `Change the channel ID of ${target.slackChannelId}`}
          confirmLabel={busy ? "Working…" : !target || !ask ? "" : ask.type === "enable" ? `Enable ${target.slackChannelId}` : ask.type === "disable" ? `Disable ${target.slackChannelId}` : "Change ID"}
          cancelLabel="Cancel" danger={ask?.type === "disable"} busy={busy}
          defaultFocus={ask?.type === "edit" ? "field" : "cancel"}
          confirmDisabled={ask?.type === "edit" && (Boolean(idProblem) || unchanged)}
          warning={ask?.type === "edit" ? "Changing the ID switches this channel off and clears its verification. Send a test message to the new channel, then enable it again."
            : ask?.type === "disable" && !othersEnabled ? "No other MSP channel is enabled. After this there is no MSP destination, and MSP alerts and the daily summary are not sent." : undefined}
          onConfirm={() => { void confirm(); }} onCancel={close}
        >
          {target && ask ? (
            <div data-testid="mc-dialog" data-ask={ask.type}>
              {ask.type === "enable" ? (
                <p style={{ marginTop: 0 }}>From the next tick, the MSP&apos;s alerts and the daily summary will start sending to <b>{target.slackChannelId}</b>. Everyone in that channel will read them: the members must be staff admins and operators only.</p>
              ) : null}
              {ask.type === "disable" ? (
                <p style={{ marginTop: 0 }}>Nothing will be sent to <b>{target.slackChannelId}</b> any more. The channel stays in the list, and you can enable it again.</p>
              ) : null}
              {ask.type === "edit" ? (
                <div className="mc-dlg-f">
                  <label htmlFor="mc-edit-in" className="mc-l">New Slack channel ID</label>
                  <input id="mc-edit-in" className={`inp${idProblem && idIn.trim() !== "" && !unchanged ? " bad" : ""}`} value={idIn} onChange={(e) => setIdIn(e.target.value)} data-testid="mc-edit-in"
                    autoComplete="off" spellCheck={false} aria-invalid={idProblem ? "true" : undefined} aria-describedby="mc-edit-hint" />
                  <p className="mc-hint" id="mc-edit-hint">{CHANNEL_ID_HINT}</p>
                  {idProblem ? <p className="mc-bad" data-testid="mc-edit-bad" role="status">{idProblem}</p> : null}
                </div>
              ) : null}
              {err ? <div className="co-err mc-err" role="alert" tabIndex={-1} ref={errBox} data-testid="mc-dialog-error">{err}</div> : null}
            </div>
          ) : null}
        </ConfirmDialog>
      </div>
    </>
  );
}

function AddChannel({ onDone, onCancel }: { onDone: (message: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inRef = useRef<HTMLInputElement>(null);
  const errBox = useRef<HTMLDivElement>(null);
  useEffect(() => { inRef.current?.focus(); }, []);
  useEffect(() => { if (err) errBox.current?.focus({ preventScroll: true }); }, [err]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const p = channelIdProblem(value);
    setProblem(p); setErr(null);
    if (p) { inRef.current?.focus(); return; }
    setBusy(true);
    const id = value.trim();
    const r = await callAction(() => addMspChannel(id));
    setBusy(false);
    if (!r.ok) { setErr(channelErrorText(r, { what: "Adding a channel" })); return; }
    onDone(`${id} was added. It is off and not verified: send a test message, then enable it.`);
  }

  return (
    <Card title="Add an MSP Slack channel">
      <form id="mc-add-panel" className="mc-form" onSubmit={(e) => { void submit(e); }} noValidate data-testid="mc-form">
        <div className="mc-f">
          <label htmlFor="mc-id-in" className="mc-l">Slack channel ID</label>
          <input id="mc-id-in" ref={inRef} className={`inp${problem ? " bad" : ""}`} value={value} onChange={(e) => { setValue(e.target.value); setProblem(null); }} data-testid="mc-id-in"
            autoComplete="off" spellCheck={false} placeholder="C0123ABCDEF" aria-invalid={problem ? "true" : undefined} aria-describedby={`mc-id-hint${problem ? " mc-id-bad" : ""}`} />
          <p className="mc-hint" id="mc-id-hint" data-testid="mc-id-hint">{CHANNEL_ID_HINT}</p>
          {problem ? <p className="mc-bad" id="mc-id-bad" data-testid="mc-id-bad" role="alert">{problem}</p> : null}
        </div>
        <p className="mc-next">The channel is added <b>off</b> and <b>not verified</b>. Invite the AlarmOps bot to it in Slack first (<code>/invite</code>), then send a test message and enable it.</p>
        {err ? <div className="co-err" role="alert" tabIndex={-1} ref={errBox} data-testid="mc-form-error">{err}</div> : null}
        <div className="mc-form-acts">
          <button type="submit" className="btn pri" data-testid="mc-submit" aria-disabled={busy ? "true" : undefined}>{busy ? "Adding…" : "Add channel"}</button>
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        </div>
      </form>
    </Card>
  );
}
