/**
 * e2e-only fixture variants of the mock. `E2E_FIXTURE=blocked-saves` (set by playwright.config.ts for its own second server, never by
 * the default one) adds what the default data cannot reach from the screen: a template change that the server refuses.
 * Rill Works (applyRotationWritesFixture): three shared rotations for Call order › Rotations, which a customer's call order names so that
 * they can be saved and refused. "Stale desk": after its first preview a request for cover comes in on its next shift (PREVIEW_STALE).
 * "Busy desk": its first two saves are 503 BUSY. "Spare desk" (rot_e2e_spare): nobody uses it, so it can be deleted.
 * The default fixture is not touched, so its numbers (digest, counts, lists) stay as they are.
 *
 * Quill Labs (`/c/quill/call-order`): everyone is paged at once. Its Responders are the "Verified desk" template (Haeun Kim, all
 * channels verified) plus Pending Staff, added directly, who has verified nothing.
 *  - Detach "Verified desk": nobody verified is left, and the customer was reachable before -> 409 WOULD_BE_UNREACHABLE.
 *  - Switch to "Desk with leavers" (Haeun Kim + two deactivated staff): saves, and tells who was skipped. Changes the customer: run it last.
 *  - Switch to "Wide bench" (21 verified people): "everyone" would be 22 people -> 422 RESPONDER_LIMIT_EXCEEDED (D-38).
 */
import type { FxCustomer } from "./scope-fixtures";
import type { PagingStep, RotationSummary } from "../types";
import type { Override } from "@alarmops/core";
import type { FxContact, FxPaging } from "./paging-fixtures";
import { planSteps } from "../../call-order/model";

export const BLOCKED_SAVES = "blocked-saves";
export const WIDE_BENCH_SIZE = 21;

export function fixtureVariant(): string | null {
  return process.env.E2E_FIXTURE === BLOCKED_SAVES ? BLOCKED_SAVES : null;
}

const VERIFIED = { SLACK: "VERIFIED", EMAIL: "VERIFIED", SMS: "VERIFIED", VOICE: "VERIFIED" } as const;
const UNVERIFIED = { SLACK: "UNVERIFIED", EMAIL: "UNVERIFIED", SMS: "UNVERIFIED", VOICE: "UNVERIFIED" } as const;

export function applyBlockedSavesFixture(customers: FxCustomer[], paging: FxPaging): void {
  const id = "cus_quill";
  customers.push({ id, slug: "quill", name: "Quill Labs", mine: false, callHealth: "OK", projects: [{ id: "prj_quill_main", slug: "main", name: "Main", ownSteps: false, services: [{ id: "svc_quill_main_web", slug: "web", name: "Web", ownSteps: false }] }] });
  const staff = (cid: string, name: string, channels: FxContact["channels"]): void => { paging.contacts[cid] = { id: cid, kind: "STAFF", name, title: "Cloud engineer", channels: { ...channels } }; };
  staff("ct_pending", "Pending Staff", UNVERIFIED);
  const wide: string[] = [];
  for (let n = 1; n <= WIDE_BENCH_SIZE; n++) {
    const cid = `ct_wide_${String(n).padStart(2, "0")}`;
    staff(cid, `Bench Person ${String(n).padStart(2, "0")}`, VERIFIED);
    wide.push(cid);
  }
  paging.templates.quill_ok = { name: "Verified desk", members: ["ct_haeun"], version: 1, updatedAt: "2026-11-04T05:00:00Z", updatedByName: "Junho Park" };
  paging.templates.quill_wide = { name: "Wide bench", members: wide, version: 1, updatedAt: "2026-11-04T05:00:00Z", updatedByName: "Junho Park" };
  // two deactivated staff in a template: switching to it skips them (11/27)
  for (const [cid, name] of [["ct_gone_b", "Birch Inactive"], ["ct_gone_a", "Alder Inactive"]] as const) { staff(cid, name, VERIFIED); paging.contacts[cid]!.active = false; }
  paging.templates.quill_leavers = { name: "Desk with leavers", members: ["ct_haeun", "ct_gone_b", "ct_gone_a"], version: 1, updatedAt: "2026-11-04T05:00:00Z", updatedByName: "Junho Park" };
  paging.byCustomer[id] = {
    templateId: "quill_ok", staff: ["ct_pending"], people: [],
    config: { id: `pc_${id}`, scopeType: "CUSTOMER", scopeId: id, style: "ALL_AT_ONCE", plan: "STANDARD", repeatCount: 1, steps: planSteps("STANDARD", { targetType: "ALL_RESPONDERS" }), version: 1, updatedByName: null, updatedAt: null },
    overrides: [], configVersion: 1, respondersVersion: 1, removedPeople: {}, slackChannel: "NOT_SET", extraProblems: [],
  };
}

