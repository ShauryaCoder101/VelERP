"use client";

import { useId, useMemo, useRef, useState } from "react";
import type { PickOption } from "../../lib/event-choices";
import "./pick-list.css";

/* Tick several from a long list: a search box, the list, and what has been ticked so far.
 *
 * The ticked names sit UNDER the list on purpose. Above it, the first tick would push the
 * list down by a row while the pointer is still over it, and the second click would land
 * on the wrong name. */

/* From this many on, the list keeps one height while a search narrows it, so the search
   box does not jump about under the person typing in it. */
const TALL_FROM = 6;

export default function PickList({
  label,
  many,
  searchHint,
  options,
  value,
  onChange,
  state,
  onRetry,
  disabled = false
}: {
  label: string;
  /** what the list holds, in the plural and lower case: "vendors" */
  many: string;
  searchHint: string;
  options: PickOption[];
  value: string[];
  onChange: (ids: string[]) => void;
  state: "loading" | "ready" | "failed";
  onRetry: () => void;
  disabled?: boolean;
}) {
  const labelId = useId();
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");

  const sorted = useMemo(
    () => [...options].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base", numeric: true })),
    [options]
  );

  /* Every word typed has to turn up somewhere in the name or the note. */
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return sorted.filter((option) => {
      const hay = `${option.name} ${option.note ?? ""}`.toLowerCase();
      return words.every((word) => hay.includes(word));
    });
  }, [sorted, query]);

  const chosen = sorted.filter((option) => value.includes(option.id));

  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((other) => other !== id) : [...value, id]);

  return (
    <div className="pl" role="group" aria-labelledby={labelId}>
      <div className="pl-head">
        <span className="auth-label" id={labelId}>
          {label}
        </span>
        {state === "ready" && options.length > 0 && (
          <span className="pl-count" aria-live="polite">
            {chosen.length === 0 ? "None chosen" : `${chosen.length} chosen`}
          </span>
        )}
      </div>

      {state === "loading" ? (
        <p className="pl-list pl-says">Loading…</p>
      ) : state === "failed" ? (
        <p className="pl-list pl-says" role="alert">
          Could not load the {many}.{" "}
          <button type="button" className="link-button pl-again" onClick={onRetry}>
            Try again
          </button>
        </p>
      ) : options.length === 0 ? (
        <p className="pl-list pl-says">No {many} in the system yet.</p>
      ) : (
        <>
          <input
            ref={search}
            className="input"
            type="search"
            autoComplete="off"
            placeholder={searchHint}
            aria-label={`Search ${many}`}
            value={query}
            disabled={disabled}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className={`pl-list${options.length >= TALL_FROM ? " pl-tall" : ""}`}>
            {shown.map((option) => (
              <label key={option.id} className="pl-row">
                <input
                  type="checkbox"
                  checked={value.includes(option.id)}
                  disabled={disabled}
                  onChange={() => toggle(option.id)}
                />
                <span className="pl-name">{option.name}</span>
                {option.note && <span className="pl-note">{option.note}</span>}
              </label>
            ))}
            {shown.length === 0 && (
              <p className="pl-says">
                No {many} match “{query.trim()}”.
              </p>
            )}
          </div>
          {chosen.length > 0 && (
            <ul className="pl-tags" aria-label={`${label}: chosen`}>
              {chosen.map((option) => (
                <li key={option.id}>
                  <button
                    type="button"
                    className="pl-tag"
                    aria-label={`Remove ${option.name}`}
                    disabled={disabled}
                    onClick={() => {
                      toggle(option.id);
                      /* The button that was pressed is about to go. */
                      search.current?.focus({ preventScroll: true });
                    }}
                  >
                    <span>{option.name}</span>
                    <span aria-hidden="true">×</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
