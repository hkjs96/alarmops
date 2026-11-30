import { fail, type ActionFailure } from "./action-result";

/**
 * `fail(e)` for an action whose form has a fixed set of fields. `details` keeps one thing, `fields`, and only the entries whose `field` is in
 * `allowed`; whatever else the API put in `details` (and any field name an action did not ask about) stays on the server. No entry left = no details.
 * The shared `safeDetails` in action-result.ts is not changed: every other action keeps what it has.
 */
export function failFields(e: unknown, allowed: readonly string[]): ActionFailure {
  const r = fail(e);
  const fields = Array.isArray(r.details?.fields) ? (r.details!.fields as { field: string; message: string }[]).filter((f) => allowed.includes(f.field)) : [];
  const rest: ActionFailure = { ok: false, code: r.code, message: r.message, requestId: r.requestId };
  return fields.length ? { ...rest, details: { fields } } : rest;
}
