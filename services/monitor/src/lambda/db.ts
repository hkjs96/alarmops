import { GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { SUPABASE_ROOT_2021_CA, stripSslParams } from '@alarmops/core/db-tls';
import { NotConfiguredError } from '../config.js';

export interface SecretsReader { send(cmd: { input: { SecretId?: string } }): Promise<{ SecretString?: string }> }
export interface DbConnOptions { ssl?: { rejectUnauthorized: true; ca: string }; connectionString?: string }

/**
 * Reads the connection string of `alarmops_monitor` from Secrets Manager (`DATABASE_URL_SECRET_ARN`, MonitorDbSecret).
 * Same format as the other Lambdas: the bare string, or JSON with `url` / `DATABASE_URL`. The value is never logged and
 * never put in an error message.
 */
export async function readDatabaseUrl(client: SecretsReader, arn: string): Promise<string> {
  const res = await client.send(new GetSecretValueCommand({ SecretId: arn }));
  const raw = res.SecretString?.trim();
  if (!raw) throw new NotConfiguredError('DATABASE_URL_SECRET_ARN (secret has no value yet)');
  if (!raw.startsWith('{')) return raw;
  let obj: unknown;
  try { obj = JSON.parse(raw); } catch { throw new NotConfiguredError('DATABASE_URL_SECRET_ARN (secret is not a connection string)'); }
  const o = obj as Record<string, unknown>;
  const url = typeof o.url === 'string' ? o.url : typeof o.DATABASE_URL === 'string' ? o.DATABASE_URL : '';
  if (!url.trim()) throw new NotConfiguredError('DATABASE_URL_SECRET_ARN (secret JSON has no url)');
  return url.trim();
}

/**
 * Connection hardening, as in services/ingest: in Lambda (AWS_LAMBDA_FUNCTION_NAME set) the URL must ask for TLS
 * (`sslmode=require|verify-ca|verify-full`) or the start is refused (only the setting name is reported); certificates
 * are verified against the bundled Supabase Root 2021 CA. pg lets the URL's `sslmode` replace the `ssl` object, so the
 * returned `connectionString` has the URL's ssl parameters removed (it overrides the URL the pool is built with). Outside Lambda nothing is enforced (local runs, tests).
 */
export function dbConnOptions(url: string, env: Record<string, string | undefined> = process.env): DbConnOptions {
  let mode: string | null = null;
  try { mode = new URL(url).searchParams.get('sslmode'); } catch { throw new NotConfiguredError('DATABASE_URL_SECRET_ARN (secret is not a valid URL)'); }
  if (!env.AWS_LAMBDA_FUNCTION_NAME) return {};
  if (!mode || !['require', 'verify-ca', 'verify-full'].includes(mode)) {
    throw new NotConfiguredError('DATABASE_URL_SECRET_ARN (connection string needs sslmode=require, verify-ca or verify-full)');
  }
  return { connectionString: stripSslParams(url), ssl: { rejectUnauthorized: true, ca: SUPABASE_ROOT_2021_CA } };
}
