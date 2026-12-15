import { OFFBOARD_DISABLE_OVERDUE_DAYS } from "@alarmops/core";
import type { BusAllowlistStatus, Offboarding, OffboardStep, RoleCheckStatus } from "@/lib/api/types";
import type { RoleTone } from "@/lib/onboarding";

/**
 * Words for the bus allow-list state (API-CONTRACT "busAllowlistStatus", D-68; GO-LIVE 7-3 / 7-4) and for offboarding steps 4 and 5.
 * The state is what the engine recorded, not the live bus policy: a hand-added (bus-allowlist workflow) account can look NONE or ADD_FAILED.
 */
export type Shape = "chk" | "dot" | "tri" | "dash";
export interface BusDescription {
  state: BusAllowlistStatus["state"] | "UNKNOWN"; label: string; tone: RoleTone; shape: Shape;
  /** what the state means */ reason: string;
  /** what the person does next */ hint: string;
  needsStackUpdate: boolean;
  /** the code when it is on the fixed list (never an arbitrary string) */ code: string | null;
}

const KNOWN = new Set([
  "INVALID_REQUEST", "INVALID_ACCOUNT", "INVALID_REASON", "INVALID_EXTERNAL_ID", "DENIED_ACCOUNT", "ASSUME_ROLE_FAILED", "ACCOUNT_MISMATCH", "CONFIG",
  "DESCRIBE_FAILED", "PUT_FAILED", "VERIFY_FAILED", "REMOVE_FAILED", "STILL_ALLOWED", "INTERNAL",
  "FUNCTION_ERROR", "BAD_RESPONSE", "INVOKE_TIMEOUT", "INVOKE_FAILED", "ACCOUNT_GONE",
]);
const CHECK = "Run describe-event-bus and look for a statement named acct-<the 12 digit account id>.";
const MANUAL_NOTE = `An account added by hand with the manual bus-allowlist workflow can still show this, because that path does not write the record. ${CHECK}`;
const RETRY = "The next connection check tries again. Check connection again; if it keeps failing, tell the hub / platform team.";
const CENTRAL = "This is a problem on the central side. Tell the hub / platform team. If it is urgent, use the emergency manual bus-allowlist workflow (action=add), then confirm with describe-event-bus.";

function failure(code: string | null, reader: RoleCheckStatus | undefined): { reason: string; hint: string; needsStackUpdate: boolean } {
  if (code === "ASSUME_ROLE_FAILED") {
    if (reader === "OK") {
      return {
        reason: "The central function could not assume the customer's Reader role, although the Reader check just passed. The customer's stack is most likely an old template.",
        hint: `The customer updates the stack once (GO-LIVE 7-3, for accounts installed before the change). Until then, add the account with the emergency manual bus-allowlist workflow. ${MANUAL_NOTE}`,
        needsStackUpdate: true,
      };
    }
    return {
      reason: "The central function could not assume the customer's Reader role. Either the stack is not installed, the stack is an old template, or the ExternalId differs.",
      hint: `Check that the customer created the stack in ap-northeast-2, that it is the current template (an old template is the usual cause) and that the ExternalId matches the one in the kit (GO-LIVE 7-4). ${MANUAL_NOTE}`,
      needsStackUpdate: false,
    };
  }
  switch (code) {
    case "ACCOUNT_MISMATCH": return { reason: "The Reader role that answered belongs to a different account than the one registered.", hint: "Check the account ID entered in step 1 of the wizard against the customer's AWS account number, then check the connection again.", needsStackUpdate: false };
    case "DENIED_ACCOUNT": return { reason: "The account is the central account itself or is on the deny list, so it cannot be added.", hint: "Check the account ID. If it is right, tell the hub / platform team.", needsStackUpdate: false };
    case "DESCRIBE_FAILED": case "PUT_FAILED": case "VERIFY_FAILED": return { reason: "The central function failed to read, change or verify the bus policy.", hint: CENTRAL, needsStackUpdate: false };
    case "CONFIG": case "INTERNAL": return { reason: "The bootstrap stack's function is misconfigured or failed inside.", hint: "Tell the hub / platform team. The function setting or its code needs a look. Checking again will not fix it.", needsStackUpdate: false };
    default: return { reason: "The last attempt to add this account failed.", hint: RETRY, needsStackUpdate: false };
  }
}

