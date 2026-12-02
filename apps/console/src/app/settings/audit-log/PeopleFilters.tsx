import { Combobox, type ComboOption } from "@/components/Combobox";

/**
 * The people filters of Settings › Audit log: one text box per key, each only when its list could be read
 * (a list that failed or that the role may not read leaves out its own box and nothing else). Values are ids; the box shows names.
 */
export interface PersonBox { label: string; name: string; options: ComboOption[] | null; picked?: string }

export function PeopleFilters({ boxes, partial }: { boxes: PersonBox[]; partial: boolean }) {
  const drawn = boxes.filter((b) => b.options);
  return (
    <>
      {drawn.map((b) => <Combobox key={b.name + b.label} label={b.label} name={b.name} options={b.options!} defaultId={b.picked} placeholder="Anyone" />)}
      {drawn.length && partial ? <p className="sm mut cb-partial" data-testid="people-partial">Showing part of the list. Type a name to narrow, or pick from the table.</p> : null}
    </>
  );
}
