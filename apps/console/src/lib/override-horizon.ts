/**
 * The horizon of GET /rotations/{id}/shifts that the Rotations page asks for. A pure file with no client imports, so the server page
 * can use it (lib/overrides.ts pulls in ShellContext, which is a client module).
 */
export const HORIZON_DAYS = 62;
const DAY_MS = 86_400_000;
export const horizonOf = (nowMs: number): string => new Date(nowMs + HORIZON_DAYS * DAY_MS - 60_000).toISOString().replace(".000Z", "Z");
