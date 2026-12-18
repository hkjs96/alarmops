import "server-only";
import type { Senders } from "@alarmops/core";
import { SecretTokenSource, createSesSender, isSingleAddress, createSlackSender, createSlackDirectory, type SlackDirectory, type SecretsClientLike, type SentMessageLookup, type SesClientLike } from "@alarmops/core/senders";
import { SqlEmailSentLookup, SqlSlackSentLookup, type SqlExecutor } from "@alarmops/store-sql";

type Env = Record<string, string | undefined>;
type Credentials = ConstructorParameters<typeof SecretTokenSource>[0]["credentials"];

/**
 * What the Slack and e-mail senders need besides env. Production passes only the two lookups (on the store's SQL client);
 * the rest is for tests: a fake fetch, fake AWS clients, fake credentials. Nothing here is a secret.
 */
export interface SenderDeps {
  slackLookup: SentMessageLookup;
  emailLookup: SentMessageLookup;
  fetch?: typeof fetch;
  secretsClient?: SecretsClientLike;
  sesClient?: SesClientLike;
  credentials?: Credentials;
}

/**
 * Credentials by Vercel OIDC: assume `AWS_ROLE_ARN` (same role as the SQS publisher, D-49, sqs-client.ts). No long-lived keys.
 * The helper is imported on the first call, so a console without senders never loads it; the provider is made once.
 */
function oidcCredentials(roleArn: string): NonNullable<Credentials> {
  let provider: Promise<(props?: Record<string, unknown>) => Promise<unknown>> | undefined;
  const load = () => (provider ??= import("@vercel/oidc-aws-credentials-provider")
    .then((m) => m.awsCredentialsProvider({ roleArn }) as unknown as (props?: Record<string, unknown>) => Promise<unknown>)
    .catch((e) => { provider = undefined; throw e; }));
  return (async (props?: Record<string, unknown>) => (await load())(props)) as unknown as NonNullable<Credentials>;
}

const set = (v: string | undefined): string | undefined => (v?.trim() ? v.trim() : undefined);

/**
 * The tick's senders (D-66, API-CONTRACT §5.1). A sender exists only when all its configuration does; a lane without one
 * stays NOT_CONFIGURED (fail-closed, the job gives up at once and says so). SMS and voice are not provided here (D-66, #10).
 *
 * - SLACK: `SLACK_BOT_TOKEN_SECRET_ARN` (an ARN; the token is read from Secrets Manager, never from env) + `AWS_ROLE_ARN`.
 * - EMAIL: `SES_IDENTITY_ARN` + `SES_FROM_ADDRESS` + `AWS_ROLE_ARN`.
 */
export function sendersFromEnv(env: Env, deps: SenderDeps): Senders {
  const roleArn = set(env.AWS_ROLE_ARN);
  const out: Senders = {};
  if (!roleArn) return out;
  const credentials = deps.credentials ?? oidcCredentials(roleArn);

  const tokenArn = set(env.SLACK_BOT_TOKEN_SECRET_ARN);
  if (tokenArn) {
    if (tokenArn.startsWith("arn:")) {
      out.SLACK = createSlackSender({
        tokens: new SecretTokenSource({ arn: tokenArn, client: deps.secretsClient, credentials }),
        fetch: deps.fetch ?? fetch,
        lookup: deps.slackLookup,
      });
    } else console.warn("[senders] SLACK_BOT_TOKEN_SECRET_ARN is not an ARN: Slack stays NOT_CONFIGURED"); // the value is never printed
  }

  const identityArn = set(env.SES_IDENTITY_ARN);
  const fromAddress = set(env.SES_FROM_ADDRESS);
  if (identityArn && fromAddress) {
    if (!identityArn.startsWith("arn:")) console.warn("[senders] SES_IDENTITY_ARN is not an ARN: e-mail stays NOT_CONFIGURED"); // values are never printed
    else if (!isSingleAddress(fromAddress)) console.warn("[senders] SES_FROM_ADDRESS is not a single address: e-mail stays NOT_CONFIGURED");
    else out.EMAIL = createSesSender({ client: deps.sesClient, credentials, identityArn, fromAddress, lookup: deps.emailLookup });
  }
  return out;
}

