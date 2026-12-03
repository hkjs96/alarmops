/**
 * Settings › Integrations › MSP Slack channels (API-CONTRACT "구현 메모 #39 MSP 공용 채널"): the rules the screen shows before a click and
 * the words for what the API answers. The API stays the authority (ID format, cap, verification, rate limit); these checks only keep the
 * buttons honest and the messages plain. No server-only imports: the page, the client component and the tests all use this file.
 */
import type { MspChannel, MspChannelTest } from "./api/types";
import { errorLine, type Failure } from "./errors";
import { kstDateTime } from "./format";

/** at most 10 MSP rows, off ones included (the API answers 409 LIMIT_EXCEEDED for the 11th) */
export const MAX_MSP_CHANNELS = 10;
/** the same pattern as the API: Slack public channel `C…`, private `G…` */
export const SLACK_CHANNEL_ID_RE = /^[CG][A-Z0-9]{8,14}$/;
export const CHANNEL_ID_HINT = "Starts with C (public channel) or G (private channel), then 8 to 14 capital letters or digits. In Slack: open the channel, choose its name, then About — the ID is at the bottom.";

/** a problem in words, or null when the (trimmed) ID is acceptable */
export function channelIdProblem(value: string): string | null {
  const v = value.trim();
  if (!v) return "Enter the Slack channel ID.";
  if (!SLACK_CHANNEL_ID_RE.test(v)) return "A channel ID starts with C or G followed by 8 to 14 capital letters or digits, for example C0123ABCDEF. A channel name like #general is not an ID.";
  return null;
}

/** why Enable is unavailable, or null when it can be pressed */
export function enableBlockedReason(c: MspChannel): string | null {
  return c.verifiedAt ? null : "Send a test message first. A channel can be enabled only after a test message was delivered.";
}

/** the result of a test that reached Slack's adapter (HTTP 200): success, or the reason code in plain English */
export function testResultText(r: MspChannelTest): string {
  if (r.ok) return `The test message was sent. The channel is verified (${kstDateTime(r.verifiedAt)}). It is not enabled yet: enable it to start sending alerts here.`;
  switch (r.reason) {
    case "INVALID_DESTINATION": return "The test message was not sent: the channel ID is not valid. Check the ID and change it if needed.";
    case "NOT_CONFIGURED": return "The test message was not sent: Slack is not set up on the server yet (no bot token).";
    case "RATE_LIMITED": return "The test message was not sent: Slack is limiting sends right now. Wait a minute and try again.";
    case "PROVIDER_REJECTED": return "The test message was not sent: Slack refused it. Check the channel ID, and that the AlarmOps bot was invited to the channel (/invite).";
    case "PROVIDER_ERROR": return "The test message was not sent: Slack returned an error. Wait a minute and try again.";
    case "TIMEOUT": return "The test message was not sent: Slack did not answer within 10 seconds. Wait a minute and try again.";
    case "CHANGED": return "The channel ID was changed while the test ran, so nothing is verified. Send the test message again.";
    default: return "The test message could not be sent. The channel is not verified. Wait a minute and try again.";
  }
}

const seconds = (n: number) => `${n} ${n === 1 ? "second" : "seconds"}`;

/** the words for what the API refused (the page shows them where the focus goes) */
export function channelErrorText(f: Failure, ctx: { what: string }): string {
  const d = f.details ?? {};
  switch (f.code) {
    case "RATE_LIMITED": {
      const s = typeof d.retryAfterSec === "number" && Number.isFinite(d.retryAfterSec) ? Math.max(1, Math.ceil(d.retryAfterSec)) : null;
      return `A test message was sent to this channel a moment ago and nothing was sent now. ${s !== null ? `Wait ${seconds(s)} before sending another.` : "Wait a minute before sending another."}`;
    }
    case "NOT_VERIFIED": return "Nothing was changed. Send a test message first: a channel can be enabled only after a test message was delivered.";
    case "NOT_CONFIGURED": return "Slack is not set up on the server yet (no bot token), so nothing was sent. Ask the platform team to finish the Slack setup.";
    case "LIMIT_EXCEEDED": return `Nothing was added. There can be at most ${MAX_MSP_CHANNELS} MSP channels, including the ones that are off. Change the ID of one you no longer use instead.`;
    case "ALREADY_EXISTS": return "Nothing was changed. This channel ID is already in the list.";
    case "NOT_FOUND": return "This channel was not found any more. Reload the page.";
    case "VALIDATION_FAILED": {
      const first = Array.isArray(d.fields) ? (d.fields as { message?: unknown }[])[0] : undefined;
      return first && typeof first.message === "string" && first.message ? `${first.message} Nothing was changed.` : "A value is not valid. Nothing was changed.";
    }
    default: return errorLine(f, { what: ctx.what });
  }
}
