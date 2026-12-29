"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { matches, rankMatches, useListPopover } from "./list-popover";
import "./task-pickers.css";

/* A box you can type in that suggests as you type, in place of a <select>.
 *
 * Same shape as the task page's event box: the list opens in the top layer so it is not
 * cut off by a table that scrolls sideways or a dialog that scrolls down, Escape closes
 * only the list, and leaving the box never pulls the focus back in. */

/* A name and a company on one line, however narrow the box itself is. */
const LIST_WIDTH = 300;

export type SearchSelectOption = { value: string; label: string; note?: string };

export default function SearchSelect({
  value,
  onChange,
  options,
  label,
  placeholder = "",
  clearable = false,
  disabled = false,
  id,
  invalid = false,
  noun = "option"
}: {
  value: string;
  onChange: (value: string) => void;
  options: SearchSelectOption[];
  /** Read out instead of a caption, so the box makes sense on its own. */
  label: string;
  placeholder?: string;
  clearable?: boolean;
  disabled?: boolean;
  id?: string;
  invalid?: boolean;
  /** "event" gives "No event matches ...". */
  noun?: string;
}) {
  const chosen = useMemo(() => options.find((option) => option.value === value), [options, value]);

  /* Two events can carry the same name, so the closed box names the company as well when
     the name alone would not say which one was picked. */
  const shown = useMemo(() => {
    if (!chosen) return "";
    const twin = options.some((option) => option.value !== chosen.value && option.label === chosen.label);
    return twin && chosen.note ? `${chosen.label} (${chosen.note})` : chosen.label;
  }, [chosen, options]);

  const [text, setText] = useState(shown);
  const [open, setOpen] = useState(false);
  /* Until something is typed the whole list is offered, not just the chosen one. */
  const [typing, setTyping] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const box = useRef<HTMLInputElement>(null);

  /* Events load after the first render, so the name of what is chosen can arrive late. It
     must not land on top of what somebody is typing meanwhile. */
  const typingNow = useRef(typing);
  typingNow.current = typing;
  useEffect(() => {
    if (!typingNow.current) setText(shown);
  }, [shown]);

  const close = useCallback(() => setOpen(false), []);
  const { trigger, list } = useListPopover(open, close, LIST_WIDTH);

  const hits = useMemo(() => {
    const query = typing ? text : "";
    const found = options.filter((option) => matches(`${option.label} ${option.note ?? ""}`, query));
    return rankMatches(found, query);
  }, [options, text, typing]);

  /* A fieldset turns its inner input off; the list must not be left open over it. */
  useEffect(() => {
    if (open && box.current?.disabled) setOpen(false);
  });

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>(`[data-at="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, list]);

  const take = (option: SearchSelectOption) => {
    onChange(option.value);
    setText(option.value === value ? shown : option.label);
    setOpen(false);
    setTyping(false);
  };

  const start = () => {
    if (box.current?.disabled) return;
    setTyping(false);
    /* Enter without typing must keep the choice that is already there. */
    setActive(Math.max(0, hits.findIndex((option) => option.value === value)));
    setOpen(true);
  };

  const restore = () => {
    setText(shown);
    setOpen(false);
    setTyping(false);
  };

  /* Leaving the box must never pull the focus back into it. Text that can only mean one
     option takes it; an emptied box clears the choice where that is allowed; anything
     else leaves the old choice standing and brings its name back. */
  const leave = () => {
    if (!typing) {
      restore();
      return;
    }
    const wanted = text.trim().toLowerCase();
    if (!wanted) {
      if (clearable) {
        onChange("");
        setText("");
        setOpen(false);
        setTyping(false);
        return;
      }
      restore();
      return;
    }
    const exact = hits.filter((option) => option.label.toLowerCase() === wanted);
    const sure = exact.length === 1 ? exact[0] : hits.length === 1 ? hits[0] : undefined;
    if (sure) take(sure);
    else restore();
  };

  const clear = () => {
    onChange("");
    setText("");
    setTyping(false);
    box.current?.focus();
  };

  return (
    <div
      className="tp ss"
      ref={(node) => {
        trigger.current = node;
      }}
    >
      <input
        ref={box}
        id={id}
        /* The × takes the place of the arrow every other dropdown has. */
        className={`input tp-input ss-input${clearable && value ? "" : " select"}${invalid ? " ss-input-bad" : ""}`}
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && hits[active] ? `${listId}-${active}` : undefined}
        autoComplete="off"
        disabled={disabled}
        placeholder={placeholder}
        value={text}
        onFocus={(event) => event.currentTarget.select()}
        /* On a press and not on focus: a dialog puts the focus in its first box by itself,
           and must not open with a list hanging over it. */
        onClick={(event) => {
          if (open) return;
          event.currentTarget.select();
          start();
        }}
        onChange={(event) => {
          const next = event.target.value;
          /* After a pick or an Escape the caret is left behind the name. What is typed there is
             a new search, not more of the name. */
          setText(!typing && shown && next.startsWith(shown) ? next.slice(shown.length) : next);
          setTyping(true);
          setActive(0);
          setOpen(true);
        }}
        onBlur={leave}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) {
              start();
              return;
            }
            setActive((at) => (hits.length === 0 ? 0 : (at + (event.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length));
          } else if (event.key === "Enter") {
            if (!open) return;
            event.preventDefault();
            if (hits[active]) take(hits[active]);
          } else if (event.key === "Escape") {
            if (!open) return;
            event.preventDefault();
            event.stopPropagation();
            restore();
          } else if (event.key === "Tab" && open && typing && text.trim() && hits[active]) take(hits[active]);
        }}
      />

      {clearable && value ? (
        <button
          type="button"
          className="ss-clear hover-text"
          aria-label={`Clear ${label.toLowerCase()}`}
          disabled={disabled}
          onMouseDown={(event) => event.preventDefault()}
          onClick={clear}
        >
          ×
        </button>
      ) : null}

      {/* Clicks are kept inside: in a <label> wrapper they would otherwise carry on to the
          caption, which forwards them back to the box. */}
      <div className="tp-pop" popover="manual" ref={list} role="presentation" onClick={(event) => event.stopPropagation()}>
        <ul className="tp-list" id={listId} role="listbox" aria-label={label}>
          {open && hits.length === 0 && (
            <li className="tp-none">
              No {noun} matches “{text.trim()}”.
            </li>
          )}
          {/* Only while open: a claim form has one of these on every row. */}
          {open && hits.map((option, at) => (
            <li key={option.value || "none"}>
              <button
                type="button"
                id={`${listId}-${at}`}
                data-at={at}
                role="option"
                aria-selected={option.value === value}
                className={`tp-option ss-option${at === active ? " tp-option-on" : ""}`}
                onMouseEnter={() => setActive(at)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => take(option)}
              >
                {option.label}
                {option.note ? <span className="ss-note"> {option.note}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
