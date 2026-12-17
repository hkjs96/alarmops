/**
 * Component level, Call order › Rotations › Next shifts: cover and swap requests (API-CONTRACT §8.3 `/rotations/{id}/overrides…`, the
 * D-41 exception of 11/27, docs/ui/screens/oncall-rotations.md). The expected values come from the contract and from the fixture's own
 * data below (who holds each part of a row, the request's `to`, the clock), not from what the screen prints.
 *
 * Assumed names (the screen is not written yet; the implementation follows these or the test is changed with the reason):
 * - ShellContext `user.contactId: string | null` (GET /me `contactId`, the person the login is linked to).
 * - `./actions` exports requestOverride(rotationId, body), acceptOverride(rotationId, overrideId), declineOverride(rotationId, overrideId, note?),
 *   each returning ActionResult. `body` = { kind, startAt, endAt, toContactId, swapStartAt?, swapEndAt?, reason? } (never `fromContactId`).
 * - Shifts rows as GET /rotations/{id}/shifts: `contactId`/`name` = the base holder, `holders[{contactId,name,start,end}]` = who is on
 *   in each part of the row, `leave.replacement{contactId,name}`, `overrides[{id,contactId,name,fromContactId,startAt,endAt,kind,status,
 *   expiresAt,side,toContactId,requester}]`. The page hands the screen the shifts of the next 62 days (the To person's shifts are read there).
 * - Test ids: rot-shift-row (a li), rot-row-why (the reason of the off buttons, inside the same li), rot-banner (data-override-id; Accept and
 *   Decline buttons inside), rot-banner-error, rot-req-form, rot-req-submit (aria-disabled when it cannot be sent), rot-req-error,
 *   rot-req-from (who is asked to give up the shift), rot-req-started, rot-req-expiry. Labels: Kind (values COVER|SWAP), To (value = contactId),
 *   When, Their shift, Reason. "Swap with me" opens the same form with Kind = Swap; a confirmation dialog may follow Send, Accept and Decline.
 * - An off request button is `aria-disabled="true"` (it stays in the tab order), never the `disabled` attribute.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Role, RotationSummary, StaffSummary } from "@/lib/api/types";

const A = vi.hoisted(() => ({ request: vi.fn(), accept: vi.fn(), decline: vi.fn(), preview: vi.fn(), refresh: vi.fn() }));
vi.mock("./actions", () => ({
  requestOverride: (...a: unknown[]) => A.request(...a), acceptOverride: (...a: unknown[]) => A.accept(...a), declineOverride: (...a: unknown[]) => A.decline(...a),
  previewRotation: (...a: unknown[]) => A.preview(...a), saveRotation: vi.fn(), createRotation: vi.fn(), deleteRotation: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: A.refresh, push: vi.fn() }), usePathname: () => "/call-order/rotations", useSearchParams: () => new URLSearchParams() }));

import { ShellContext, type ShellApi } from "@/components/ShellContext";
import { RotationsScreen } from "./RotationsScreen";

// ---- fixture: now = Tue Nov 10 2026 12:00 KST; the handover is 09:00 KST = 00:00Z ----
const NOW = "2026-11-10T03:00:00Z";
const HAEUN = "ct_haeun", JUNHO = "ct_junho", JIWOO = "ct_jiwoo", TAEMIN = "ct_taemin", DANA = "ct_dana", MINJAE = "ct_minjae";
const NAME: Record<string, string> = { [HAEUN]: "Haeun Kim", [JUNHO]: "Junho Park", [JIWOO]: "Jiwoo Han", [TAEMIN]: "Taemin Jung", [DANA]: "Dana Choi", [MINJAE]: "Minjae Lee" };
const STAFF: StaffSummary[] = Object.entries(NAME).map(([contactId, name]) => ({ contactId, name }));
const t = (day: number, hour = 0) => `2026-11-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00Z`;
const DAY3 = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MON3 = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Wed Nov 11 09:00": an instant in KST, written by the rule of the docs, not by the screen's helper */
const kst = (iso: string) => {
  const d = new Date(Date.parse(iso) + 9 * 3_600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${DAY3[d.getUTCDay()]} ${MON3[d.getUTCMonth()]} ${d.getUTCDate()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
};
const hold = (contactId: string, start: string, end: string) => ({ contactId, name: NAME[contactId]!, start, end });
const whole = (day: number, base: string) => [hold(base, t(day), t(day + 1))];

type Row = Record<string, unknown>;
function row(day: number, base: string, over: Row = {}): Row {
  return { start: t(day), end: t(day + 1), contactId: base, name: NAME[base], scheduled: { contactId: base, name: NAME[base] }, pinned: false, overrides: [], holders: whole(day, base), ...over };
}
interface OvOpts { id: string; status?: "PENDING" | "ACCEPTED"; kind?: "COVER" | "SWAP"; side?: "MAIN" | "SWAP"; requester: string | null; to: string; startAt: string; endAt: string; expiresAt?: string | null }
function ov(o: OvOpts): Row {
  const side = o.side ?? "MAIN";
  const holder = side === "MAIN" ? o.to : o.requester!;
  return {
    id: o.id, contactId: holder, name: NAME[holder], fromContactId: o.requester, startAt: o.startAt, endAt: o.endAt, kind: o.kind ?? "COVER", status: o.status ?? "PENDING",
    expiresAt: o.expiresAt === undefined ? t(11, 9) : o.expiresAt, side, toContactId: o.to, requester: o.requester ? { contactId: o.requester, name: NAME[o.requester] } : null,
  };
}
const ACC_PART = ov({ id: "ov_part", status: "ACCEPTED", requester: JUNHO, to: JIWOO, startAt: t(13, 9), endAt: t(13, 14), expiresAt: null });
const ACC_ME = ov({ id: "ov_eff", status: "ACCEPTED", requester: JUNHO, to: HAEUN, startAt: t(14, 9), endAt: t(14, 14), expiresAt: null });
const ACC_ALL = ov({ id: "ov_allb", status: "ACCEPTED", requester: HAEUN, to: JIWOO, startAt: t(15), endAt: t(16), expiresAt: null });
const P1 = ov({ id: "ov_p1", requester: JUNHO, to: JIWOO, startAt: t(12), endAt: t(13) }); // between two others
const P2 = ov({ id: "ov_p2", requester: JUNHO, to: HAEUN, startAt: t(12), endAt: t(13) }); // to haeun
const OLD = ov({ id: "ov_old", requester: null, to: JIWOO, startAt: t(12), endAt: t(13), expiresAt: null }); // an older row: no requester
const SW_MAIN = ov({ id: "ov_sw", kind: "SWAP", side: "MAIN", requester: JIWOO, to: JUNHO, startAt: t(13), endAt: t(14) });
const SW_SIDE = ov({ id: "ov_sw", kind: "SWAP", side: "SWAP", requester: JIWOO, to: JUNHO, startAt: t(12), endAt: t(13) });

/** 0 me (started), 1 me, 2 junho, 3 junho with jiwoo 18:00–23:00 accepted, 4 junho with me 18:00–23:00 accepted, 5 base me but jiwoo all day, 6 junho on leave, taemin in his place */
const baseRows = (extra: { [i: number]: Row[] } = {}): Row[] => {
  const rows: Row[] = [
    row(10, HAEUN),
    row(11, HAEUN),
    row(12, JUNHO),
    row(13, JUNHO, { overrides: [ACC_PART], holders: [hold(JUNHO, t(13), t(13, 9)), hold(JIWOO, t(13, 9), t(13, 14)), hold(JUNHO, t(13, 14), t(14))] }),
    row(14, JUNHO, { overrides: [ACC_ME], holders: [hold(JUNHO, t(14), t(14, 9)), hold(HAEUN, t(14, 9), t(14, 14)), hold(JUNHO, t(14, 14), t(15))] }),
    row(15, HAEUN, { overrides: [ACC_ALL], holders: whole(15, JIWOO) }),
    row(16, JUNHO, { leave: { startDate: "2026-11-16", endDate: "2026-11-16", replacement: { contactId: TAEMIN, name: NAME[TAEMIN] } }, holders: whole(16, TAEMIN) }),
  ];
  for (const [i, list] of Object.entries(extra)) rows[Number(i)] = { ...rows[Number(i)]!, overrides: [...(rows[Number(i)]!.overrides as Row[]), ...list] };
  return rows;
};

const NIGHT = {
  id: "rot_night", scope: "MSP", name: "MSP night desk", cadence: "DAILY", handover: { minute: 540 }, version: 4,
  members: [HAEUN, JUNHO, JIWOO].map((contactId) => ({ contactId, name: NAME[contactId] })),
  onShift: { contactId: HAEUN, name: NAME[HAEUN], until: t(11) }, next: NAME[JUNHO],
} as unknown as RotationSummary;
const USAGE = { rotationId: "rot_night", customers: [] };
const shiftsOf = (rows: Row[]) => ({ rotationId: "rot_night", version: 4, cadence: "DAILY", handover: { minute: 540 }, from: NOW, to: "2027-01-11T00:00:00Z", rows });

interface Mount { role?: Role; contactId?: string | null; rows?: Row[]; mspWide?: boolean }
function mount(o: Mount = {}) {
  const contactId = o.contactId === undefined ? HAEUN : o.contactId;
  const node = (rows: Row[]) => (
    <ShellContext.Provider value={{ user: { id: "u", name: "U", role: o.role ?? "OPERATOR", contactId, mspWide: o.mspWide ?? true }, sel: {}, toast: vi.fn(), clearToast: vi.fn(), setLeaveGuard: vi.fn(), requestLeave: (p: () => void) => p() } as unknown as ShellApi}>
      <RotationsScreen rotations={[NIGHT]} staff={STAFF} usage={USAGE as never} shifts={shiftsOf(rows) as never} />
    </ShellContext.Provider>
  );
  const r = render(node(o.rows ?? baseRows()));
  return { ...r, rerenderWith: (rows: Row[]) => r.rerender(node(rows)) };
}

const rowEls = () => screen.getAllByTestId("rot-shift-row");
const btn = (i: number, name: string) => within(rowEls()[i]!).queryByRole("button", { name });
const banners = () => screen.queryAllByTestId("rot-banner");
const bannerOf = (id: string) => banners().find((b) => b.getAttribute("data-override-id") === id)!;
const on = (b: HTMLElement) => !b.hasAttribute("disabled") && b.getAttribute("aria-disabled") !== "true";
const off = (b: HTMLElement) => b.getAttribute("aria-disabled") === "true";
const press = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };
/** presses, and confirms when a confirmation dialog comes up */
async function pressThrough(el: HTMLElement) {
  await press(el);
  const d = screen.queryByTestId("confirm-dialog");
  if (d) await press(d.querySelector('button[data-role="confirm"]')!);
}
const form = () => screen.getByTestId("rot-req-form");
const choose = (label: string | RegExp, value: string) => fireEvent.change(within(form()).getByLabelText(label), { target: { value } });
const send = () => pressThrough(screen.getByTestId("rot-req-submit"));
const OK = { ok: true, data: { id: "ov_new", status: "PENDING" } };
const fails = (code: string, message = "RAW SERVER WORDS", details?: Record<string, unknown>) => ({ ok: false, code, message, requestId: "", ...(details ? { details } : {}) });
const sent = () => A.request.mock.calls[0]![1] as Record<string, unknown>;
const same = (a: unknown, iso: string) => Date.parse(String(a)) === Date.parse(iso);

beforeEach(() => {
  for (const m of Object.values(A)) m.mockReset();
  Element.prototype.scrollIntoView = vi.fn();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => { vi.useRealTimers(); });

describe("which button a row has", () => {
  it("my shift: Cover or swap only; someone else's: Swap with me only; never both on a row", () => {
    mount();
    // 0, 1 mine; 4 has me 18:00–23:00 (an accepted cover); 2, 3, 5, 6 are not mine (5: the base was me, jiwoo has all of it; 6: taemin on leave cover)
    const mine = [0, 1, 4];
    rowEls().forEach((_, i) => {
      const cover = btn(i, "Cover or swap"), swap = btn(i, "Swap with me");
      if (mine.includes(i)) { expect(cover, `row ${i}`).not.toBeNull(); expect(swap, `row ${i}`).toBeNull(); }
      else { expect(cover, `row ${i}`).toBeNull(); expect(swap, `row ${i}`).not.toBeNull(); }
    });
    for (const i of [0, 1, 4]) expect(on(btn(i, "Cover or swap")!)).toBe(true);
    for (const i of [2, 3, 5, 6]) expect(on(btn(i, "Swap with me")!)).toBe(true);
  });

  it("the base holder is someone else but an accepted cover makes me the holder of 18:00–23:00: I see Cover or swap with that part as When", async () => {
    mount();
    expect(btn(4, "Swap with me")).toBeNull();
    await press(btn(4, "Cover or swap")!);
    const when = within(form()).getByLabelText("When") as HTMLSelectElement;
    const mineText = [...when.options].filter((o) => o.value !== "").map((o) => o.textContent);
    expect(mineText.some((x) => x!.includes(kst(t(14, 9))))).toBe(true);
    // the parts of junho are not offered: only a part where I am on
    expect(mineText.some((x) => x!.includes(kst(t(14))) && !x!.includes(kst(t(14, 9))))).toBe(false);
    choose("To", JIWOO);
    A.request.mockResolvedValue(OK);
    await send();
    expect(A.request).toHaveBeenCalledTimes(1);
    expect(A.request.mock.calls[0]![0]).toBe("rot_night");
    expect(same(sent().startAt, t(14, 9)) && same(sent().endAt, t(14, 14))).toBe(true);
    expect(sent()).toMatchObject({ kind: "COVER", toContactId: JIWOO });
  });

  it("the base holder is me but an accepted cover has jiwoo for all of it: no Cover or swap, and Swap with me asks jiwoo", async () => {
    mount();
    expect(btn(5, "Cover or swap")).toBeNull();
    await press(btn(5, "Swap with me")!);
    A.request.mockResolvedValue(OK);
    await send();
    expect(sent()).toMatchObject({ kind: "SWAP", toContactId: JIWOO });
    expect(same(sent().swapStartAt, t(15)) && same(sent().swapEndAt, t(16))).toBe(true);
  });

  it("a leave row (base junho, taemin in his place): Swap with me asks taemin, with taemin's holder part", async () => {
    mount();
    await press(btn(6, "Swap with me")!);
    A.request.mockResolvedValue(OK);
    await send();
    expect(A.request).toHaveBeenCalledTimes(1);
    const body = sent();
    expect(body.toContactId).toBe(TAEMIN);
    expect(body.toContactId).not.toBe(JUNHO);
    expect(same(body.swapStartAt, t(16)) && same(body.swapEndAt, t(17))).toBe(true);
    expect(body).not.toHaveProperty("fromContactId");
  });
});

describe("the request form of my shift", () => {
  it("Kind = Swap and a person: their shifts of the next 62 days are offered (Their shift) and the one picked goes out as swapStartAt/swapEndAt", async () => {
    mount();
    await press(btn(1, "Cover or swap")!);
    expect(within(form()).queryByLabelText("Their shift")).toBeNull();
    choose("Kind", "SWAP");
    choose("To", JUNHO);
    const their = within(form()).getByLabelText("Their shift") as HTMLSelectElement;
    const opts = [...their.options].filter((o) => o.value !== "");
    // junho's parts: Thu 12 whole, Fri 13 00:00–09:00 and 14:00–24:00, Sat 14 00:00–09:00 and 14:00–24:00 (from the fixture's holders)
    expect(opts.length).toBeGreaterThanOrEqual(5);
    expect(opts.some((o) => o.textContent!.includes(kst(t(12))))).toBe(true);
    const pick = opts.find((o) => o.textContent!.includes(kst(t(13, 14))))!;
    expect(pick).toBeTruthy();
    fireEvent.change(their, { target: { value: pick.value } });
    A.request.mockResolvedValue(OK);
    await send();
    expect(sent()).toMatchObject({ kind: "SWAP", toContactId: JUNHO });
    expect(same(sent().startAt, t(11)) && same(sent().endAt, t(12))).toBe(true);
    expect(same(sent().swapStartAt, t(13, 14)) && same(sent().swapEndAt, t(14))).toBe(true);
  });

  it("Kind = Swap, a person with 2+ shifts and none picked yet: Send is aria-disabled, says 'Choose their shift.', and pressing it sends nothing", async () => {
    mount();
    await press(btn(1, "Cover or swap")!);
    choose("Kind", "SWAP");
    choose("To", JUNHO);
    const their = within(form()).getByLabelText("Their shift") as HTMLSelectElement;
    expect([...their.options].filter((o) => o.value !== "").length).toBeGreaterThanOrEqual(2);
    expect(their.value).toBe("");
    const submit = screen.getByTestId("rot-req-submit");
    expect(off(submit)).toBe(true);
    expect(submit).not.toHaveAttribute("disabled");
    expect(form()).toHaveTextContent("Choose their shift.");
    await press(submit);
    expect(screen.queryByTestId("confirm-dialog")).toBeNull();
    expect(A.request).not.toHaveBeenCalled();
  });

  it("Kind = Swap, a person with exactly one shift: it is chosen for me and goes out as swapStartAt/swapEndAt", async () => {
    // taemin holds only row 6 (Mon 16 whole, standing in for junho's leave) in the fixture's holders
    mount();
    await press(btn(1, "Cover or swap")!);
    choose("Kind", "SWAP");
    choose("To", TAEMIN);
    const their = within(form()).getByLabelText("Their shift") as HTMLSelectElement;
    const opts = [...their.options].filter((o) => o.value !== "");
    expect(opts).toHaveLength(1);
    expect(their.value).toBe(opts[0]!.value);
    expect(form()).not.toHaveTextContent("Choose their shift.");
    expect(on(screen.getByTestId("rot-req-submit"))).toBe(true);
    A.request.mockResolvedValue(OK);
    await send();
    expect(A.request).toHaveBeenCalledTimes(1);
    expect(sent()).toMatchObject({ kind: "SWAP", toContactId: TAEMIN });
    expect(same(sent().startAt, t(11)) && same(sent().endAt, t(12))).toBe(true);
    expect(same(sent().swapStartAt, t(16)) && same(sent().swapEndAt, t(17))).toBe(true);
  });

  it("a person with no shift in the next 62 days: the send button is aria-disabled and says why; nothing is sent", async () => {
    mount();
    await press(btn(1, "Cover or swap")!);
    choose("Kind", "SWAP");
    choose("To", DANA);
    const submit = screen.getByTestId("rot-req-submit");
    expect(off(submit)).toBe(true);
    expect(form()).toHaveTextContent("Dana Choi has no shift in the next 62 days to swap with you.");
    await press(submit);
    expect(A.request).not.toHaveBeenCalled();
  });

  it("a cover needs no shift of theirs: the same person is fine for Cover", async () => {
    mount();
    await press(btn(1, "Cover or swap")!);
    choose("To", DANA);
    expect(on(screen.getByTestId("rot-req-submit"))).toBe(true);
    A.request.mockResolvedValue(OK);
    await send();
    expect(sent()).toMatchObject({ kind: "COVER", toContactId: DANA });
    expect(sent().swapStartAt).toBeUndefined();
  });

  it("the reason is in the form, with its line below it", async () => {
    mount();
    await press(btn(1, "Cover or swap")!);
    const reason = within(form()).getByLabelText("Reason");
    expect(form().contains(reason)).toBe(true);
    const note = within(form()).getByText("Shown to the person you ask.");
    expect(reason.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    choose("To", JUNHO);
    fireEvent.change(reason, { target: { value: "Dentist" } });
    A.request.mockResolvedValue(OK);
    await send();
    expect(sent().reason).toBe("Dentist");
  });
});

describe("how long a request lasts (the form says when it expires: min(limit, now + 48 h), contract 만료)", () => {
  const mineRow = (day: number, endDay = day + 1): Row => row(day, HAEUN, { end: t(endDay), holders: [hold(HAEUN, t(day), t(endDay))] });
  const now48 = new Date(Date.parse(NOW) + 48 * 3_600_000).toISOString();

  it("a shift that has already started, ending before now + 48 h: it says so and expires at the end of the shift", async () => {
    mount({ rows: [mineRow(10, 11), row(12, JUNHO)] });
    await press(btn(0, "Cover or swap")!);
    expect(within(form()).getByTestId("rot-req-started")).toHaveTextContent("This shift has already started");
    expect(within(form()).getByTestId("rot-req-expiry")).toHaveTextContent(`Expires ${kst(t(11))}`);
  });

  it("a shift that has already started, ending after now + 48 h: it expires at now + 48 h", async () => {
    mount({ rows: [mineRow(10, 14), row(14, JUNHO)] });
    await press(btn(0, "Cover or swap")!);
    expect(within(form()).getByTestId("rot-req-started")).toBeInTheDocument();
    expect(within(form()).getByTestId("rot-req-expiry")).toHaveTextContent(`Expires ${kst(now48)}`);
  });

  it("a shift that has not started: no 'already started', and it expires at its start when that is before now + 48 h", async () => {
    mount({ rows: [row(10, JUNHO), mineRow(11), row(12, JUNHO)] });
    await press(btn(1, "Cover or swap")!);
    expect(within(form()).queryByTestId("rot-req-started")).toBeNull();
    expect(within(form()).getByTestId("rot-req-expiry")).toHaveTextContent(`Expires ${kst(t(11))}`);
  });

  it("a shift that starts after now + 48 h: it expires at now + 48 h", async () => {
    mount({ rows: [row(10, JUNHO), mineRow(13), row(14, JUNHO)] });
    await press(btn(1, "Cover or swap")!);
    expect(within(form()).queryByTestId("rot-req-started")).toBeNull();
    expect(within(form()).getByTestId("rot-req-expiry")).toHaveTextContent(`Expires ${kst(now48)}`);
  });
});

describe("what a row shows", () => {
  it("a part-day accepted cover: the names of who is on, in order, and the accepted tag", () => {
    mount();
    expect(rowEls()[3]).toHaveTextContent("Junho Park · Jiwoo Han 18:00–23:00 · Junho Park");
    expect(rowEls()[3]).toHaveTextContent("✓ Cover accepted: Jiwoo Han");
  });
  it("a leave row says who stands in, not 'someone'", () => {
    mount();
    expect(rowEls()[6]).toHaveTextContent("for Taemin Jung (leave)");
    expect(rowEls()[6]).not.toHaveTextContent("for someone");
  });
  it("a swap shows in both of its rows, with one banner", () => {
    mount({ role: "ADMIN", rows: baseRows({ 3: [SW_MAIN], 2: [SW_SIDE] }) });
    expect(rowEls()[3]).toHaveTextContent(/Swap requested/);
    expect(rowEls()[2]).toHaveTextContent(/Swap requested/);
    expect(banners().filter((b) => b.getAttribute("data-override-id") === "ov_sw")).toHaveLength(1);
    expect(banners()).toHaveLength(1);
  });
  it("a cover that crosses the handover is in both of its rows with side MAIN: one banner and one Accept/Decline pair, for an ADMIN and for the person asked", () => {
    // the same request (same id, kind COVER, side MAIN) is listed under row 2 (Nov 12, junho) and row 3 (Nov 13, junho): 12 Nov 21:00 – 13 Nov 15:00 KST
    const CROSS = ov({ id: "ov_cross", kind: "COVER", side: "MAIN", requester: JUNHO, to: HAEUN, startAt: t(12, 12), endAt: t(13, 6) });
    for (const role of ["ADMIN", "OPERATOR"] as const) {
      const r = mount({ role, contactId: role === "ADMIN" ? null : HAEUN, rows: baseRows({ 2: [CROSS], 3: [CROSS] }) });
      const mine = banners().filter((b) => b.getAttribute("data-override-id") === "ov_cross");
      expect(mine, role).toHaveLength(1);
      expect(banners(), role).toHaveLength(1);
      expect(within(mine[0]!).getAllByRole("button", { name: "Accept" }), role).toHaveLength(1);
      expect(within(mine[0]!).getAllByRole("button", { name: "Decline" }), role).toHaveLength(1);
      expect(screen.queryAllByRole("button", { name: "Accept" }), role).toHaveLength(1);
      expect(screen.queryAllByRole("button", { name: "Decline" }), role).toHaveLength(1);
      r.unmount();
    }
  });
  it("the banner has the expiry in KST, or says there is none for an older request", () => {
    mount({ role: "ADMIN", rows: baseRows({ 2: [P1, OLD] }) });
    expect(bannerOf("ov_p1")).toHaveTextContent(`Expires ${kst(t(11, 9))}`);
    expect(bannerOf("ov_old")).toHaveTextContent("No expiry (older request)");
  });
  it("the old line about a later update is gone", () => {
    mount();
    expect(screen.queryByText(/Cover and swap come in a later update/)).toBeNull();
  });
});

describe("roles and why a button is off", () => {
  const offReasons = () => {
    const bs = screen.getAllByRole("button", { name: /^(Cover or swap|Swap with me)$/ });
    expect(bs.length).toBeGreaterThan(0);
    return bs;
  };

  it("VIEWER: the request buttons are aria-disabled with the role reason in the same row; they take focus; pressing sends nothing", async () => {
    mount({ role: "VIEWER" });
    for (const b of offReasons()) {
      expect(off(b)).toBe(true);
      expect(b).not.toHaveAttribute("disabled");
      expect(b.tabIndex).not.toBe(-1);
      b.focus();
      expect(document.activeElement).toBe(b);
      const id = b.getAttribute("aria-describedby");
      expect(id).toBeTruthy();
      const why = document.getElementById(id!)!;
      expect(why).toHaveAttribute("data-testid", "rot-row-why");
      expect(b.closest('[data-testid="rot-shift-row"]')!.contains(why)).toBe(true);
      expect(why.textContent).toMatch(/needs the Operator role\. You are signed in as Viewer\./);
      await press(b);
    }
    expect(A.request).not.toHaveBeenCalled();
    expect(screen.queryByTestId("rot-req-form")).toBeNull();
    expect(screen.queryByText(/Cover and swap come in a later update/)).toBeNull();
  });

  it("every off button has its reason inside its own row (li)", () => {
    mount({ role: "OPERATOR", contactId: null });
    const offOnes = offReasons().filter(off);
    expect(offOnes).toHaveLength(offReasons().length);
    for (const b of offOnes) {
      const li = b.closest('[data-testid="rot-shift-row"]')!;
      const id = b.getAttribute("aria-describedby");
      expect(id).toBeTruthy();
      expect(li.contains(document.getElementById(id!))).toBe(true);
    }
  });

  it("OPERATOR with no linked person: both request buttons are off, with the reason in the row, and there is no banner", () => {
    mount({ role: "OPERATOR", contactId: null, rows: baseRows({ 2: [P1, P2] }) });
    for (const b of offReasons()) {
      expect(off(b)).toBe(true);
      const why = document.getElementById(b.getAttribute("aria-describedby")!)!;
      expect(b.closest('[data-testid="rot-shift-row"]')!.contains(why)).toBe(true);
      expect(why.textContent).toMatch(/not linked to a person in People/);
    }
    expect(banners()).toHaveLength(0);
  });

  it("ADMIN with no linked person: Cover or swap on someone else's row is on and starts from the row's holder; Swap with me is off with the reason; every banner can be answered", async () => {
    mount({ role: "ADMIN", contactId: null, rows: baseRows({ 2: [P1, P2, OLD] }) });
    const cover = btn(2, "Cover or swap")!;
    expect(on(cover)).toBe(true);
    // there is no "mine": rows are asked from whoever holds them
    await press(cover);
    expect(within(form()).getByTestId("rot-req-from")).toHaveTextContent("Junho Park");
    choose("To", JIWOO);
    A.request.mockResolvedValue(OK);
    await send();
    expect(sent()).not.toHaveProperty("fromContactId");
    expect(sent().toContactId).toBe(JIWOO);
    expect(same(sent().startAt, t(12)) && same(sent().endAt, t(13))).toBe(true);
    // a swap needs "me": off, and the reason is the missing link
    const swaps = screen.getAllByRole("button", { name: "Swap with me" });
    for (const swap of swaps) {
      expect(off(swap)).toBe(true);
      expect(document.getElementById(swap.getAttribute("aria-describedby")!)!.textContent).toMatch(/not linked to a person in People/);
    }
    expect(banners()).toHaveLength(3);
    for (const b of banners()) {
      for (const name of ["Accept", "Decline"]) {
        const x = within(b).getByRole("button", { name });
        if (b.getAttribute("data-override-id") === "ov_old" && name === "Accept") continue; // an older row cannot be accepted (below)
        expect(on(x), `${b.getAttribute("data-override-id")} ${name}`).toBe(true);
      }
    }
  });

  it("ADMIN with a linked person: Accept and Decline on a request to someone else; the banner says who asked whom", () => {
    mount({ role: "ADMIN", rows: baseRows({ 2: [P1] }) });
    const b = bannerOf("ov_p1");
    expect(b).toHaveTextContent("Junho Park asked Jiwoo Han");
    expect(on(within(b).getByRole("button", { name: "Accept" }))).toBe(true);
    expect(on(within(b).getByRole("button", { name: "Decline" }))).toBe(true);
  });

  it("OPERATOR: Accept and Decline only on the request to me, none on other people's", () => {
    mount({ role: "OPERATOR", rows: baseRows({ 2: [P1, P2] }) });
    const accepts = screen.queryAllByRole("button", { name: "Accept" });
    const declines = screen.queryAllByRole("button", { name: "Decline" });
    expect(accepts).toHaveLength(1);
    expect(declines).toHaveLength(1);
    expect(bannerOf("ov_p2").contains(accepts[0]!)).toBe(true);
    expect(on(accepts[0]!) && on(declines[0]!)).toBe(true);
    expect(banners().some((b) => b.getAttribute("data-override-id") === "ov_p1" && within(b).queryByRole("button", { name: "Accept" }))).toBe(false);
  });

  it("VIEWER who is the person asked: Accept and Decline are off with the role reason in the same banner", async () => {
    mount({ role: "VIEWER", rows: baseRows({ 2: [P2] }) });
    const b = bannerOf("ov_p2");
    for (const name of ["Accept", "Decline"]) {
      const x = within(b).getByRole("button", { name });
      expect(off(x)).toBe(true);
      await press(x);
    }
    expect(b).toHaveTextContent(/needs the Operator role\. You are signed in as Viewer\./);
    expect(A.accept).not.toHaveBeenCalled();
    expect(A.decline).not.toHaveBeenCalled();
  });

  it("an older request (no requester): the line has no requester's name, Accept is off with why, Decline works and the banner goes", async () => {
    const m = mount({ role: "ADMIN", rows: baseRows({ 2: [OLD] }) });
    const b = bannerOf("ov_old");
    expect(b.textContent).toMatch(/^\s*A Cover request for/);
    for (const n of ["Haeun Kim", "Junho Park"]) expect(b.textContent).not.toContain(n);
    const accept = within(b).getByRole("button", { name: "Accept" });
    expect(off(accept)).toBe(true);
    expect(b).toHaveTextContent("cannot be accepted. Decline it and ask again.");
    await press(accept);
    expect(A.accept).not.toHaveBeenCalled();
    const decline = within(b).getByRole("button", { name: "Decline" });
    expect(on(decline)).toBe(true);
    A.decline.mockResolvedValue({ ok: true, data: { id: "ov_old", status: "DECLINED" } });
    await pressThrough(decline);
    expect(A.decline).toHaveBeenCalledTimes(1);
    expect(A.decline.mock.calls[0]!.slice(0, 2)).toEqual(["rot_night", "ov_old"]);
    expect(A.refresh).toHaveBeenCalled();
    // the page is read again: the request is no longer pending
    m.rerenderWith(baseRows());
    expect(banners()).toHaveLength(0);
  });

  it("an old server answer (no holders): every request button is off with 'not available right now', no banner, and no error screen", () => {
    const rows = baseRows({ 2: [P2] }).map((r) => { const o = { ...r }; delete o.holders; return o; });
    mount({ role: "OPERATOR", rows });
    for (const b of offReasons()) {
      expect(off(b)).toBe(true);
      const why = document.getElementById(b.getAttribute("aria-describedby")!)!;
      expect(b.closest('[data-testid="rot-shift-row"]')!.contains(why)).toBe(true);
      expect(why.textContent).toMatch(/not available right now/);
    }
    expect(banners()).toHaveLength(0);
    expect(screen.getByRole("heading", { name: "Next shifts" })).toBeInTheDocument();
    expect(screen.queryByText(/Could not load/i)).toBeNull();
  });
});

describe("what the server says back", () => {
  it("400 on swapStartAt: the Their shift input is aria-invalid with the field's message", async () => {
    mount();
    await press(btn(1, "Cover or swap")!);
    choose("Kind", "SWAP");
    choose("To", JUNHO);
    const their = within(form()).getByLabelText("Their shift") as HTMLSelectElement;
    fireEvent.change(their, { target: { value: [...their.options].find((o) => o.value !== "")!.value } });
    A.request.mockResolvedValue(fails("VALIDATION_FAILED", "Check the form.", { fields: [{ field: "swapStartAt", message: "Junho Park is not on shift for the whole of that range." }] }));
    await send();
    expect(within(form()).getByLabelText("Their shift")).toHaveAttribute("aria-invalid", "true");
    expect(form()).toHaveTextContent("Junho Park is not on shift for the whole of that range.");
  });

  it("accept: 400 on toContactId says the person can no longer be paged for this rotation", async () => {
    mount({ role: "ADMIN", rows: baseRows({ 2: [P1] }) });
    A.accept.mockResolvedValue(fails("VALIDATION_FAILED", "x", { fields: [{ field: "toContactId", message: "x" }] }));
    await pressThrough(within(bannerOf("ov_p1")).getByRole("button", { name: "Accept" }));
    expect(bannerOf("ov_p1")).toHaveTextContent("Jiwoo Han can no longer be paged for this rotation.");
  });

  const CASES: [string, string, Record<string, unknown> | undefined][] = [
    ["SHIFT_CHANGED", "SHIFT_CHANGED", { range: "PRIMARY" }],
    ["OVERRIDE_OVERLAP", "OVERRIDE_OVERLAP", { overrideId: "ov_other" }],
    ["NOT_PARTY", "NOT_PARTY", undefined],
    ["ROLE_REQUIRED", "ROLE_REQUIRED", { role: "OPERATOR" }],
    ["FORBIDDEN", "FORBIDDEN", undefined],
    ["BUSY", "BUSY", { retryAfterSec: 1 }],
  ];
  const stateOf = () => ({ banners: banners().map((b) => b.getAttribute("data-override-id")), tags: [...document.querySelectorAll(".rt-tag")].map((n) => n.textContent) });

  it("Accept refused: a different sentence per code, and the rows and banners stay as they were", async () => {
    const texts = new Map<string, string>();
    for (const [name, code, details] of CASES) {
      const { unmount } = mount({ role: "ADMIN", rows: baseRows({ 2: [P1] }) });
      const before = stateOf();
      A.accept.mockResolvedValue(fails(code, "RAW SERVER WORDS", details));
      await pressThrough(within(bannerOf("ov_p1")).getByRole("button", { name: "Accept" }));
      const err = within(bannerOf("ov_p1")).getByTestId("rot-banner-error");
      expect(err.textContent!.trim().length, name).toBeGreaterThan(10);
      texts.set(name, err.textContent!.trim());
      expect(stateOf(), name).toEqual(before);
      expect(on(within(bannerOf("ov_p1")).getByRole("button", { name: "Accept" })), name).toBe(true);
      unmount();
      A.accept.mockReset();
    }
    expect(new Set(texts.values()).size).toBe(CASES.length);
  });

  it("SHIFT_CHANGED has words for both ranges (the requester's shift and the other shift of a swap)", async () => {
    for (const range of ["PRIMARY", "SWAP"]) {
      const { unmount } = mount({ role: "ADMIN", rows: baseRows({ 2: [P1] }) });
      A.accept.mockResolvedValue(fails("SHIFT_CHANGED", "RAW SERVER WORDS", { range }));
      await pressThrough(within(bannerOf("ov_p1")).getByRole("button", { name: "Accept" }));
      expect(within(bannerOf("ov_p1")).getByTestId("rot-banner-error").textContent!.trim().length, range).toBeGreaterThan(10);
      unmount();
      A.accept.mockReset();
    }
  });

  it("Send refused: each code has its sentence in the form, and the form and rows stay", async () => {
    for (const [name, code, details] of [...CASES, ["SHIFT_CHANGED SWAP", "SHIFT_CHANGED", { range: "SWAP" }] as (typeof CASES)[number]]) {
      const { unmount } = mount({ rows: baseRows({ 2: [P2] }) });
      const before = stateOf();
      await press(btn(1, "Cover or swap")!);
      choose("To", JUNHO);
      A.request.mockResolvedValue(fails(code, "RAW SERVER WORDS", details));
      await send();
      expect(within(form()).getByTestId("rot-req-error").textContent!.trim().length, name).toBeGreaterThan(10);
      expect(stateOf(), name).toEqual(before);
      unmount();
      A.request.mockReset();
    }
  });

  it("OVERRIDE_NOT_PENDING: a different sentence for ACCEPTED, DECLINED, CANCELLED and EXPIRED; the request leaves the banners once the page is read again", async () => {
    const want: Record<string, RegExp> = { ACCEPTED: /accepted/i, DECLINED: /declined/i, CANCELLED: /cancel/i, EXPIRED: /expired/i };
    const texts: string[] = [];
    for (const status of ["ACCEPTED", "DECLINED", "CANCELLED", "EXPIRED"]) {
      const m = mount({ role: "ADMIN", rows: baseRows({ 2: [P1] }) });
      A.accept.mockResolvedValue(fails("OVERRIDE_NOT_PENDING", "RAW SERVER WORDS", { status }));
      await pressThrough(within(bannerOf("ov_p1")).getByRole("button", { name: "Accept" }));
      const text = within(bannerOf("ov_p1")).getByTestId("rot-banner-error").textContent!.trim();
      expect(text, status).toMatch(want[status]!);
      texts.push(text);
      expect(A.refresh, status).toHaveBeenCalled();
      m.rerenderWith(baseRows());
      expect(banners().some((b) => b.getAttribute("data-override-id") === "ov_p1"), status).toBe(false);
      m.unmount();
      A.accept.mockReset(); A.refresh.mockReset();
    }
    expect(new Set(texts).size).toBe(4);
  });

  it("Accept that worked: the page is read again", async () => {
    mount({ role: "OPERATOR", rows: baseRows({ 2: [P2] }) });
    A.accept.mockResolvedValue({ ok: true, data: { id: "ov_p2", status: "ACCEPTED" } });
    await pressThrough(within(bannerOf("ov_p2")).getByRole("button", { name: "Accept" }));
    expect(A.accept).toHaveBeenCalledTimes(1);
    expect(A.accept.mock.calls[0]!.slice(0, 2)).toEqual(["rot_night", "ov_p2"]);
    expect(A.refresh).toHaveBeenCalled();
  });
});

describe("the preview of an edit points to the right places", () => {
  it("names Cover or swap in Next shifts and People › Leave & replace; no link to a Leave page", async () => {
    A.preview.mockResolvedValue({
      ok: true,
      data: {
        rotationId: "rot_night", version: 4, handover: { minute: 540 }, anchorAt: t(10), previewHash: "a".repeat(64), pins: [],
        rows: [{ start: t(10), end: t(11), before: NAME[HAEUN], after: NAME[HAEUN], kept: true, changed: false }],
        nextShift: { before: NAME[JUNHO], after: NAME[JIWOO] }, customers: [], totals: { customers: 0, changedRows: 1, pins: 0 },
      },
    });
    const { container } = mount({ role: "ADMIN" });
    fireEvent.click(screen.getByRole("button", { name: "Edit members & order" }));
    fireEvent.click(screen.getByRole("button", { name: "Move Junho Park down" }));
    await act(async () => { await new Promise((r) => setTimeout(r, 320)); });
    expect(screen.getByTestId("rot-next-shift")).toBeInTheDocument();
    const text = document.body.textContent!;
    expect(text).toContain("Use Cover or swap on that shift in Next shifts");
    expect(text).toContain("People › Leave & replace");
    expect(text).not.toContain("change them with cover or swap.");
    expect(container.querySelectorAll("a[href*=leave]")).toHaveLength(0);
  });
});

describe("an ADMIN whose range is narrowed (GET /me mspWide=false) on an MSP rotation (#393: the server answers 403 FORBIDDEN to a request; to Accept/Decline unless asked)", () => {
  const NARROWED_WHY = /Accounts limited to some customers cannot change MSP-wide settings/;

  /** the one visible sentence above the list (and the banners) that every off button points to */
  const whyEl = () => {
    const all = screen.getAllByTestId("rot-narrowed-why");
    expect(all).toHaveLength(1);
    expect(all[0]!.textContent).toMatch(NARROWED_WHY);
    return all[0]!;
  };

  it("the reason is on the screen once in the list area: no row and no banner repeats it", () => {
    mount({ role: "ADMIN", contactId: HAEUN, mspWide: false, rows: baseRows({ 2: [P1, P2] }) });
    whyEl();
    expect(screen.queryAllByTestId("rot-row-why")).toHaveLength(0);
    const inList = [...screen.getByTestId("rot-shifts").querySelectorAll("*"), ...banners()].filter((e) => e.children.length === 0 && NARROWED_WHY.test(e.textContent ?? ""));
    expect(inList).toHaveLength(0);
    expect(screen.getAllByText(NARROWED_WHY).length).toBeLessThanOrEqual(2); // this one, and the tab line of the screen
  });

  it("Cover or swap and Swap with me are off on every row, each pointing (aria-describedby) to the one narrowed reason of the list, and pressing opens no form", async () => {
    mount({ role: "ADMIN", mspWide: false });
    const bs = screen.getAllByRole("button", { name: /^(Cover or swap|Swap with me)$/ });
    expect(bs.length).toBeGreaterThan(0);
    for (const b of bs) {
      expect(off(b)).toBe(true);
      expect(b).not.toHaveAttribute("disabled");
      expect(b.getAttribute("aria-describedby")).toBe(whyEl().id);
      await press(b);
    }
    expect(screen.queryByTestId("rot-req-form")).toBeNull();
    expect(A.request).not.toHaveBeenCalled();
  });

  it("a request asked of someone else: Accept and Decline are off with the narrowed reason; one asked of me is on and goes out", async () => {
    mount({ role: "ADMIN", contactId: HAEUN, mspWide: false, rows: baseRows({ 2: [P1, P2] }) });
    for (const name of ["Accept", "Decline"]) {
      const other = within(bannerOf("ov_p1")).getByRole("button", { name });
      expect(off(other), `${name} of ov_p1 (asked of jiwoo)`).toBe(true);
      expect(other.getAttribute("aria-describedby")).toBe(whyEl().id);
      expect(on(within(bannerOf("ov_p2")).getByRole("button", { name })), `${name} of ov_p2 (asked of me)`).toBe(true);
    }
    A.accept.mockResolvedValue({ ok: true, data: { id: "ov_p2", status: "ACCEPTED" } });
    await pressThrough(within(bannerOf("ov_p2")).getByRole("button", { name: "Accept" }));
    expect(A.accept).toHaveBeenCalledTimes(1);
    expect(A.accept.mock.calls[0]!.slice(0, 2)).toEqual(["rot_night", "ov_p2"]);
  });

  it("the same ADMIN with mspWide=true keeps every button on (the rule is the range, not the role)", () => {
    mount({ role: "ADMIN", contactId: HAEUN, mspWide: true, rows: baseRows({ 2: [P1, P2] }) });
    expect(on(btn(1, "Cover or swap")!)).toBe(true);
    expect(on(within(bannerOf("ov_p1")).getByRole("button", { name: "Accept" }))).toBe(true);
  });
});
