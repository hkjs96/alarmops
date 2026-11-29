import { ApiError } from "./api/client";

/** What a server action hands back to the page. `details` is the contract's `error.details` (lib/errors.ts words it). */
export type ActionFailure = { ok: false; code: string; message: string; requestId: string; details?: Record<string, unknown> };
export type ActionResult<T = null> = { ok: true; data: T } | ActionFailure;

/** Only plain, known values cross to the browser: numbers, strings, booleans and one level of field lists. */
function safeDetails(d: Record<string, unknown>): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  // existingCustomerId: only POST /customers sends it (409 for a duplicate name), and that route is ADMIN with all-customer range
  // only (packages/api onboardingApi.createCustomer: 403 otherwise), so the id is one the caller may already see. If a narrower
  // caller could ever get it, drop it here and show "already exists" without a link.
  for (const k of ["field", "role", "perCycle", "perHour", "responders", "limit", "retryAfterSec", "currentVersion", "mutedUntil", "existingCustomerId"]) {
    const v = d[k];
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[k] = v;
  }
  // cover and swap refusals (§8.3 overrides): values from a fixed list only, so nothing else of the server's words crosses
  const status = d.status;
  if (status === "ACCEPTED" || status === "DECLINED" || status === "CANCELLED" || status === "EXPIRED") out.status = status;
  const range = d.range;
  if (range === "PRIMARY" || range === "SWAP") out.range = range;
  if (typeof d.overrideId === "string" && d.overrideId.length > 0) out.overrideId = d.overrideId.slice(0, 128);
  // template refusals (D-64): which customers, and why, as plain ids and reasons the screen words itself
  if (Array.isArray(d.customerIds)) out.customerIds = d.customerIds.filter((v): v is string => typeof v === "string").slice(0, 200).map((v) => v.slice(0, 128));
  if (Array.isArray(d.blocking)) {
    out.blocking = d.blocking.slice(0, 400).flatMap((b) => {
      const o = (b ?? {}) as Record<string, unknown>;
      return typeof o.customerId === "string" && typeof o.reason === "string" ? [{ customerId: o.customerId.slice(0, 128), reason: o.reason.slice(0, 40) }] : [];
    });
  }
  // rotation delete refused (IN_USE): which customers' call orders still name it, as plain values (the same list GET usage gives an admin)
  const u = d.usage as { customers?: unknown } | undefined;
  if (u && Array.isArray(u.customers)) {
    const str = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : "");
    out.usage = {
      customers: u.customers.slice(0, 400).map((c) => {
        const o = (c ?? {}) as Record<string, unknown>;
        const steps = Array.isArray(o.steps) ? o.steps.slice(0, 50) : [];
        return {
          id: str(o.id, 128), name: str(o.name, 200), slug: str(o.slug, 64), status: str(o.status, 20),
          steps: steps.map((s) => {
            const t = (s ?? {}) as Record<string, unknown>;
            return { pagingConfigId: str(t.pagingConfigId, 128), level: str(t.level, 10), scopeId: str(t.scopeId, 128), stepIndex: typeof t.stepIndex === "number" ? t.stepIndex : 0, shared: t.shared === true };
          }),
        };
      }),
    };
  }
  if (Array.isArray(d.fields)) {
    out.fields = d.fields.slice(0, 20).map((f) => {
      const o = (f ?? {}) as Record<string, unknown>;
      return { field: typeof o.field === "string" ? o.field.slice(0, 80) : "", message: typeof o.message === "string" ? o.message.slice(0, 300) : "" };
    });
  }
  return Object.keys(out).length ? out : undefined;
}

export function fail(e: unknown): ActionFailure {
  if (e instanceof ApiError) {
    // "belongs to another customer" is answered like "does not exist" (security review 권고 3)
    if (e.code === "CROSS_CUSTOMER" && typeof e.details?.field !== "string") return { ok: false, code: "NOT_FOUND", message: "Not found.", requestId: e.requestId };
    const details = safeDetails(e.details ?? {});
    return { ok: false, code: e.code, message: e.code === "CROSS_CUSTOMER" ? "Not found." : e.message, requestId: e.requestId, ...(details ? { details } : {}) };
  }
  // the console's own refusals (RoleRequiredError, UnauthorizedError, InvalidInputError, NotConfiguredError): their message is written for the user
  const code = e instanceof Error ? (e as Error & { code?: unknown }).code : undefined;
  if (e instanceof Error && code === "ROLE_REQUIRED") {
    const details = safeDetails((e as Error & { details?: Record<string, unknown> }).details ?? {});
    return { ok: false, code, message: e.message, requestId: "", ...(details ? { details } : {}) };
  }
  if (e instanceof Error && (code === "UNAUTHORIZED" || code === "INVALID_INPUT" || code === "NOT_CONFIGURED" || code === "READ_ONLY")) return { ok: false, code, message: e.message, requestId: "" };
  return { ok: false, code: "UNKNOWN", message: "Something went wrong.", requestId: "" };
}