const g = globalThis as unknown as { __aoSenders?: { sql: SqlExecutor; key: string; senders: Senders } };

/**
 * The tick route's call: the lookups run on the store's own SQL client (same pool, same tenant rules). Built once per process
 * and reused while the config and the pool stay the same, so the AWS clients (and their OIDC role session) live across ticks.
 */
export function tickSenders(sql: SqlExecutor, env: Env = process.env): Senders {
  const key = ["AWS_ROLE_ARN", "SLACK_BOT_TOKEN_SECRET_ARN", "SES_IDENTITY_ARN", "SES_FROM_ADDRESS"].map((k) => set(env[k]) ?? "").join("|");
  if (g.__aoSenders && g.__aoSenders.sql === sql && g.__aoSenders.key === key) return g.__aoSenders.senders;
  const senders = sendersFromEnv(env, { slackLookup: new SqlSlackSentLookup(sql), emailLookup: new SqlEmailSentLookup(sql) });
  g.__aoSenders = { sql, key, senders };
  return senders;
}

/** A lookup that finds nothing and records nothing: a channel test is not an incident message, so there is no SlackMessage row to write (#268). */
const NO_RECORD: SentMessageLookup = {
  findByKey: async () => null,
  findThreadTs: async () => null,
  recordSent: async () => undefined,
};

const gt = globalThis as unknown as { __aoTestSlack?: { key: string; sender: Senders["SLACK"] } };

/**
 * The Slack sender for the MSP channel "Send test": the same Slack adapter, token source and timeout as the tick's, but with no sent-message
 * record (`chtest:<id>` has no Incident row, so recording would only log a false `slack.record_failed`). Not configured → undefined.
 * `deps` is for tests; with it nothing is cached.
 */
export function testSlackSender(env: Env = process.env, deps?: Partial<SenderDeps>): Senders["SLACK"] {
  const key = ["AWS_ROLE_ARN", "SLACK_BOT_TOKEN_SECRET_ARN"].map((k) => set(env[k]) ?? "").join("|");
  if (!deps && gt.__aoTestSlack?.key === key) return gt.__aoTestSlack.sender;
  const sender = sendersFromEnv({ AWS_ROLE_ARN: env.AWS_ROLE_ARN, SLACK_BOT_TOKEN_SECRET_ARN: env.SLACK_BOT_TOKEN_SECRET_ARN }, { ...deps, slackLookup: NO_RECORD, emailLookup: NO_RECORD }).SLACK;
  if (!deps) gt.__aoTestSlack = { key, sender };
  return sender;
}

const gd = globalThis as unknown as { __aoSlackDir?: { key: string; dir: SlackDirectory | undefined } };

/**
 * The Slack directory behind "Find in Slack" and the automatic link attempt (#398, ApiDeps.slackLookup): the same Secrets Manager token source as the
 * Slack sender (ARN + AWS_ROLE_ARN; the token is never read from env). No role, no ARN, or a value that is not an ARN: undefined (the API then answers
 * NOT_CONFIGURED). Values are never printed. `deps` is for tests; with it nothing is cached.
 */
export function slackDirectoryFromEnv(env: Env = process.env, deps?: Partial<SenderDeps>): SlackDirectory | undefined {
  const roleArn = set(env.AWS_ROLE_ARN);
  const tokenArn = set(env.SLACK_BOT_TOKEN_SECRET_ARN);
  const key = `${roleArn ?? ""}|${tokenArn ?? ""}`;
  if (!deps && gd.__aoSlackDir?.key === key) return gd.__aoSlackDir.dir;
  let dir: SlackDirectory | undefined;
  if (roleArn && tokenArn) {
    if (tokenArn.startsWith("arn:")) {
      dir = createSlackDirectory({
        tokens: new SecretTokenSource({ arn: tokenArn, client: deps?.secretsClient, credentials: deps?.credentials ?? oidcCredentials(roleArn) }),
        fetch: deps?.fetch ?? fetch,
      });
    } else console.warn("[senders] SLACK_BOT_TOKEN_SECRET_ARN is not an ARN: Find in Slack stays NOT_CONFIGURED"); // the value is never printed
  }
  if (!deps) gd.__aoSlackDir = { key, dir };
  return dir;
}
