"use client";

import { useMemo, useRef, useState } from "react";
import {
  NO_FILTERS,
  directoryOptions,
  filterDirectory,
  indexEntries,
  type DirectoryEntry,
  type DirectoryFilters,
  type KindGroup,
  type Option
} from "../../lib/directory-search";

/* `toEntry` and `groups` must be module-level constants: they are memo keys. */
export function useDirectory<T extends { id: string }>(
  items: T[],
  toEntry: (item: T) => DirectoryEntry,
  groups: KindGroup[]
) {
  const [filters, setFilters] = useState<DirectoryFilters>(NO_FILTERS);
  const filtersButton = useRef<HTMLButtonElement>(null);
  const indexed = useMemo(() => indexEntries(items.map(toEntry), groups), [items, toEntry, groups]);
  const options = useMemo(() => directoryOptions(indexed), [indexed]);
  const shown = useMemo(() => {
    const byId = new Map(items.map((item) => [item.id, item]));
    return filterDirectory(indexed, filters).map((id) => byId.get(id)!);
  }, [items, indexed, filters]);

  const reset = () => setFilters(NO_FILTERS);
  /* The buttons that clear filters disappear when used, which would drop keyboard focus to
     the top of the page. The Filters button is next to them and always there. */
  const keepFocus = () => filtersButton.current?.focus();

  return {
    filtersButton,
    filters,
    options,
    shown,
    total: items.length,
    set: (change: Partial<DirectoryFilters>) => setFilters((prev) => ({ ...prev, ...change })),
    remove: (key: keyof DirectoryFilters) => {
      setFilters((prev) => ({ ...prev, [key]: NO_FILTERS[key] }));
      keepFocus();
    },
    clear: () => {
      reset();
      keepFocus();
    },
    /** Same as clear, for code that is not a click on a clear button. */
    reset
  };
}

const RATINGS = [
  { value: "4", label: "4 and above" },
  { value: "3", label: "3 and above" },
  { value: "none", label: "Not rated yet" }
];

const SORTS = [
  { value: "newest", label: "Newest first" },
  { value: "name", label: "Name A to Z" },
  { value: "name-desc", label: "Name Z to A" },
  { value: "rating", label: "Highest rated" }
];

/* The chosen value stays listed even if an edit or delete just removed the last match,
   otherwise the box would read "Any" while the filter was still on. */
const withChosen = (options: Option[], chosen: string) =>
  !chosen || options.some((o) => o.value === chosen) ? options : [...options, { value: chosen, count: 0 }];

const optionTags = (options: Option[]) =>
  options.map((o) => (
    <option key={o.value} value={o.value}>
      {o.value} ({o.count})
    </option>
  ));

type Props = {
  directory: Pick<ReturnType<typeof useDirectory>, "filtersButton" | "filters" | "options" | "total" | "set" | "remove" | "clear"> & { shown: unknown[] };
  /** Plural, lower case: "vendors". */
  noun: string;
  kindLabel: string;
  placeholder: string;
};

export default function DirectoryToolbar({ directory, noun, kindLabel, placeholder }: Props) {
  const { filtersButton, filters, options, shown, total, set, remove, clear } = directory;
  const [open, setOpen] = useState(false);

  const active = (
    [
      ["location", "Location", filters.location],
      ["kind", kindLabel, filters.kind],
      ["status", "Status", filters.status],
      ["rating", "Rating", RATINGS.find((r) => r.value === filters.rating)?.label ?? ""],
      ["addedBy", "Added by", filters.addedBy]
    ] as [keyof DirectoryFilters, string, string][]
  ).filter(([, , value]) => value);

  const changed = active.length > 0 || filters.query.trim() !== "" || filters.sort !== NO_FILTERS.sort;
  const listed = [...options.cities, ...options.areas];
  const locationGone = filters.location && !listed.some((o) => o.value === filters.location);

  return (
    <div className="dir-toolbar">
      <div className="dir-row">
        <div className="dir-search">
          <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <circle cx="8.5" cy="8.5" r="5.5" />
            <path d="M13 13l4 4" />
          </svg>
          <input
            className="input"
            type="search"
            value={filters.query}
            onChange={(event) => set({ query: event.target.value })}
            placeholder={placeholder}
            aria-label={`Search ${noun}`}
          />
        </div>
        <button
          ref={filtersButton}
          className="btn-outline hover-text"
          type="button"
          aria-expanded={open}
          aria-controls="dir-filters"
          onClick={() => setOpen((prev) => !prev)}
        >
          Filters
          {active.length > 0 ? <span className="dir-count">{active.length}</span> : null}
        </button>
        {total > 0 ? (
          <p className="dir-result" role="status">
            {shown.length === total ? `${total} ${noun}` : `Showing ${shown.length} of ${total} ${noun}`}
          </p>
        ) : null}
      </div>

      <div className="dir-filters" id="dir-filters" hidden={!open}>
        <label>
          <span>Location</span>
          <select className="input select" value={filters.location} onChange={(event) => set({ location: event.target.value })}>
            <option value="">Any location</option>
            {options.areas.length > 0 ? <optgroup label="States and regions">{optionTags(options.areas)}</optgroup> : null}
            {options.cities.length > 0 ? <optgroup label="Cities">{optionTags(options.cities)}</optgroup> : null}
            {locationGone ? <option value={filters.location}>{filters.location} (0)</option> : null}
          </select>
        </label>
        <label>
          <span>{kindLabel}</span>
          <select className="input select" value={filters.kind} onChange={(event) => set({ kind: event.target.value })}>
            <option value="">Any</option>
            {optionTags(withChosen(options.kinds, filters.kind))}
          </select>
        </label>
        <label>
          <span>Status</span>
          <select className="input select" value={filters.status} onChange={(event) => set({ status: event.target.value })}>
            <option value="">Any</option>
            <option value="Active">Active</option>
            <option value="Inactive">Inactive</option>
          </select>
        </label>
        <label>
          <span>Rating</span>
          <select className="input select" value={filters.rating} onChange={(event) => set({ rating: event.target.value })}>
            <option value="">Any</option>
            {RATINGS.map((r) => (
              <option key={r.value} value={r.value}>{r.label}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Added by</span>
          <select className="input select" value={filters.addedBy} onChange={(event) => set({ addedBy: event.target.value })}>
            <option value="">Anyone</option>
            {optionTags(withChosen(options.addedBy, filters.addedBy))}
          </select>
        </label>
        <label>
          <span>Sort by</span>
          <select className="input select" value={filters.sort} onChange={(event) => set({ sort: event.target.value })}>
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </select>
        </label>
      </div>

      {changed ? (
        <div className="dir-chips">
          {active.map(([key, label, value]) => (
            <button key={key} type="button" className="dir-chip" onClick={() => remove(key)} aria-label={`Remove filter ${label}: ${value}`}>
              {label}: {value} <span aria-hidden="true">×</span>
            </button>
          ))}
          <button type="button" className="link-button hover-text" onClick={clear}>
            Clear all
          </button>
        </div>
      ) : null}
    </div>
  );
}

/* The table row body shown when filters hide everything, which must not read like an empty list. */
export function NoMatches({ noun, onClear }: { noun: string; onClear: () => void }) {
  return (
    <div className="empty-state">
      No {noun} match your search.{" "}
      <button type="button" className="link-button hover-text" onClick={onClear}>
        Clear search and filters
      </button>
    </div>
  );
}
