/** Required settings fail closed: a missing one ends the invocation with an error, which the CloudWatch alarm on Lambda errors reports. */
export class NotConfiguredError extends Error {
  constructor(public readonly setting: string) {
    super(`Missing required setting ${setting}`);
    this.name = 'NotConfiguredError';
  }
}

export function requireEnv(name: string, env: Record<string, string | undefined> = process.env): string {
  const v = env[name];
  if (!v || !v.trim()) throw new NotConfiguredError(name);
  return v.trim();
}

export interface MonitorConfig {
  databaseUrlSecretArn: string;
  slackBotTokenSecretArn: string;
  sesIdentityArn: string;
  sesFromAddress: string;
}

/** API-CONTRACT 5.2: all four are needed. Template `!Ref` values, not secrets. Only the setting NAME ever appears in an error. */
export function loadConfig(env: Record<string, string | undefined> = process.env): MonitorConfig {
  return {
    databaseUrlSecretArn: requireEnv('DATABASE_URL_SECRET_ARN', env),
    slackBotTokenSecretArn: requireEnv('SLACK_BOT_TOKEN_SECRET_ARN', env),
    sesIdentityArn: requireEnv('SES_IDENTITY_ARN', env),
    sesFromAddress: requireEnv('SES_FROM_ADDRESS', env),
  };
}