/** the next step for NONE depends on what the same /status says about the Reader role; never "not allowed" (the record is not the bus policy) */
function noneHint(reader: RoleCheckStatus | undefined): string {
  if (reader === "OK") {
    // MANUAL_NOTE already ends with the describe-event-bus check: say it once, then what to do when the statement is missing
    return `The Reader check passed, but the automatic add has not been recorded yet. Look again in a minute or two. ${MANUAL_NOTE} If it is still missing and there is no such statement, tell the hub / platform team.`;
  }
  if (reader === "DENIED" || reader === "MISSING") {
    return `The Reader check did not pass, so no add was tried. Fix the connection first (stack created in ap-northeast-2, current template, matching ExternalId), then Check connection again. This record alone does not tell what the bus policy says. ${MANUAL_NOTE}`;
  }
  return `This record alone does not tell what the bus policy says. Check connection after the customer's stack exists. ${MANUAL_NOTE}`;
}

export function describeBusAllowlist(s: BusAllowlistStatus | null | undefined, ctx?: { reader?: RoleCheckStatus }): BusDescription {
  const base = { needsStackUpdate: false, code: null as string | null };
  if (!s || typeof s !== "object" || typeof s.state !== "string") {
    return { ...base, state: "UNKNOWN", label: "Unknown", tone: "off", shape: "dash", reason: "This server did not send the allow-list state.", hint: `The state may be out of date. ${CHECK}` };
  }
  const code = s.code === null || s.code === undefined ? null : KNOWN.has(s.code) ? s.code : "OTHER";
  switch (s.state) {
    case "ALLOWED": return { ...base, state: "ALLOWED", label: "On the bus allow list", tone: "ok", shape: "chk", reason: "The engine added this account to the central event bus allow list.", hint: "" };
    case "NONE": return {
      ...base, state: "NONE", label: "No allow-list record yet", tone: "wait", shape: "tri",
      reason: ctx?.reader === "OK"
        // the Reader check passed, so "not checked" and "Reader failed" cannot be the cause
        ? "The engine has not recorded an add for this account. That can mean: the central function is not set (pilot or manual path), or the add was put off."
        : "The engine has not recorded an add for this account. That can mean: the connection was not checked yet, the Reader check failed so no add was tried, the central function is not set (pilot or manual path), or the add was put off.",
      hint: noneHint(ctx?.reader),
    };
    case "ADD_FAILED": { const f = failure(code, ctx?.reader); return { ...f, state: "ADD_FAILED", label: "Add failed", tone: "fail", shape: "dot", code }; }
    case "REMOVE_PENDING": return {
      ...base, code, state: "REMOVE_PENDING", label: "Removal pending", tone: "wait", shape: "tri",
      reason: code ? "The account is disabled and still waits to be removed from the allow list. The last attempt failed." : "The account is disabled and waits to be removed from the allow list.",
      hint: code ? "The next sweep tries again. If it keeps failing, tell the hub / platform team." : "The engine removes it on its next sweep.",
    };
    case "REMOVED": return { ...base, state: "REMOVED", label: "Removed from allow list", tone: "off", shape: "dash", reason: "The engine removed this account from the central event bus allow list.", hint: "" };
    default: return { ...base, state: "UNKNOWN", label: "Unknown", tone: "off", shape: "dash", reason: "This server sent a state the console does not know.", hint: `The state may be out of date. ${CHECK}` };
  }
}

