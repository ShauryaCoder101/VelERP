"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { INTERNAL, type TaskOptions, type TaskPerson } from "../../lib/tasks";
import "./task-pickers.css";

/* The event box and the people box, shared by the task page and the paste dialog.
 *
 * Both open their list in the top layer (popover, manual mode) rather than under
 * the field. The list has to be readable over a table that scrolls sideways and
 * inside a dialog that scrolls down; anything drawn in the flow gets cut off by
 * one or the other. The price of the top layer is that nothing moves the list
 * when the page moves, so it is placed from the trigger's rectangle and placed
 * again on every scroll and resize, flipping above the field when there is no
 * room below and closing once the field has scrolled out of sight.
 *
 * Escape closes the list and nothing else: these are used inside dialogs, and a
 * first Escape that threw away the whole form would be worse than useless. */

export type EventChoice = { eventId: string | null; eventLabel: string | null };

const GAP = 4;
const MAX_HEIGHT = 280;
const MIN_WIDTH = 220;

type Trigger = HTMLElement | null;

function useListPopover(open: boolean, close: () => void) {
  const trigger = useRef<Trigger>(null);
  const list = useRef<HTMLDivElement>(null);

  const place = useCallback(() => {
    const anchor = trigger.current;
    const box = list.current;
    if (!anchor || !box) return;
    const rect = anchor.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      close();
      return;
    }
    const below = window.innerHeight - rect.bottom - GAP;
    const above = rect.top - GAP;
    const flip = below < 180 && above > below;
    const width = Math.max(rect.width, MIN_WIDTH);
    box.style.width = `${width}px`;
    box.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
    box.style.maxHeight = `${Math.max(120, Math.min(MAX_HEIGHT, flip ? above : below))}px`;
    if (flip) {
      box.style.top = "auto";
      box.style.bottom = `${window.innerHeight - rect.top + GAP}px`;
    } else {
      box.style.bottom = "auto";
      box.style.top = `${rect.bottom + GAP}px`;
    }
  }, [close]);

  useEffect(() => {
    const box = list.current;
    if (!box || typeof box.showPopover !== "function") return;
    const shown = box.matches(":popover-open");
    if (open && !shown) {
      box.showPopover();
      place();
    } else if (!open && shown) box.hidePopover();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const again = () => place();
    window.addEventListener("scroll", again, { capture: true, passive: true });
    window.addEventListener("resize", again);
    return () => {
      window.removeEventListener("scroll", again, { capture: true });
      window.removeEventListener("resize", again);
    };
  }, [open, place]);

  return { trigger, list, place };
}

/** Every word typed has to turn up somewhere in the name. */
const matches = (name: string, query: string) => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hay = name.toLowerCase();
  return words.every((word) => hay.includes(word));
};

/* ── Event ────────────────────────────────────────────────── */

type EventOption = { key: string; name: string; choice: EventChoice; finished: boolean; typed?: boolean };

