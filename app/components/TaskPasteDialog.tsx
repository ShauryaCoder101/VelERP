"use client";

import { useCallback, useId, useMemo, useState } from "react";
import { BATCH_MAX, NOTE_MAX, TITLE_MAX, type NewTask, type TaskOptions } from "../../lib/tasks";
import { cellsFromText, draftsFromCells, type PastedCell, type TaskDraft } from "../../lib/task-paste";
import { useSubmitLock } from "../../lib/use-submit-lock";
import { EventPicker, PeoplePicker } from "./TaskPickers";
import "./task-paste.css";

/* "Paste from Excel": the bridge out of the sheet the team has been keeping.
 *
 * Two steps. First a box that does nothing but take a paste, because the rows
 * come from Excel or Sheets and the only reliable way to get them is the
 * clipboard. Then the rows as the ERP read them, every field editable, so the
 * guesses — who the names are, which event, which date — are corrected before
 * anything is saved rather than afterwards, one task at a time.
 *
 * The HTML flavour of the clipboard is preferred when it has a table in it: it
 * carries the fills, and a green row in the sheet means the work is done. It is
 * parsed into a document that is never attached to this page. */

type Props = { options: TaskOptions; today: string; onClose: () => void; onAdded: (count: number) => void };

const GREEN_GAP = 12;

const rgbOf = (value: string): [number, number, number] | null => {
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join("") : hex[1];
    return [parseInt(digits.slice(0, 2), 16), parseInt(digits.slice(2, 4), 16), parseInt(digits.slice(4, 6), 16)];
  }
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(text);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return null;
};

/** The sheet marks finished work with a green fill; every other fill means nothing here. */
const isGreen = (value: string | null | undefined) => {
  if (!value) return false;
  const rgb = rgbOf(value);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  return g > r + GREEN_GAP && g > b + GREEN_GAP;
};

/** Excel writes its fills as classes in a <style> block; Sheets writes them inline. */
const fillsByClass = (doc: Document) => {
  const out = new Map<string, string>();
  for (const style of Array.from(doc.querySelectorAll("style"))) {
    const text = style.textContent ?? "";
    const rule = /([^{}]+)\{([^}]*)\}/g;
    let found = rule.exec(text);
    while (found) {
      const colour = /background(?:-color)?\s*:\s*([^;]+)/i.exec(found[2]);
      if (colour) {
        for (const selector of found[1].split(",")) {
          const name = /\.([\w-]+)\s*$/.exec(selector.trim());
          if (name) out.set(name[1], colour[1].trim());
        }
      }
      found = rule.exec(text);
    }
  }
  return out;
};

const cellsFromHtml = (html: string): PastedCell[][] | null => {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const table = doc.querySelector("table");
  if (!table) return null;
  const byClass = fillsByClass(doc);

  const fillOf = (element: HTMLElement): string | null => {
    for (const node of [element, element.parentElement]) {
      if (!node) continue;
      const inline = node.style.backgroundColor || node.getAttribute("bgcolor");
      if (inline) return inline;
      for (const name of Array.from(node.classList)) {
        const found = byClass.get(name);
        if (found) return found;
      }
    }
    return null;
  };

  const grid: PastedCell[][] = [];
  const carry: ({ cell: PastedCell; left: number } | undefined)[] = [];

  for (const tr of Array.from(table.rows)) {
    const out: (PastedCell | undefined)[] = [];
    let col = 0;
    const carried = () => {
      while (carry[col] && carry[col]!.left > 0) {
        out[col] = { ...carry[col]!.cell };
        carry[col]!.left -= 1;
        col += 1;
      }
    };
    for (const td of Array.from(tr.cells)) {
      carried();
      const clone = td.cloneNode(true) as HTMLElement;
      for (const br of Array.from(clone.querySelectorAll("br"))) br.replaceWith(doc.createTextNode("\n"));
      const text = (clone.textContent ?? "").replace(/\u00a0/g, " ").trim();
      const cell: PastedCell = { text, done: isGreen(fillOf(td)) };
      for (let i = 0; i < Math.max(1, td.colSpan); i += 1) {
        out[col] = i === 0 ? cell : { text: "", done: cell.done };
        if (td.rowSpan > 1) carry[col] = { cell: out[col]!, left: td.rowSpan - 1 };
        col += 1;
      }
    }
    carried();
    grid.push(Array.from({ length: out.length }, (_v, i) => out[i] ?? { text: "" }));
  }
  return grid;
};

const problemsOf = (draft: TaskDraft): string[] => {
  const out: string[] = [];
  if (!draft.title.trim()) out.push("Give the task a title");
  if (draft.assigneeIds.length === 0) out.push("Choose at least one person");
  return out;
};