export interface Step5Guidance { kind: "wait" | "act" | "manual-path" | "none"; text: string }
/** this customer's accounts as the console knows them: the AlarmOps id (what the engine writes) and the 12-digit AWS number (what the workflow needs) */
export type AccountNumbers = ReadonlyArray<{ id: string; awsAccountId: string }> | null | undefined;
const numbers = (a: ReadonlyArray<{ awsAccountId: string }>) => a.map((x) => x.awsAccountId).join(", ");
/** the part of the sentence that says which accounts; ids the engine writes are AlarmOps ids, never AWS numbers */
function whichAccounts(all: AccountNumbers, ids: string[], cut: boolean): string {
  if (!all) return `The engine named these AlarmOps account ids: ${ids.join(", ")}. They are not AWS account numbers, and the console could not load this customer's 12-digit account numbers: reload the page, or ask the hub / platform team.`;
  if (all.length === 0) return `The engine named these AlarmOps account ids: ${ids.join(", ")}, but the console lists no AWS account for this customer, so these ids cannot be matched to numbers. Ask the hub / platform team.`;
  const hit = ids.map((i) => all.find((a) => a.id === i));
  if (!cut && hit.every((h) => h)) return `AWS account numbers that could not be removed: ${numbers(hit as { awsAccountId: string }[])}.`;
  return `The engine's list of failed accounts is cut or does not match, so treat every account of this customer as failed. AWS account numbers of this customer: ${numbers(all)}.`;
}
/** what the page knows next to step 5: whether step 4 is DONE (undefined: not told) and the offboarding id the workflow takes as `reference` */
export interface Step5Ctx { step4Done?: boolean; offboardingId?: string }
const STEP4_FIRST = " Make sure step 4 is done first: the engine removes only disabled accounts.";
/** the manual remove, as GO-LIVE and infra/aws/README write it: both 12-digit fields, the offboarding id, the central-bus approval */
function removeHow(ref: string | undefined): string {
  return `In GitHub Actions run bus-allowlist with action=remove, once per account: put the 12-digit number in account_id and again in confirm, and put ${ref ? `the offboarding id ${ref}` : "the offboarding id"} in reference. An approver of the central-bus environment must approve each run.`;
}
/** What a person does at offboarding step 5, from what the engine wrote in `detail` (repository merge_bus_removed). */
export function step5Guidance(step: OffboardStep, accounts?: AccountNumbers, ctx: Step5Ctx = {}): Step5Guidance {
  if (step.state !== "MANUAL") return { kind: "none", text: "" };
  const d = (step.detail ?? "").trim();
  const first = ctx.step4Done === true ? "" : STEP4_FIRST;
  if (!d) {
    const lead = "The engine has not judged this step: the central function is not set (pilot or manual path), the customer has 0 accounts, or the first sweep has not run yet.";
    const verify = "Run describe-event-bus and check that no acct- statement is left for this customer's accounts. Only then press Mark done.";
    if (accounts === undefined || accounts === null) {
      return { kind: "manual-path", text: `${lead}${first} The console could not load this customer's 12-digit AWS account numbers, so reload the page before you go on. ${removeHow(ctx.offboardingId)} ${verify}` };
    }
    if (accounts.length === 0) {
      return { kind: "manual-path", text: `${lead}${first} The console lists no AWS account for this customer, so there is nothing to remove by hand. ${verify}` };
    }
    return { kind: "manual-path", text: `${lead}${first} AWS account numbers of this customer: ${numbers(accounts)}. If describe-event-bus shows an acct- statement for any of them, remove it. ${removeHow(ctx.offboardingId)} ${verify}` };
  }
  const failed = /BUS_REMOVE_FAILED:\s*(.*)$/.exec(d);
  if (failed) {
    const tail = failed[1]!;
    const cut = /(외\s*\d+\s*개|and \d+ more|\.\.\.)/.test(tail);
    const ids = tail.replace(/(외\s*\d+\s*개|and \d+ more)/g, "").split(",").map((x) => x.replace(/\.\.\./g, "").trim()).filter((x) => /^[\w-]+$/.test(x));
    return { kind: "act", text: `The engine could not remove all accounts. ${whichAccounts(accounts, ids, cut)} Emergency manual path. ${removeHow(ctx.offboardingId)} Then run describe-event-bus, check that no acct- statement for them is left, and press Mark done.` };
  }
  if (/^auto:\s*\d+\/\d+/.test(d)) {
    return { kind: "wait", text: `This is a normal waiting state. It becomes Done automatically when the engine has removed the accounts.${ctx.step4Done === true ? " Step 4 is done, so wait for the engine's next sweep." : " If step 4 is not done yet, do step 4 first."} Do not Mark done now: the engine does not change Done again once it is set.` };
  }
  return { kind: "none", text: "" };
}

const DAY = 86_400_000;
/** whole days since the offboarding started when step 4 is overdue (same rule as the digest: core OFFBOARD_DISABLE_OVERDUE_DAYS, inclusive), else null */
export function disableOverdueDays(off: Offboarding, now: Date | number): number | null {
  if (off.completedAt) return null;
  if (off.steps.some((s) => s.key === "ACCOUNTS_DISABLED" && s.state === "DONE")) return null;
  const days = Math.floor(((typeof now === "number" ? now : now.getTime()) - Date.parse(off.startedAt)) / DAY);
  return days >= OFFBOARD_DISABLE_OVERDUE_DAYS ? days : null;
}