/**
 * E2E_FIXTURE=blocked-saves, for Call order › Rotations. Rill Works pages the desks below in turn (Spare desk is used by nobody).
 * Run after applyBlockedSavesFixture; it does not touch Quill Labs. The first member of each desk is on shift now.
 */
export function applyRotationWritesFixture(customers: FxCustomer[], paging: FxPaging): void {
  const id = "cus_rill";
  customers.push({ id, slug: "rill", name: "Rill Works", mine: false, callHealth: "OK", projects: [{ id: "prj_rill_main", slug: "main", name: "Main", ownSteps: false, services: [{ id: "svc_rill_main_web", slug: "web", name: "Web", ownSteps: false }] }] });
  const desk = (rid: string, name: string, ids: string[]): void => {
    const m = ids.map((c) => ({ contactId: c, name: paging.contacts[c]!.name }));
    const first = paging.contacts[ids[0]!]!;
    const rotation: RotationSummary = {
      id: rid, scope: "MSP", name, cadence: "DAILY", handover: { minute: 540 }, version: 1, members: m,
      onShift: { contactId: first.id, name: first.name, until: "2026-11-09T00:00:00Z", channels: first.channels }, next: m[1]?.name ?? m[0]!.name,
    };
    paging.rotations.push(rotation);
  };
  desk("rot_e2e_stale", "Stale desk", ["ct_haeun", "ct_junho", "ct_jiwoo"]);
  desk("rot_e2e_busy", "Busy desk", ["ct_taemin", "ct_eunji", "ct_minjae"]);
  desk("rot_e2e_spare", "Spare desk", ["ct_haeun"]);
  paging.rotationHooks.rot_e2e_stale = { afterFirstPreview: { contactId: "ct_minjae", kind: "COVER", status: "PENDING" } };
  paging.rotationHooks.rot_e2e_busy = { busyWrites: 2 };
  const step = (atMin: number, target: string): PagingStep => (target === "ALL" ? { atMin, targetType: "ALL_RESPONDERS", channels: ["VOICE"] } : { atMin, targetType: "ROTATION", targetId: target, channels: ["VOICE"] });
  paging.byCustomer[id] = {
    templateId: null, staff: ["ct_haeun"], people: [],
    config: { id: `pc_${id}`, scopeType: "CUSTOMER", scopeId: id, style: "CUSTOM", plan: "STANDARD", repeatCount: 1, steps: [step(0, "rot_e2e_stale"), step(5, "rot_e2e_busy"), step(10, "ALL")], version: 1, updatedByName: null, updatedAt: null },
    overrides: [], configVersion: 1, respondersVersion: 1, removedPeople: {}, slackChannel: "NOT_SET", extraProblems: [],
  };
}

/**
 * E2E_FIXTURE=blocked-saves, for Call order › Rotations › Next shifts › cover and swap (issue #185). Run after applyRotationWritesFixture.
 * Open a desk with `/call-order/rotations?r=<id>`; sign in as `operator` (Minjae Lee, ct_minjae), `admin` (Haeun Kim) or `viewer` (Sora Yoon).
 * Every desk is DAILY with Haeun Kim, Minjae Lee, Sora Yoon in turn from Sun Nov 8 (the mock clock is Nov 8 18:16 UTC), so Minjae holds Nov 9, Nov 12, Nov 15 …
 * (09:00 KST on) and Haeun asks him to cover her shift of Wed Nov 11 (PENDING). A forced refusal is answered by the mock API itself (client retry and
 * the console's safeDetails included). `BUSY` and `NOT_PENDING` happen once (or N times), then the desk works again: run each scenario on a fresh server.
 *
 *  rot_e2e_ov_main        no hook. Besides Haeun's request: an older request without a requester (Nov 14, Accept is off, Decline works), Dohyun Kang's accepted
 *                         part cover of Sora's Nov 10 from 18:00 to 23:00 KST, and Sora's leave on Nov 13 with Dohyun Kang as the replacement.
 *  rot_e2e_ov_changed     answer 409 SHIFT_CHANGED (PRIMARY) to an accept
 *  rot_e2e_ov_changed_sw  answer 409 SHIFT_CHANGED (SWAP) to an accept (the request is a swap: Nov 11 for Minjae's Nov 12)
 *  rot_e2e_ov_overlap     409 OVERRIDE_OVERLAP to a request and an accept
 *  rot_e2e_ov_busy        503 BUSY twice: the retry fails too ("The rotation is busy…"), the next press works
 *  rot_e2e_ov_forbidden   403 FORBIDDEN to every write
 *  rot_e2e_ov_notparty    403 NOT_PARTY to every write
 *  rot_e2e_ov_expired     the first answer finds the request EXPIRED (409 OVERRIDE_NOT_PENDING); it leaves the banners
 *  rot_e2e_ov_cancelled   the first answer finds the request CANCELLED
 * A tester can also set `paging.rotationHooks[id].force` (see RotationHook in paging-fixtures.ts) from a unit test.
 */
