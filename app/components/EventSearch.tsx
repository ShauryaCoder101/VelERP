"use client";

import { useMemo, useState } from "react";

/* The search bar above the phase groups, shared by the staff board and the accountant's
   own copy of it. The two pages hold different fields on an event, so each hands in the
   words its own cards are built from. */

/** Every word typed has to turn up somewhere in the event's words, in any order. */
export function eventMatches(words: (string | null | undefined)[], query: string): boolean {
  const wanted = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (wanted.length === 0) return true;
  const hay = words.filter(Boolean).join(" ").toLowerCase();
  return wanted.every((word) => hay.includes(word));
}

/** `wordsOf` must be a module-level constant: it is a memo key. */
export function useEventSearch<T>(events: T[], wordsOf: (event: T) => (string | null | undefined)[]) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => events.filter((event) => eventMatches(wordsOf(event), query)), [events, query, wordsOf]);
  return { query, setQuery, shown, total: events.length, clear: () => setQuery("") };
}

export default function EventSearch({
  query,
  onChange,
  shown,
  total
}: {
  query: string;
  onChange: (query: string) => void;
  shown: number;
  total: number;
}) {
  return (
    <div className="event-search dir-row">
      <div className="dir-search">
        <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <circle cx="8.5" cy="8.5" r="5.5" />
          <path d="M13 13l4 4" />
        </svg>
        <input
          className="input"
          type="search"
          value={query}
          onChange={(event) => onChange(event.target.value)}
          placeholder="Search by event, company, contact or phase"
          aria-label="Search events"
        />
      </div>
      <p className="dir-result" role="status">
        {shown === total ? `${total} event${total === 1 ? "" : "s"}` : `Showing ${shown} of ${total} events`}
      </p>
    </div>
  );
}

/** Shown in place of the phase groups when the search hides every event. */
export function NoEventMatches({ onClear }: { onClear: () => void }) {
  return (
    <section className="panel">
      <div className="empty-state">
        No events match your search.{" "}
        <button type="button" className="link-button hover-text" onClick={onClear}>
          Clear search
        </button>
      </div>
    </section>
  );
}
