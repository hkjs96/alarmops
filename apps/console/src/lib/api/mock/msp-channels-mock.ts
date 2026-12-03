/**
 * Mock of API-CONTRACT "구현 메모 #39 MSP 공용 채널": GET/POST /notification-channels (scope MSP), PATCH /{id}, POST /{id}/test.
 *   - all-customer ADMIN only: a portal user 404, other staff 403 ROLE_REQUIRED
 *   - POST: always off and not verified; the same slackChannelId 409 ALREADY_EXISTS; at most 10 rows (409 LIMIT_EXCEEDED); a bad ID 400
 *   - PATCH { slackChannelId?, enabled? }: enabled:true needs verifiedAt (409 NOT_VERIFIED, also with a new ID in the same call);
 *     a changed ID clears verifiedAt and switches the channel off; the same value changes nothing; disabling always works
 *   - POST /{id}/test: one attempt per channel per minute (429 RATE_LIMITED with retryAfterSec), 503 NOT_CONFIGURED when Slack is not set up
 *     (no attempt counted); a success sets verifiedAt but does not enable. e2e hooks: an ID starting `CFAIL` is refused by Slack
 *     (`ok:false, PROVIDER_REJECTED`), one starting `CTIME` times out (`ok:false, TIMEOUT`)
 * Seeded: C0SEEDMAIN01 (on, verified 2026-11-10) and C0SEEDSPARE1 (off, not verified).
 */
import type { ApiError } from "../client";
import type { MspChannel, MspChannelPatch, MspChannelTest, Role } from "../types";

interface Row extends MspChannel { lastTestMs: number | null }
export interface MspChannelsStore { rows: Row[]; seq: number }

const ID_RE = /^[CG][A-Z0-9]{8,14}$/;
const CAP = 10;
const WINDOW_MS = 60_000;

export function createMspChannelsStore(): MspChannelsStore {
  const mk = (id: string, slackChannelId: string, enabled: boolean, verifiedAt: string | null): Row => ({ id, scope: "MSP", kind: "SLACK_BOT", slackChannelId, enabled, verifiedAt, lastTestMs: null });
  return { seq: 0, rows: [mk("chn_seed1", "C0SEEDMAIN01", true, "2026-11-10T00:00:00Z"), mk("chn_seed2", "C0SEEDSPARE1", false, null)] };
}

export function createMspChannelsApi(deps: {
  store: MspChannelsStore; me: { id: string; role: Role; kind?: "INTERNAL" | "CUSTOMER" }; now: () => string; nowMs?: () => number;
  /** false: Slack is not set up on the server (503 NOT_CONFIGURED on a test) */
  configured?: boolean;
  err: (status: number, code: string, message: string, details?: Record<string, unknown>) => ApiError;
}) {
  const { store, me, err } = deps;
  const nowMs = deps.nowMs ?? (() => Date.now());
  const view = (r: Row): MspChannel => ({ id: r.id, scope: r.scope, kind: r.kind, slackChannelId: r.slackChannelId, enabled: r.enabled, verifiedAt: r.verifiedAt });
  const invalid = (field: string, message: string) => err(400, "VALIDATION_FAILED", "Validation failed.", { fields: [{ field, message }] });
  const adminAll = () => {
    if (me.kind === "CUSTOMER") throw err(404, "NOT_FOUND", "Not found.");
    if (me.role !== "ADMIN") throw err(403, "ROLE_REQUIRED", "This action needs the ADMIN role.", { role: "ADMIN" });
  };
  const find = (id: string) => {
    const r = store.rows.find((x) => x.id === id);
    if (!r) throw err(404, "NOT_FOUND", "Not found.");
    return r;
  };

  return {
    async listMspChannels(): Promise<{ items: MspChannel[] }> {
      adminAll();
      return { items: store.rows.map(view) };
    },

    async createMspChannel(slackChannelId: string): Promise<MspChannel> {
      adminAll();
      if (typeof slackChannelId !== "string" || !ID_RE.test(slackChannelId)) throw invalid("slackChannelId", "slackChannelId must look like C0123ABCDEF (C… public, G… private).");
      if (store.rows.some((r) => r.slackChannelId === slackChannelId)) throw err(409, "ALREADY_EXISTS", "This channel is already registered.");
      if (store.rows.length >= CAP) throw err(409, "LIMIT_EXCEEDED", "At most 10 MSP channels.");
      const r: Row = { id: `chn_new${++store.seq}`, scope: "MSP", kind: "SLACK_BOT", slackChannelId, enabled: false, verifiedAt: null, lastTestMs: null };
      store.rows.push(r);
      return view(r);
    },

    async patchMspChannel(id: string, b: MspChannelPatch): Promise<MspChannel> {
      adminAll();
      const cur = find(id);
      const body = b as unknown as Record<string, unknown>;
      const keys = Object.keys(body).filter((k) => body[k] !== undefined);
      const unknown = keys.filter((k) => k !== "slackChannelId" && k !== "enabled");
      if (unknown.length) throw err(400, "VALIDATION_FAILED", "Validation failed.", { fields: unknown.map((field) => ({ field, message: "Not accepted here." })) });
      if (keys.length === 0) throw invalid("body", "Nothing to change.");
      if ("enabled" in body && typeof body.enabled !== "boolean") throw invalid("enabled", "enabled must be true or false.");
      const idChanged = "slackChannelId" in body && body.slackChannelId !== cur.slackChannelId;
      if ("slackChannelId" in body) {
        if (typeof body.slackChannelId !== "string" || !ID_RE.test(body.slackChannelId)) throw invalid("slackChannelId", "slackChannelId must look like C0123ABCDEF (C… public, G… private).");
        if (idChanged && store.rows.some((r) => r.id !== cur.id && r.slackChannelId === body.slackChannelId)) throw err(409, "ALREADY_EXISTS", "This channel is already registered.");
      }
      // a new ID is never verified, so enabling it in the same call is refused too (nothing is written)
      if (body.enabled === true && (idChanged || !cur.verifiedAt)) throw err(409, "NOT_VERIFIED", "Send a test message first.");
      if (idChanged) { cur.slackChannelId = body.slackChannelId as string; cur.verifiedAt = null; cur.enabled = false; cur.lastTestMs = null; }
      if (typeof body.enabled === "boolean") cur.enabled = body.enabled;
      return view(cur);
    },

    async testMspChannel(id: string): Promise<MspChannelTest> {
      adminAll();
      const cur = find(id);
      if (deps.configured === false) throw err(503, "NOT_CONFIGURED", "Slack is not set up.");
      const t = nowMs();
      if (cur.lastTestMs !== null && t - cur.lastTestMs < WINDOW_MS) {
        const retryAfterSec = Math.ceil((WINDOW_MS - (t - cur.lastTestMs)) / 1000);
        throw err(429, "RATE_LIMITED", "Too many tests.", { retryAfterSec });
      }
      cur.lastTestMs = t;
      if (cur.slackChannelId.startsWith("CFAIL")) return { ok: false, reason: "PROVIDER_REJECTED" };
      if (cur.slackChannelId.startsWith("CTIME")) return { ok: false, reason: "TIMEOUT" };
      cur.verifiedAt = deps.now();
      return { ok: true, verifiedAt: cur.verifiedAt };
    },
  };
}