export function applyOverrideScenariosFixture(paging: FxPaging): void {
  const ids = ["ct_haeun", "ct_minjae", "ct_sora"];
  const d = (s: string): Date => new Date(s);
  const desk = (rid: string, name: string, force?: NonNullable<FxPaging["rotationHooks"][string]["force"]>, swap = false): void => {
    const m = ids.map((c) => ({ contactId: c, name: paging.contacts[c]!.name }));
    const first = paging.contacts[ids[0]!]!;
    paging.rotations.push({
      id: rid, scope: "MSP", name, cadence: "DAILY", handover: { minute: 540 }, version: 1, members: m,
      onShift: { contactId: first.id, name: first.name, until: "2026-11-09T00:00:00Z", channels: first.channels }, next: m[1]!.name,
    });
    const common = { rotationId: rid, status: "PENDING" as const, kind: swap ? "SWAP" : "COVER", requestedAt: d("2026-11-08T17:16:16Z"), expiresAt: d("2026-11-10T17:16:16Z"), reason: "Family event", createdBy: "usr_haeun" };
    const main: Override = { ...common, id: `${rid}_req`, contactId: "ct_minjae", fromContactId: "ct_haeun", startAt: d("2026-11-11T00:00:00Z"), endAt: d("2026-11-12T00:00:00Z") };
    paging.rotationOverrides.push(main);
    if (swap) paging.rotationOverrides.push({ ...common, id: `${rid}_req_b`, pairId: main.id, contactId: "ct_haeun", fromContactId: "ct_minjae", startAt: d("2026-11-12T00:00:00Z"), endAt: d("2026-11-13T00:00:00Z") });
    if (force) paging.rotationHooks[rid] = { force };
  };
  desk("rot_e2e_ov_main", "Cover desk");
  // the extra rows of the main desk
  paging.rotationOverrides.push(
    { id: "rot_e2e_ov_main_old", rotationId: "rot_e2e_ov_main", contactId: "ct_minjae", fromContactId: null, kind: "COVER", status: "PENDING", startAt: d("2026-11-14T00:00:00Z"), endAt: d("2026-11-15T00:00:00Z"), expiresAt: null },
    { id: "rot_e2e_ov_main_part", rotationId: "rot_e2e_ov_main", contactId: "ct_dohyun", fromContactId: "ct_sora", kind: "COVER", status: "ACCEPTED", startAt: d("2026-11-10T09:00:00Z"), endAt: d("2026-11-10T14:00:00Z"), requestedAt: d("2026-11-08T10:00:00Z"), expiresAt: d("2026-11-10T09:00:00Z"), respondedAt: d("2026-11-08T11:00:00Z") },
  );
  paging.rotationLeaves.push({ contactId: "ct_sora", replacementId: "ct_dohyun", startDate: "2026-11-13", endDate: "2026-11-13" });
  desk("rot_e2e_ov_changed", "Cover desk: shift changed", { SHIFT_CHANGED: "PRIMARY" });
  desk("rot_e2e_ov_changed_sw", "Swap desk: shift changed", { SHIFT_CHANGED: "SWAP" }, true);
  desk("rot_e2e_ov_overlap", "Cover desk: overlap", { OVERLAP: true });
  desk("rot_e2e_ov_busy", "Cover desk: busy", { BUSY: 2 });
  desk("rot_e2e_ov_forbidden", "Cover desk: forbidden", { FORBIDDEN: true });
  desk("rot_e2e_ov_notparty", "Cover desk: not a party", { NOT_PARTY: true });
  desk("rot_e2e_ov_expired", "Cover desk: expired", { NOT_PENDING: "EXPIRED" });
  desk("rot_e2e_ov_cancelled", "Cover desk: cancelled", { NOT_PENDING: "CANCELLED" });
}
