/**
 * Who may receive a digest e-mail copy (user decision 12/6, D-55): only addresses in the domains that may sign in to the
 * console. The source is the console's own setting `SSO_ALLOWED_DOMAINS` (comma separated; handled as a secret in GitHub so public Actions logs mask it, #422), parsed the
 * same way as apps/console/src/lib/users.ts `staffFenceDomains`. The Lambda gets it as an environment variable from the central stack parameter `SsoAllowedDomains`
 * (GitHub `central` environment secret `SSO_ALLOWED_DOMAINS`, #270, #422).
 * Missing or empty = no domain = no e-mail copy (fail closed); the Slack digest and the watcher are not affected.
 */
import type { DigestStaff, DigestStore } from './digest.js';
import type { Logger } from './watcher.js';

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const DOMAIN_RE = new RegExp(`^${LABEL}(?:\\.${LABEL})+$`);

export function parseAllowedDomains(env: Record<string, string | undefined> = process.env): string[] {
  const out: string[] = [];
  // ASCII is checked before lower-casing (U+212A KELVIN SIGN would fold to "k")
  for (const raw of (env.SSO_ALLOWED_DOMAINS ?? '').split(',').map((s) => s.trim())) { const d = /^[\x21-\x7e]+$/.test(raw) ? raw.toLowerCase() : ''; if (d && d.length <= 253 && DOMAIN_RE.test(d) && !out.includes(d)) out.push(d); }
  return out;
}

/**
 * The address check lives here (not in the sender): exactly one "@", printable ASCII only (checked BEFORE lower-casing:
 * U+212A KELVIN SIGN would otherwise fold to "k"), and none of space, comma, semicolon, angle brackets, quotes or
 * parentheses, so "a@evil.example, b@corp.example" can never pass as a corp.example address. Returns the lower-case
 * domain, or null when the value is not one plain address.
 */
function allowedShape(email: string): string | null {
  if (email.length > 254 || !/^[\x21-\x7e]+$/.test(email) || /[,;<>"'()\\\[\]:]/.test(email)) return null;
  const parts = email.split('@');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return parts[1].toLowerCase();
}

/**
 * A store whose `digestStaff()` returns only contacts whose e-mail domain is allowed (exact match: no sub-domain, no
 * look-alike). Contacts outside lose their address (the digest's recipient rule then skips them). Everything else is the
 * inner store's. The number excluded is logged (no address), only when it changes, so a per-minute run does not repeat it.
 */
export function withAllowedDomains<S extends DigestStore>(inner: S, domains: readonly string[], log: Logger): S {
  let lastExcluded = -1;
  const wrapped = Object.create(inner) as S;
  wrapped.digestStaff = async (): Promise<DigestStaff> => {
    const staff = await inner.digestStaff();
    let excluded = 0;
    const contacts = staff.contacts.map((c) => {
      if (!c.email) return c;
      const dom = allowedShape(c.email);
      if (dom !== null && domains.includes(dom)) return c;
      excluded++;
      return { ...c, email: null };
    });
    if (excluded !== lastExcluded) { lastExcluded = excluded; if (excluded > 0 || domains.length === 0) log('warn', 'digest.recipients_excluded', { count: excluded, allowedDomains: domains.length }); }
    return { ...staff, contacts };
  };
  return wrapped;
}
