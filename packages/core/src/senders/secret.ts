/**
 * Slack bot token loader (D-66 + 12/3 보충): one Secrets Manager secret by exact ARN, cached in a module variable
 * for ~5 minutes, one forced re-read on invalid_auth / token_revoked. The value, the raw SDK error and the ARN
 * are never logged or returned; a missing ARN or value is NOT_CONFIGURED (fail-closed).
 */
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { warn } from './common.js';

export const SECRET_CACHE_TTL_MS = 5 * 60_000;

export type TokenResult = { ok: true; token: string } | { ok: false; reason: 'NOT_CONFIGURED' | 'PROVIDER_ERROR' };

export interface TokenSource {
  get(opts?: { forceRefresh?: boolean }): Promise<TokenResult>;
}

export interface SecretsClientLike {
  send(cmd: { input: { SecretId?: string } }): Promise<{ SecretString?: string }>;
}

/** A forced re-read happens at most this often per ARN (a revoked token must not turn into a Secrets Manager storm). */
export const FORCE_REFRESH_MIN_INTERVAL_MS = 30_000;

const cache = new Map<string, { value: string; at: number }>();
const inflight = new Map<string, Promise<TokenResult>>();
/** Test hook. */
export function _resetSecretCache(): void { cache.clear(); inflight.clear(); }

/** `arn:aws:secretsmanager:ap-northeast-2:<account>:secret:<name>` -> region and service only. */
export function maskArn(arn: string): string {
  const p = arn.split(':');
  return p.length >= 6 ? `arn:aws:${p[2]}:${p[3]}:***:secret:***` : '***';
}

const NOT_CONFIGURED_ERRORS = new Set(['ResourceNotFoundException', 'AccessDeniedException', 'InvalidRequestException', 'InvalidParameterException', 'DecryptionFailure', 'UnrecognizedClientException']);

export class SecretTokenSource implements TokenSource {
  private client: SecretsClientLike | undefined;
  constructor(private readonly cfg: { arn: string | undefined; client?: SecretsClientLike; now?: () => number; ttlMs?: number }) {
    this.client = cfg.client;
  }
  async get(opts: { forceRefresh?: boolean } = {}): Promise<TokenResult> {
    const arn = this.cfg.arn;
    if (!arn) return { ok: false, reason: 'NOT_CONFIGURED' };
    const now = (this.cfg.now ?? Date.now)();
    const hit = cache.get(arn);
    if (hit) {
      const age = now - hit.at;
      if (!opts.forceRefresh && age < (this.cfg.ttlMs ?? SECRET_CACHE_TTL_MS)) return { ok: true, token: hit.value };
      if (opts.forceRefresh && age < FORCE_REFRESH_MIN_INTERVAL_MS) return { ok: true, token: hit.value };
    }
    const running = inflight.get(arn);
    if (running) return running;
    const p = this.read(arn, now).finally(() => { inflight.delete(arn); });
    inflight.set(arn, p);
    return p;
  }
  private async read(arn: string, now: number): Promise<TokenResult> {
    try {
      this.client ??= new SecretsManagerClient({ region: 'ap-northeast-2' }) as unknown as SecretsClientLike;
      const out = await this.client.send(new GetSecretValueCommand({ SecretId: arn }));
      const value = out.SecretString?.trim();
      if (!value) { cache.delete(arn); warn('secret.empty', maskArn(arn)); return { ok: false, reason: 'NOT_CONFIGURED' }; }
      cache.set(arn, { value, at: now });
      return { ok: true, token: value };
    } catch (e) {
      // Only the SDK error NAME is read; its message may hold the ARN or more.
      const name = typeof (e as { name?: unknown })?.name === 'string' ? (e as { name: string }).name : 'Error';
      const safe = /^[A-Za-z]{1,60}$/.test(name) ? name : 'Error';
      warn('secret.read_failed', `${safe} ${maskArn(arn)}`);
      if (NOT_CONFIGURED_ERRORS.has(safe)) { cache.delete(arn); return { ok: false, reason: 'NOT_CONFIGURED' }; }
      return { ok: false, reason: 'PROVIDER_ERROR' };
    }
  }
}
