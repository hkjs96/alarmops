// @vitest-environment node
/**
 * #398 (API-CONTRACT "직원 Slack 자동 연결", ApiDeps.slackLookup): slackDirectoryFromEnv(env, deps?) builds the Slack directory port the API's
 * "Find in Slack" and the automatic attempt use. Expected values come from the contract and the sender rules (D-66): the token is read only from
 * Secrets Manager by the ARN, the role must be there, an ARN is something that starts with "arn:", and no value is ever printed.
 * Assumed: `slackDirectoryFromEnv(env, deps?: Partial<SenderDeps>)` in ./senders returns `{ lookupByEmail, sendDm } | undefined`; `deps` is for tests only
 * (fake fetch, fake Secrets Manager client, fake credentials), like `testSlackSender`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { _resetSecretCache } from "@alarmops/core/senders";

vi.mock("server-only", () => ({}));
import { slackDirectoryFromEnv } from "./senders";

const ARN = "arn:aws:secretsmanager:ap-northeast-2:111111111111:secret:alarmops/central/slack-bot-token-AbCdEf";
const ROLE = "arn:aws:iam::111111111111:role/alarmops-vercel";
const SECRET_TOKEN = ("xo" + "xb-from-secrets-manager");

function fakes() {
  const secretIds: string[] = [];
  const seen: { url: string; auth: string | undefined }[] = [];
  const deps = {
    secretsClient: { send: async (c: { input: { SecretId?: string } }) => { secretIds.push(c.input.SecretId ?? ""); return { SecretString: SECRET_TOKEN }; } },
    fetch: (async (url: string, init: RequestInit) => {
      seen.push({ url, auth: (init.headers as Record<string, string>).Authorization });
      return new Response(JSON.stringify({ ok: true, user: { id: "U0123456789" } }), { status: 200 });
    }) as unknown as typeof fetch,
  };
  return { deps, secretIds, seen };
}
beforeEach(() => _resetSecretCache());

describe("slackDirectoryFromEnv", () => {
  it("builds the port only with an ARN and the role; the token comes from the Secrets Manager client (by that ARN), never from env", async () => {
    const { deps, secretIds, seen } = fakes();
    const port = slackDirectoryFromEnv({ SLACK_BOT_TOKEN_SECRET_ARN: ARN, AWS_ROLE_ARN: ROLE, SLACK_BOT_TOKEN: ("xo" + "xb-from-env"), SLACK_TOKEN: ("xo" + "xb-other-env"), SLACK_BOT_TOKEN_VALUE: ("xo" + "xb-third-env") }, deps);
    expect(port).toBeDefined();
    expect(typeof port!.lookupByEmail).toBe("function");
    expect(typeof port!.sendDm).toBe("function");
    expect(secretIds).toEqual([]); // nothing is read before the first use
    const r = await port!.lookupByEmail("someone@example.test");
    expect(r).toEqual({ ok: true, user: { id: "U0123456789" } });
    expect(secretIds).toEqual([ARN]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.auth).toBe(`Bearer ${SECRET_TOKEN}`);
    expect(JSON.stringify(seen)).not.toContain("from-env");
    expect(JSON.stringify(seen)).not.toContain("other-env");
    expect(JSON.stringify(seen)).not.toContain("third-env");
  });
  it("a token-shaped value in env alone does not make a port", () => {
    const { deps } = fakes();
    expect(slackDirectoryFromEnv({ SLACK_BOT_TOKEN: ("xo" + "xb-from-env"), AWS_ROLE_ARN: ROLE }, deps)).toBeUndefined();
    expect(slackDirectoryFromEnv({ SLACK_BOT_TOKEN: ("xo" + "xb-from-env") }, deps)).toBeUndefined();
  });
  it("no role, or no ARN: no port", () => {
    const { deps } = fakes();
    expect(slackDirectoryFromEnv({ SLACK_BOT_TOKEN_SECRET_ARN: ARN }, deps)).toBeUndefined();
    expect(slackDirectoryFromEnv({ SLACK_BOT_TOKEN_SECRET_ARN: ARN, AWS_ROLE_ARN: "  " }, deps)).toBeUndefined();
    expect(slackDirectoryFromEnv({ AWS_ROLE_ARN: ROLE }, deps)).toBeUndefined();
    expect(slackDirectoryFromEnv({ SLACK_BOT_TOKEN_SECRET_ARN: "", AWS_ROLE_ARN: ROLE }, deps)).toBeUndefined();
    expect(slackDirectoryFromEnv({}, deps)).toBeUndefined();
  });
  it("a value that does not start with arn: is not an ARN: no port, and the warning does not contain the value", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps, secretIds } = fakes();
    for (const bad of [("xo" + "xb-pasted-by-mistake"), "secretsmanager:ap-northeast-2:x", " xarn:aws:x"]) {
      expect(slackDirectoryFromEnv({ SLACK_BOT_TOKEN_SECRET_ARN: bad, AWS_ROLE_ARN: ROLE }, deps)).toBeUndefined();
    }
    expect(secretIds).toEqual([]);
    const printed = JSON.stringify(warn.mock.calls);
    for (const bad of [("xo" + "xb-pasted-by-mistake"), "secretsmanager:ap-northeast-2:x", "xarn:aws:x"]) expect(printed).not.toContain(bad);
    warn.mockRestore();
  });
  it("an ARN that is fine produces no warning that contains the ARN", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps } = fakes();
    const port = slackDirectoryFromEnv({ SLACK_BOT_TOKEN_SECRET_ARN: ARN, AWS_ROLE_ARN: ROLE }, deps);
    await port!.lookupByEmail("someone@example.test");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("111111111111");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("AbCdEf");
    warn.mockRestore();
  });
});
