// @vitest-environment node
/** #39 PR D: the Slack and SES senders the tick gets, built from env. Missing config = no sender (the job stays NOT_CONFIGURED). No network. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OutboundMessage } from "@alarmops/core";
import { _resetSecretCache, type SentMessageLookup } from "@alarmops/core/senders";

vi.mock("server-only", () => ({}));
import { sendersFromEnv, testSlackSender, tickSenders, type SenderDeps } from "./senders";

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
  it("SES_IDENTITY_ARN must be an ARN and SES_FROM_ADDRESS one single address, else a warning and no e-mail sender", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const keys = (over: Record<string, string>) => Object.keys(sendersFromEnv({ ...ENV, ...over }, deps().d)).sort();
    expect(keys({})).toEqual(["EMAIL", "SLACK"]);
    for (const bad of ["alerts@example.test", "identity/alerts@example.test", "xarn:aws:ses:x"]) expect(keys({ SES_IDENTITY_ARN: bad })).toEqual(["SLACK"]);
    for (const bad of ["a@example.test,b@example.test", "a@example.test b@example.test", "Alerts <a@example.test>", "not-an-address", "a@example.test\r\nBcc: x@example.test"]) expect(keys({ SES_FROM_ADDRESS: bad })).toEqual(["SLACK"]);
    expect(warn).toHaveBeenCalled();
    const printed = JSON.stringify(warn.mock.calls);
    expect(printed).not.toContain("alerts@example.test"); // values are not printed
    warn.mockRestore();
  });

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

describe("tickSenders cache", () => {
  const g = globalThis as unknown as { __aoSenders?: unknown };
  const sqlA = { query: vi.fn(async () => []) } as never;
  const sqlB = { query: vi.fn(async () => []) } as never;
  beforeEach(() => { delete g.__aoSenders; });

  it("same env and same sql: the same senders object (the AWS clients live across ticks)", () => {
    expect(tickSenders(sqlA, ENV)).toBe(tickSenders(sqlA, { ...ENV }));
  });

  it.each(["AWS_ROLE_ARN", "SLACK_BOT_TOKEN_SECRET_ARN", "SES_IDENTITY_ARN", "SES_FROM_ADDRESS"] as const)("a change of %s rebuilds", (k) => {
    const first = tickSenders(sqlA, ENV);
    const changed = k === "SES_FROM_ADDRESS" ? "ops@example.test" : k === "SES_IDENTITY_ARN" ? "arn:aws:ses:ap-northeast-2:111111111111:identity/example.test" : `${ENV[k]}-2`;
    expect(tickSenders(sqlA, { ...ENV, [k]: changed })).not.toBe(first);
  });

  it("a blank value counts as unset; surrounding spaces do not change the key", () => {
    const first = tickSenders(sqlA, ENV);
    expect(tickSenders(sqlA, { ...ENV, SES_FROM_ADDRESS: ` ${ENV.SES_FROM_ADDRESS} ` })).toBe(first);
    expect(Object.keys(tickSenders(sqlA, { ...ENV, SES_FROM_ADDRESS: " " }))).toEqual(["SLACK"]);
  });

  it("a different sql identity rebuilds", () => {
    expect(tickSenders(sqlB, ENV)).not.toBe(tickSenders(sqlA, ENV));
  });

  it("lookups are wired to the right lanes: Slack reads SlackMessage, e-mail reads NotificationJob", async () => {
    const seen: string[] = [];
    // the adapters ask the lookup before any provider call, so the AWS clients are never reached when it answers
    const found = { query: async (t: string) => { seen.push(t); return /SlackMessage/.test(t) ? [{ ts: "9.9" }] : [{ providerMessageId: "m-9" }]; } } as never;
    const s2 = tickSenders(found, ENV);
    expect(await s2.SLACK!.send(msg({}))).toEqual({ ok: true, providerMessageId: "9.9" });
    expect(await s2.EMAIL!.send(msg({ kind: "EMAIL", channel: "EMAIL", to: "oncall@example.test" }))).toEqual({ ok: true, providerMessageId: "m-9" });
    expect(seen.filter((t) => /FROM "SlackMessage"/.test(t))).not.toHaveLength(0);
    expect(seen.filter((t) => /FROM "NotificationJob"/.test(t))).not.toHaveLength(0);
  });
});

describe("testSlackSender (MSP channel Send test, #268): sends to Slack, records nothing", () => {
  it("posts the message, never touches a lookup, and logs no slack.record_failed", async () => {
    const { d, fetchCalls } = deps();
    const throwing: SentMessageLookup = {
      findByKey: vi.fn(async () => { throw new Error("no sql"); }), findThreadTs: vi.fn(async () => { throw new Error("no sql"); }),
      recordSent: vi.fn(async () => { throw new Error("no Incident row"); }),
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const sender = testSlackSender(ENV, { ...d, slackLookup: throwing, emailLookup: throwing });
    const res = await sender!.send(msg({ idempotencyKey: "chtest:c1:1", incidentId: "chtest:c1", customerId: null }));
    expect(res).toEqual({ ok: true, providerMessageId: "1700000000.000100" });
    expect(fetchCalls).toHaveLength(1);
    expect(throwing.recordSent).not.toHaveBeenCalled();
    expect(throwing.findByKey).not.toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("record_failed");
    warn.mockRestore();
  });
  it("without Slack configuration there is none (the API answers 503 NOT_CONFIGURED)", () => {
    expect(testSlackSender({})).toBeUndefined();
  });
  it("the incident sender still records (the tick's lookup is untouched)", async () => {
    const { d } = deps();
    await sendersFromEnv(ENV, d).SLACK!.send(msg({}));
    expect(d.slackLookup.recordSent).toHaveBeenCalledTimes(1);
  });
});
