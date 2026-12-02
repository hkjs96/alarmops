"use client";
import { useId, useMemo, useState } from "react";
import type { KeyboardEvent } from "react";

export interface ComboOption { id: string; label: string; detail?: string }
const MAX_SHOWN = 100;

/**
 * A text box that narrows a list as you type (ARIA 1.2 combobox + listbox). Used for the people filters of Settings › Audit log.
 * Typing keeps the options whose name contains the text (any case); ↓ / ↑ move, Enter picks, Esc closes and puts back the last pick,
 * Tab leaves and picks nothing. Clearing the text clears the pick. The picked id is sent in a hidden input called `name`;
 * the visible box has no name, so the typed text is never sent. The list floats over the page (it never moves the rows under it).
 * An option is a name and at most a detail (a customer name). Never a contact value.
 * `hint` is a line under the box that says whose names are searched; the box points at it with aria-describedby.
 */
export function Combobox({ label, name, options, defaultId, placeholder, hint }: { label: string; name: string; options: ComboOption[]; defaultId?: string; placeholder?: string; hint?: string }) {
  const uid = useId();
  const listId = `${uid}-list`;
  const inputId = `${uid}-input`;
  const hintId = `${uid}-hint`;
  const byId = useMemo(() => new Map(options.map((o) => [o.id, o])), [options]);
  const [picked, setPicked] = useState(defaultId && byId.has(defaultId) ? defaultId : "");
  const labelOf = (id: string) => byId.get(id)?.label ?? "";
  const [text, setText] = useState(labelOf(picked));
  const [dirty, setDirty] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);

  const q = dirty ? text.trim().toLowerCase() : "";
  const matches = useMemo(() => (q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options), [options, q]);
  const shown = matches.slice(0, MAX_SHOWN);
  const more = matches.length - shown.length;
  const optId = (i: number) => `${uid}-opt-${i}`;

  function close() {
    setOpen(false); setActive(-1); setDirty(false); setText(labelOf(picked));
  }
  function pick(o: ComboOption) {
    setPicked(o.id); setText(o.label); setDirty(false); setOpen(false); setActive(-1);
  }
  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) { setOpen(true); setActive(shown.length ? (e.key === "ArrowDown" ? 0 : shown.length - 1) : -1); return; }
      if (!shown.length) return;
      setActive((a) => (e.key === "ArrowDown" ? (a + 1) % shown.length : a <= 0 ? shown.length - 1 : a - 1));
    } else if (e.key === "Enter") {
      if (open && active >= 0 && shown[active]) { e.preventDefault(); pick(shown[active]!); }
    } else if (e.key === "Escape") {
      if (open || dirty) { e.preventDefault(); close(); }
    } else if (e.key === "Tab") {
      close();
    }
  }
  return (
    <div className="cb">
      <label htmlFor={inputId}>{label}</label>
      <input type="hidden" name={name} value={picked} />
      <input
        id={inputId}
        className="inp"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-describedby={hint ? hintId : undefined}
        aria-activedescendant={open && active >= 0 ? optId(active) : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={text}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={close}
        onChange={(e) => {
          const v = e.target.value;
          setText(v); setDirty(true); setOpen(true); setActive(-1);
          if (v.trim() === "") setPicked("");
        }}
        onKeyDown={onKeyDown}
      />
      {hint ? <p id={hintId} className="cb-hint" data-testid="cb-hint">{hint}</p> : null}
      <div className="cb-pop" hidden={!open}>
        <ul id={listId} role="listbox" aria-label={label} className="cb-list">
          {open ? shown.map((o, i) => (
            <li
              key={o.id}
              id={optId(i)}
              role="option"
              aria-selected={i === active}
              className="cb-opt"
              data-picked={o.id === picked ? "true" : undefined}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(o)}
            >
              {o.label}{o.detail ? <span className="cb-detail"> · {o.detail}</span> : null}
            </li>
          )) : null}
        </ul>
        {open && more > 0 ? <p className="cb-more">Keep typing to narrow ({more} more)</p> : null}
        {open && shown.length === 0 ? <p className="cb-more">No match</p> : null}
      </div>
    </div>
  );
}
