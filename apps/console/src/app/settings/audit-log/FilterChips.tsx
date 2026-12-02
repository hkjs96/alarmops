import Link from "next/link";

/**
 * The person filters that the address holds, as chips under the filter row ("Who: Haeun Kim ×"). Shown for every role,
 * also when the role has no box for that person, so the condition on the table is always visible.
 * The × is a link to the same address without that one key. Names only, never a contact value.
 */
export interface Chip { label: string; name: string; removeHref: string }

export function FilterChips({ chips }: { chips: Chip[] }) {
  if (!chips.length) return null;
  return (
    <div className="rr-chips" role="group" aria-label="Applied filters" data-testid="filter-chips">
      {chips.map((c) => (
        <span key={`${c.label}|${c.name}`} className="rr-chip" data-testid="filter-chip">
          <span>{c.label}: {c.name}</span>
          <Link href={c.removeHref} aria-label={`Remove filter ${c.label}: ${c.name}`} title="Remove filter">
            <span aria-hidden="true">×</span>
          </Link>
        </span>
      ))}
    </div>
  );
}
