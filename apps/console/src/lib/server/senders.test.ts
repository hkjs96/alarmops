// @vitest-environment node
/** #39 PR D: the Slack and SES senders the tick gets, built from env. Missing config = no sender (the job stays NOT_CONFIGURED). No network. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OutboundMessage } from "@alarmops/core";
import { _resetSecretCache, type SentMessageLookup } from "@alarmops/core/senders";

vi.mock("server-only", () => ({}));
import { sendersFromEnv, type SenderDeps } from "./senders";

const ENV = {
  AWS_ROLE_ARN: "arn:aws:iam::111111111111:role/alarmops-vercel",
  SLACK_BOT_TOKEN_SECRET_ARN: "arn:aws:secretsmanager:ap-northeast-2:111111111111:secret:alarmops/central/slack-bot-token-AbCdEf",
  SES_IDENTITY_ARN: "arn:aws:ses:ap-northeast-2:111111111111:identity/alerts@example.test",
  SES_FROM_ADDRESS: "alerts@example.test",
};
const lookup = (): SentMessageLookup => ({ findByKey: vi.fn(async () => null), findThreadTs: vi.fn(async () => null), recordSent: vi.fn(async () => undefined) });
const msg = (over: Partial<OutboundMessage>): OutboundMessage => ({
  idempotencyKey: "job-1", kind: "SLACK", channel: "SLACK_BOT", to: "C0123", incidentId: "inc_1", customerId: "cus_a", purpose: "INITIAL",
  title: "CPU high", severity: "SEV_1", text: "CPU high on web-1", stepLabel: "Step 1", contactId: null, ...over,
});
function deps() {
  const secretIds: string[] = [];
  const fetchCalls: { url: string; auth: string | undefined }[] = [];
  const sesInputs: Record<string, unknown>[] = [];
  const d: SenderDeps = {
    slackLookup: lookup(), emailLookup: lookup(),
    secretsClient: { send: async (c) => { secretIds.push(c.input.SecretId ?? ""); return { SecretString: "xoxb-test-token" }; } },
    fetch: (async (url: string, init: RequestInit) => { fetchCalls.push({ url, auth: (init.headers as Record<string, string>).Authorization }); return new Response(JSON.stringify({ ok: true, ts: "1700000000.000100" }), { status: 200 }); }) as unknown as typeof fetch,
    sesClient: { send: async (c) => { sesInputs.push(c.input as Record<string, unknown>); return { MessageId: "ses-1" }; } },
  };
  return { d, secretIds, fetchCalls, sesInputs };
}
beforeEach(() => _resetSecretCache());

describe("sendersFromEnv", () => {
  it("nothing configured: no senders (jobs stay NOT_CONFIGURED)", () => {
    expect(sendersFromEnv({}, deps().d)).toEqual({});
  });

  it("Slack needs the secret ARN and the OIDC role; SES needs identity ARN, From address and the role", () => {
    const { d } = deps();
    const { AWS_ROLE_ARN: _r, ...noRole } = ENV; void _r;
    expect(sendersFromEnv(noRole, d)).toEqual({});
    expect(Object.keys(sendersFromEnv({ AWS_ROLE_ARN: ENV.AWS_ROLE_ARN, SLACK_BOT_TOKEN_SECRET_ARN: ENV.SLACK_BOT_TOKEN_SECRET_ARN }, d))).toEqual(["SLACK"]);
    expect(Object.keys(sendersFromEnv({ AWS_ROLE_ARN: ENV.AWS_ROLE_ARN, SES_IDENTITY_ARN: ENV.SES_IDENTITY_ARN, SES_FROM_ADDRESS: ENV.SES_FROM_ADDRESS }, d))).toEqual(["EMAIL"]);
    expect(Object.keys(sendersFromEnv({ ...ENV, SES_FROM_ADDRESS: "  " }, d))).toEqual(["SLACK"]); // blank = unset
    expect(Object.keys(sendersFromEnv({ ...ENV, SES_IDENTITY_ARN: "" }, d))).toEqual(["SLACK"]);
    expect(Object.keys(sendersFromEnv(ENV, d)).sort()).toEqual(["EMAIL", "SLACK"]);
  });

  it("SMS and VOICE are never provided here (D-66)", () => {
    const s = sendersFromEnv(ENV, deps().d);
    expect(s.SMS).toBeUndefined();
    expect(s.VOICE).toBeUndefined();
  });

  it("a token secret that is not an ARN is treated as not configured", () => {
    expect(Object.keys(sendersFromEnv({ ...ENV, SLACK_BOT_TOKEN_SECRET_ARN: "xoxb-pasted-by-mistake" }, deps().d))).toEqual(["EMAIL"]);
  });

  it("Slack: reads the token by the ARN from env, posts with it, records the ts through the lookup", async () => {
    const { d, secretIds, fetchCalls } = deps();
    const r = await sendersFromEnv(ENV, d).SLACK!.send(msg({}));
    expect(r).toEqual({ ok: true, providerMessageId: "1700000000.000100" });
    expect(secretIds).toEqual([ENV.SLACK_BOT_TOKEN_SECRET_ARN]);
    expect(fetchCalls).toEqual([{ url: "https://slack.com/api/chat.postMessage", auth: "Bearer xoxb-test-token" }]);
    expect(d.slackLookup.recordSent).toHaveBeenCalledWith("job-1", "C0123", "1700000000.000100", expect.objectContaining({ incidentId: "inc_1", customerId: "cus_a" }));
    expect(d.emailLookup.recordSent).not.toHaveBeenCalled();
  });

  it("EMAIL: sends from the configured address and identity only, and records the MessageId through the e-mail lookup", async () => {
    const { d, sesInputs } = deps();
    const r = await sendersFromEnv(ENV, d).EMAIL!.send(msg({ kind: "EMAIL", channel: "EMAIL", to: "oncall@example.test" }));
    expect(r).toEqual({ ok: true, providerMessageId: "ses-1" });
    expect(sesInputs[0]).toMatchObject({ FromEmailAddress: ENV.SES_FROM_ADDRESS, FromEmailAddressIdentityArn: ENV.SES_IDENTITY_ARN, Destination: { ToAddresses: ["oncall@example.test"] } });
    expect(d.emailLookup.recordSent).toHaveBeenCalledWith("job-1", "EMAIL", "ses-1", expect.objectContaining({ customerId: "cus_a" }));
    expect(d.slackLookup.recordSent).not.toHaveBeenCalled();
  });

  it("a Slack 429 comes back with retryAfterSec for the job's retry time", async () => {
    const { d } = deps();
    d.fetch = (async () => new Response("{}", { status: 429, headers: { "retry-after": "17" } })) as unknown as typeof fetch;
    expect(await sendersFromEnv(ENV, d).SLACK!.send(msg({}))).toMatchObject({ ok: false, retryable: true, code: "RATE_LIMITED", retryAfterSec: 17 });
  });

  it("nothing the senders log or return holds the token", async () => {
    const { d } = deps();
    const spy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    d.fetch = (async () => new Response(JSON.stringify({ ok: false, error: "channel_not_found" }), { status: 200 })) as unknown as typeof fetch;
    const r = await sendersFromEnv(ENV, d).SLACK!.send(msg({}));
    expect(JSON.stringify(r) + JSON.stringify(spy.mock.calls)).not.toContain("xoxb-test-token");
    spy.mockRestore();
  });
});
