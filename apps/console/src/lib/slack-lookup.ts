/**
 * "Find in Slack" (#398; API-CONTRACT 직원 Slack 자동 연결): the words for the answer. No server-only imports: the dialog and the tests use it.
 * The reason codes are the ones packages/api slackLink.ts sends; a code this file does not know gets a general sentence (the code itself is not shown).
 * No sentence holds an e-mail address, a Slack id or a token (the API never sends one).
 * A DM goes out BEFORE the link is written, so after a timeout or a 503 BUSY a DM may already have been sent: those sentences never say "Nothing was changed".
 */
import { errorLine, type Failure } from "./errors";
import { MSP_WIDE_FORBIDDEN } from "./msp-wide";

const NOTHING = "Nothing was changed.";

const TEXT: Record<string, string> = {
  users_not_found: `Slack has no user with this person's company e-mail. ${NOTHING} Check the e-mail, or add the Slack user id by hand with Edit….`,
  missing_scope: `The Slack app is not allowed to look people up by e-mail (the users:read.email permission is missing). ${NOTHING} A Slack app admin has to add that permission and reinstall the app.`,
  not_configured: `Finding people in Slack is not configured: the Slack connection or the company e-mail domain is not set. ${NOTHING}`,
  not_eligible: `This person cannot be linked automatically. They need a verified company e-mail and no Slack user id yet, and the Slack account must be a full member (not a guest, external, bot or deactivated account). ${NOTHING}`,
  already_linked: `That Slack account is already linked to another person. ${NOTHING}`,
  rate_limited: `Slack is limiting requests right now. ${NOTHING} Try again in a few minutes.`,
  slack_error: `Slack answered in a way AlarmOps could not use. ${NOTHING} Try again later.`,
  dm_failed: "The person was found in Slack, but the DM could not be delivered, so the Slack link was not made. Nothing was saved.",
  timeout: "Slack did not answer in time. One DM may already have been sent to the person. The Slack link was not saved. Wait a minute, then try again (that may send a second DM).",
};
const GENERAL = `The Slack lookup did not link this person. ${NOTHING} Try again later, or add the Slack user id by hand with Edit….`;

/** The sentence for the `reason` of a NOT_LINKED answer. Unknown, empty or missing: a general sentence. */
export function slackLookupText(reason: string | null | undefined): string {
  return typeof reason === "string" && Object.prototype.hasOwnProperty.call(TEXT, reason) ? TEXT[reason]! : GENERAL;
}

/** The sentence for a refused request (HTTP 429, 503, 403, 404 …). The server's own words are not shown, except through the shared error wording for other codes. */
export function slackLookupFailureText(f: Failure): string {
  switch (f.code) {
    case "BUSY": return "The system was busy while saving. One Slack DM may already have been sent to the person, and the Slack link has not been saved. Wait a moment, then try again (that may send a second DM).";
    case "RATE_LIMITED": {
      const s = typeof f.details?.retryAfterSec === "number" && Number.isFinite(f.details.retryAfterSec) ? Math.max(1, Math.ceil(f.details.retryAfterSec)) : null;
      return `This person was tried less than a minute ago, so it was not tried again.${s !== null ? ` Try again in ${s} ${s === 1 ? "second" : "seconds"}.` : " Try again in a minute."}`;
    }
    case "NOT_CONFIGURED": return TEXT.not_configured!;
    case "FORBIDDEN": case "ROLE_REQUIRED": return MSP_WIDE_FORBIDDEN;
    default: return errorLine(f, { what: "Finding in Slack" });
  }
}