/** Names in the sheet that nobody here goes by. They are kept in the note, not lost. */
const strangers = (draft: TaskDraft) => (draft.unknownPeople.length > 0 ? `No ERP account: ${draft.unknownPeople.join(", ")}` : "");

export default function TaskPasteDialog({ options, today, onClose, onAdded }: Props) {
  const [drafts, setDrafts] = useState<TaskDraft[] | null>(null);
  const [dropped, setDropped] = useState(0);
  /* Which rows came in unticked because the sheet had them as finished. */
  const [finished, setFinished] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  /* What the server would not take, by row. */
  const [wrong, setWrong] = useState<Record<string, string>>({});
  const [asking, setAsking] = useState(false);
  const { busy, run } = useSubmitLock();
  const titleId = useId();
  /* React only honours autoFocus on form fields, and Ctrl+V should work straight away. */
  const dropBox = useCallback((node: HTMLDivElement | null) => node?.focus(), []);

  const change = (key: string, patch: Partial<TaskDraft>) =>
    setDrafts((rows) => rows?.map((row) => (row.key === key ? { ...row, ...patch } : row)) ?? rows);

  const take = (cells: PastedCell[][]) => {
    const read = draftsFromCells(cells, options, today);
    setDropped(read.dropped);
    setFinished(new Set(read.filter((row) => !row.include).map((row) => row.key)));
    setError(read.length === 0 ? "Nothing in that paste looked like a task." : "");
    setDrafts(read.length === 0 ? null : read);
  };

  const onPaste = (event: React.ClipboardEvent) => {
    event.preventDefault();
    const html = event.clipboardData.getData("text/html");
    const fromHtml = html ? cellsFromHtml(html) : null;
    if (fromHtml && fromHtml.length > 0) {
      take(fromHtml);
      return;
    }
    const text = event.clipboardData.getData("text/plain");
    if (!text.trim()) {
      setError("The clipboard was empty. Copy the rows in the sheet first.");
      return;
    }
    take(cellsFromText(text));
  };

  const ticked = useMemo(() => (drafts ?? []).filter((draft) => draft.include), [drafts]);
  const blocked = ticked.length === 0 || ticked.some((draft) => problemsOf(draft).length > 0);

  const leave = () => {
    if (drafts && drafts.length > 0 && !asking) setAsking(true);
    else onClose();
  };

  const save = () =>
    run(async () => {
      setError("");
      setWrong({});
      const body: NewTask[] = ticked.map((draft) => ({
        id: draft.key,
        title: draft.title.trim(),
        ...(draft.event.eventId ? { eventId: draft.event.eventId } : {}),
        ...(draft.event.eventLabel ? { eventLabel: draft.event.eventLabel } : {}),
        assigneeIds: draft.assigneeIds,
        due: draft.due,
        status: draft.status,
        note: [draft.note.trim(), strangers(draft)].filter(Boolean).join(". ").slice(0, NOTE_MAX) || null
      }));
      try {
        const res = await fetch("/api/tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tasks: body })
        });
        if (!res.ok) {
          const text = await res.text();
          /* The server counts the rows it was sent, which leaves out the unticked ones. */
          const row = /^Task (\d+): (.*)$/.exec(text);
          const draft = row ? ticked[Number(row[1]) - 1] : undefined;
          if (row && draft) setWrong({ [draft.key]: row[2] });
          setError(row && draft ? `“${draft.title.trim()}”: ${row[2]}` : text || "The tasks could not be added.");
          return;
        }
        onAdded(body.length);
      } catch {
        setError("The tasks could not be added. Check the connection and try again.");
      }
    });

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && leave()}>
      <div
        className={`modal-card tpd${drafts ? " tpd-wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          leave();
        }}
      >
        <h2 id={titleId}>Paste from Excel</h2>

        {!drafts ? (
          <>
            <div className="tpd-drop" tabIndex={0} ref={dropBox} onPaste={onPaste} role="group" aria-label="Paste the rows here">
              <p className="tpd-drop-line">Copy the rows in Excel or Google Sheets, then click here and press Ctrl+V.</p>
              <p className="muted">
                It reads four columns: the task, who is on it, where it stands, and the date. Day headings are skipped.
              </p>
            </div>
            {error && (
              <div className="auth-error" role="alert">
                {error}
              </div>
            )}
            <div className="modal-actions">
              <button className="btn-outline" type="button" onClick={onClose}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="tpd-bar">
              <p className="tpd-count">
                {drafts.length === 1 ? "1 row found" : `${drafts.length} rows found`}, {ticked.length} ticked
              </p>
              <div className="tpd-links">
                <button
                  className="link-button"
                  type="button"
                  onClick={() => setDrafts((rows) => rows?.map((row) => ({ ...row, include: true })) ?? rows)}
                >
                  Tick all
                </button>
                <button
                  className="link-button"
                  type="button"
                  onClick={() => setDrafts((rows) => rows?.map((row) => ({ ...row, include: false })) ?? rows)}
                >
                  Tick none
                </button>
              </div>
            </div>
            {dropped > 0 && (
              <p className="muted">
                {dropped === 1 ? "1 row past the first" : `${dropped} rows past the first`} {BATCH_MAX} were left out. Paste them
                separately.
              </p>
            )}

            <div className="tpd-rows">
              <div className="tpd-head tpd-row" aria-hidden="true">
                <span>Add</span>
                <span>Event</span>
                <span>Task</span>
                <span>POC</span>
                <span>Deadline</span>
                <span>Status</span>
                <span>Note</span>
              </div>
              {drafts.map((draft) => {
                const problems = draft.include ? problemsOf(draft) : [];
                const unknown = strangers(draft);
                const say = draft.include
                  ? [...problems, wrong[draft.key], unknown && `${unknown} (kept in the note)`, ...draft.guessedPeople].filter(Boolean).join(" · ")
                  : finished.has(draft.key)
                    ? "Looks finished"
                    : "";
                return (
                  <div key={draft.key} className={`tpd-row${problems.length > 0 ? " tpd-row-bad" : ""}`}>
                    <div className="tpd-cell tpd-tick" data-label="Add">
                      <label className="checkbox-option">
                        <input
                          type="checkbox"
                          checked={draft.include}
                          disabled={busy}
                          onChange={(e) => change(draft.key, { include: e.target.checked })}
                        />
                        <span className="tpd-tick-text">{draft.include ? "Add" : "Skip"}</span>
                      </label>
                    </div>
                    <div className="tpd-cell tpd-event" data-label="Event">
                      <EventPicker
                        value={draft.event}
                        onChange={(event) => change(draft.key, { event })}
                        events={options.events}
                        label={`Event for “${draft.title}”`}
                        disabled={busy}
                      />
                    </div>
                    <div className="tpd-cell tpd-title" data-label="Task">
                      <input
                        className="input"
                        value={draft.title}
                        maxLength={TITLE_MAX}
                        aria-label="Task"
                        disabled={busy}
                        onChange={(e) => change(draft.key, { title: e.target.value })}
                      />
                    </div>
                    <div className="tpd-cell tpd-people" data-label="POC">
                      <PeoplePicker
                        value={draft.assigneeIds}
                        onChange={(assigneeIds) => change(draft.key, { assigneeIds, unknownPeople: [], guessedPeople: [] })}
                        people={options.people}
                        label={`Who is responsible for “${draft.title}”`}
                        invalid={problems.includes("Choose at least one person")}
                        disabled={busy}
                      />
                    </div>
                    <div className="tpd-cell tpd-due" data-label="Deadline">
                      <input
                        className="input"
                        type="date"
                        value={draft.due ?? ""}
                        aria-label="Deadline"
                        disabled={busy}
                        onChange={(e) => change(draft.key, { due: e.target.value || null })}
                      />
                    </div>
                    <div className="tpd-cell tpd-status" data-label="Status">
                      <select
                        className="input select"
                        value={draft.status}
                        aria-label="Status"
                        disabled={busy}
                        onChange={(e) => change(draft.key, { status: e.target.value as TaskDraft["status"] })}
                      >
                        <option value="TBD">TBD</option>
                        <option value="WAITING_CLIENT">Waiting on the client</option>
                      </select>
                    </div>
                    <div className="tpd-cell tpd-note" data-label="Note">
                      <input
                        className="input"
                        value={draft.note}
                        aria-label="Note"
                        disabled={busy}
                        onChange={(e) => change(draft.key, { note: e.target.value })}
                      />
                    </div>
                    {say && <p className="tpd-say">{say}</p>}
                  </div>
                );
              })}
            </div>

            {error && (
              <div className="auth-error" role="alert">
                {error}
              </div>
            )}

            {asking ? (
              <div className="tpd-ask">
                <p>Close without adding these rows?</p>
                <div className="modal-actions">
                  <button className="btn-outline" type="button" onClick={() => setAsking(false)}>
                    Keep them
                  </button>
                  <button className="btn-danger" type="button" onClick={onClose}>
                    Close
                  </button>
                </div>
              </div>
            ) : (
              <div className="modal-actions">
                <button className="btn-outline" type="button" disabled={busy} onClick={leave}>
                  Cancel
                </button>
                <button className="btn-primary" type="button" disabled={busy || blocked} onClick={() => void save()}>
                  {busy ? "Adding…" : `Add ${ticked.length} ${ticked.length === 1 ? "task" : "tasks"}`}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
