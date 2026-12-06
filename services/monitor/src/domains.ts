/**
 * Who may receive a digest e-mail copy (user decision 12/6, D-55): only addresses in the domains that may sign in to the
 * console. The source is the console's own setting `SSO_ALLOWED_DOMAINS` (comma separated, plain, not a secret), parsed the
 * same way as apps/console/src/lib/users.ts `staffFenceDomains`. The Lambda gets it as an environment variable (template).
 * Missing or empty = no domain = no e-mail copy (fail closed); the Slack digest and the watcher are not affected.
 */
import type { DigestStaff, DigestStore } from './digest.js';
import type { Logger } from './watcher.js';

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const DOMAIN_RE = new RegExp(`^${LABEL}(?:\\.${LABEL})+$`);

export function parseAllowedDomains(env: Record<string, string | undefined> = process.env): string[] {
  const out: string[] = [];
  for (const d of (env.SSO_ALLOWED_DOMAINS ?? '').split(',').map((s) => s.trim().toLowerCase())) if (d && d.length <= 253 && DOMAIN_RE.test(d) && !out.includes(d)) out.push(d);
  return out;
}

const domainOf = (email: string): string => email.slice(email.lastIndexOf('@') + 1).trim().toLowerCase();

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
      if (!c.email || domains.includes(domainOf(c.email))) return c;
      excluded++;
      return { ...c, email: null };
    });
    if (excluded !== lastExcluded) { lastExcluded = excluded; if (excluded > 0 || domains.length === 0) log('warn', 'digest.recipients_excluded', { count: excluded, allowedDomains: domains.length }); }
    return { ...staff, contacts };
  };
  return wrapped;
}