export function EventPicker({
  value,
  onChange,
  events,
  label,
  disabled = false
}: {
  value: EventChoice;
  onChange: (v: EventChoice) => void;
  events: TaskOptions["events"];
  label: string;
  disabled?: boolean;
}) {
  const shown = useMemo(() => {
    if (value.eventId) return events.find((event) => event.id === value.eventId)?.name ?? "";
    return value.eventLabel ?? INTERNAL;
  }, [value, events]);

  const [text, setText] = useState(shown);
  const [open, setOpen] = useState(false);
  /* Until something is typed the whole list is offered, not just the chosen one. */
  const [typing, setTyping] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const box = useRef<HTMLInputElement>(null);

  useEffect(() => setText(shown), [shown]);

  const close = useCallback(() => setOpen(false), []);
  const { trigger, list } = useListPopover(open, close);

  const options = useMemo(() => {
    const query = typing ? text : "";
    const out: EventOption[] = [];
    if (matches(INTERNAL, query)) out.push({ key: "internal", name: INTERNAL, choice: { eventId: null, eventLabel: null }, finished: false });
    for (const event of events) {
      if (!matches(event.name, query)) continue;
      out.push({ key: event.id, name: event.name, choice: { eventId: event.id, eventLabel: null }, finished: event.finished });
    }
    out.sort((a, b) => Number(a.finished) - Number(b.finished));
    const wanted = text.trim();
    if (wanted && !out.some((option) => option.name.toLowerCase() === wanted.toLowerCase())) {
      out.push({ key: "typed", name: wanted, choice: { eventId: null, eventLabel: wanted }, finished: false, typed: true });
    }
    return out;
  }, [events, text, typing]);

  const take = (option: EventOption) => {
    onChange(option.choice);
    setText(option.name);
    setOpen(false);
    setTyping(false);
  };

  const choose = (option: EventOption) => {
    take(option);
    box.current?.focus();
  };

  /* Leaving the box must never pull the focus back into it. What was typed counts when it
     can only mean one thing: the one event it matches, or a new name that matches none.
     Otherwise the old event stands. */
  const leave = () => {
    const wanted = text.trim().toLowerCase();
    if (typing && wanted) {
      const known = options.filter((option) => !option.typed);
      const hit = known.find((option) => option.name.toLowerCase() === wanted) ?? (known.length === 1 ? known[0] : undefined);
      const sure = hit ?? (known.length === 0 ? options.find((option) => option.typed) : undefined);
      if (sure) {
        take(sure);
        return;
      }
    }
    setText(shown);
    setOpen(false);
    setTyping(false);
  };

  const firstFinished = options.findIndex((option) => option.finished);

  return (
    <div
      className="tp"
      ref={(node) => {
        trigger.current = node;
      }}
    >
      <input
        ref={box}
        className="input tp-input"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
        autoComplete="off"
        disabled={disabled}
        value={text}
        onFocus={(e) => {
          e.currentTarget.select();
          setTyping(false);
          /* Enter without typing must keep what is already there. */
          setActive(Math.max(0, options.findIndex((o) => o.choice.eventId === value.eventId && o.choice.eventLabel === value.eventLabel)));
          setOpen(true);
        }}
        onChange={(e) => {
          setText(e.target.value);
          setTyping(true);
          setActive(0);
          setOpen(true);
        }}
        onBlur={leave}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) {
              setOpen(true);
              return;
            }
            setActive((at) => (options.length === 0 ? 0 : (at + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length));
          } else if (e.key === "Enter") {
            if (!open || !options[active]) return;
            e.preventDefault();
            choose(options[active]);
          } else if (e.key === "Escape") {
            if (!open) return;
            e.preventDefault();
            e.stopPropagation();
            setText(shown);
            setOpen(false);
            setTyping(false);
          } else if (e.key === "Tab" && open && typing && text.trim() && options[active]) take(options[active]);
        }}
      />

      <div className="tp-pop" popover="manual" ref={list} role="presentation">
        <ul className="tp-list" id={listId} role="listbox" aria-label={label}>
          {options.length === 0 && <li className="tp-none">No event by that name</li>}
          {options.map((option, i) => (
            <li key={option.key}>
              {i === firstFinished && firstFinished > -1 && <p className="tp-head">Finished</p>}
              <button
                type="button"
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className={`tp-option${i === active ? " tp-option-on" : ""}`}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(option)}
              >
                {option.typed ? `Use “${option.name}” (no event card yet)` : option.name}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* ── People ───────────────────────────────────────────────── */

export function PeoplePicker({
  value,
  onChange,
  people,
  former = [],
  label,
  invalid = false,
  disabled = false
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  people: TaskOptions["people"];
  /** people already on the task who have left; shown, removable, not offered again */
  former?: TaskPerson[];
  label: string;
  invalid?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  /* Frozen while the list is open: a name must not jump the moment it is ticked. */
  const [order, setOrder] = useState<string[]>([]);
  const listId = useId();
  const field = useRef<HTMLButtonElement>(null);
  const filter = useRef<HTMLInputElement>(null);

  const close = useCallback(() => setOpen(false), []);
  const { trigger, list } = useListPopover(open, close);

  const nameOf = useCallback(
    (id: string) => people.find((person) => person.id === id)?.name ?? former.find((person) => person.id === id)?.name ?? "",
    [people, former]
  );

  const start = () => {
    setOrder([...value, ...people.map((person) => person.id).filter((id) => !value.includes(id))]);
    setQuery("");
    setActive(0);
    setOpen(true);
    window.setTimeout(() => filter.current?.focus(), 0);
  };

  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((other) => other !== id) : [...value, id]);

  const sorted = useMemo(() => {
    const by = new Map(order.map((id, i) => [id, i]));
    return [...people].sort((a, b) => (by.get(a.id) ?? 0) - (by.get(b.id) ?? 0));
  }, [people, order]);

  const shown = useMemo(() => sorted.filter((person) => matches(person.name, query)), [sorted, query]);
  const left = useMemo(() => former.filter((person) => value.includes(person.id) && matches(person.name, query)), [former, value, query]);

  const all = people.length > 0 && people.every((person) => value.includes(person.id));
  const rows: { key: string; name: string; on: boolean; hit: () => void; gone?: boolean }[] = [
    ...(matches("Everyone", query) && people.length > 0
      ? [
          {
            key: "everyone",
            name: "Everyone",
            on: all,
            hit: () => onChange(all ? value.filter((id) => !people.some((person) => person.id === id)) : [...value, ...people.map((person) => person.id).filter((id) => !value.includes(id))])
          }
        ]
      : []),
    ...shown.map((person) => ({ key: person.id, name: person.name, on: value.includes(person.id), hit: () => toggle(person.id) })),
    ...left.map((person) => ({ key: person.id, name: person.name, on: true, hit: () => toggle(person.id), gone: true }))
  ];

  const names = value.map(nameOf).filter(Boolean);
  const firstGone = rows.findIndex((row) => row.gone);

  return (
    <div
      className="tp"
      ref={(node) => {
        trigger.current = node;
      }}
    >
      <button
        ref={field}
        type="button"
        className={`tp-field${invalid ? " tp-field-bad" : ""}`}
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        disabled={disabled}
        /* Pressing the field would first blur the filter, which closes the list, and the
           click would then open it again. */
        onMouseDown={(e) => open && e.preventDefault()}
        onClick={() => (open ? setOpen(false) : start())}
      >
        {names.length > 0 ? <span className="tp-names">{names.join(", ")}</span> : <span className="tp-empty">Nobody yet</span>}
      </button>

      <div className="tp-pop" popover="manual" ref={list} role="presentation">
        <input
          ref={filter}
          className="input tp-filter"
          placeholder="Search names"
          aria-label={`Search for ${label.toLowerCase()}`}
          aria-controls={listId}
          aria-activedescendant={rows[active] ? `${listId}-${active}` : undefined}
          autoComplete="off"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onBlur={(e) => {
            if (!list.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setActive((at) => (rows.length === 0 ? 0 : (at + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length));
            } else if (e.key === "Enter") {
              e.preventDefault();
              rows[active]?.hit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
              field.current?.focus();
            } else if (e.key === "Tab") setOpen(false);
          }}
        />
        <ul className="tp-list" id={listId} role="listbox" aria-multiselectable="true" aria-label={label}>
          {rows.length === 0 && <li className="tp-none">Nobody by that name</li>}
          {rows.map((row, i) => (
            <li key={row.key}>
              {i === firstGone && firstGone > -1 && <p className="tp-head">No longer on the team</p>}
              <button
                type="button"
                id={`${listId}-${i}`}
                role="option"
                aria-selected={row.on}
                className={`tp-option tp-check${i === active ? " tp-option-on" : ""}`}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  row.hit();
                  filter.current?.focus();
                }}
              >
                <span className={`tp-tick${row.on ? " tp-tick-on" : ""}`} aria-hidden="true">
                  {row.on ? "✓" : ""}
                </span>
                {row.name}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
