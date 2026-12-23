"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  INTERNAL,
  NOTE_MAX,
  TITLE_MAX,
  addDays,
  formatDay,
  statusLabel,
  type TaskHistoryEntry,
  type TaskOptions,
  type TaskRow
} from "../../lib/tasks";
import { useSubmitLock } from "../../lib/use-submit-lock";
import { EventPicker, PeoplePicker, type EventChoice } from "./TaskPickers";
import "./tasks.css";

/** "Thu 24 Dec". */
export const niceDay = (day: string, today?: string) => formatDay(day, today).replace(",", "");

const atText = (at: string) =>
  new Date(at).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit"
  });

/** Saves something and says what went wrong, or null. A lost connection is an answer too. */
export async function send(url: string, method: "POST" | "PATCH" | "DELETE", body: unknown, failed: string): Promise<string | null> {
  try {
    const response = await fetch(url, {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    });
    return response.ok ? null : (await response.text()) || failed;
  } catch {
    return `${failed} Check your internet connection and try again.`;
  }
}

/* Escape, the backdrop and where the focus goes back to, for both dialogs here. A dialog
   with something typed in it asks before it throws that away. */
function useDialogShell({ busy, dirty, onClose }: { busy: boolean; dirty: boolean; onClose: () => void }) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    cardRef.current?.querySelector<HTMLElement>("input, textarea, select, button")?.focus();
    return () => previous?.focus?.();
  }, []);

  const tryClose = useMemo(
    () => () => {
      if (busy) return;
      if (dirty) setAsking(true);
      else onClose();
    },
    [busy, dirty, onClose]
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") tryClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tryClose]);

  return { cardRef, asking, tryClose, keep: () => setAsking(false) };
}

function DiscardLine({ onDiscard, onKeep }: { onDiscard: () => void; onKeep: () => void }) {
  return (
    <p className="tl-discard" role="alert">
      You have typed something that is not saved.{" "}
      <button type="button" className="link-button hover-text" onClick={onDiscard}>
        Discard it
      </button>{" "}
      or{" "}
      <button type="button" className="link-button hover-text" onClick={onKeep}>
        keep writing
      </button>
      .
    </p>
  );
}

/* ── Other reason ─────────────────────────────────────────── */

type Reappear = "tomorrow" | "later" | "never";

export function OtherReasonDialog({
  task,
  today,
  onClose,
  onSaved
}: {
  task: TaskRow;
  today: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [choice, setChoice] = useState<Reappear>("tomorrow");
  const [laterDay, setLaterDay] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const { busy, run } = useSubmitLock();
  const titleId = useId();
  const dirty = note.trim() !== "";
  const { cardRef, asking, tryClose, keep } = useDialogShell({ busy, dirty, onClose });

  const complete = note.trim() !== "" && (choice !== "later" || laterDay !== "");

  const save = () =>
    run(async () => {
      setError("");
      const reappearOn = choice === "tomorrow" ? addDays(today, 1) : choice === "later" ? laterDay : null;
      const problem = await send(
        `/api/tasks/${task.id}/updates`,
        "POST",
        { status: "OTHER", note: note.trim(), reappearOn },
        "Could not save this."
      );
      if (problem) {
        setError(problem);
        return;
      }
      onSaved();
    });

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={tryClose}
    >
      <div className="modal-card" ref={cardRef} onClick={(event) => event.stopPropagation()}>
        <h3 id={titleId}>Should this task reappear tomorrow?</h3>
        <p className="muted">{task.title}</p>

        <label className="tl-radio">
          <input
            type="radio"
            name="reappear"
            checked={choice === "tomorrow"}
            onChange={() => setChoice("tomorrow")}
            disabled={busy}
          />
          <span>Yes, tomorrow</span>
        </label>
        <label className="tl-radio">
          <input
            type="radio"
            name="reappear"
            checked={choice === "later"}
            onChange={() => setChoice("later")}
            disabled={busy}
          />
          <span>Yes, on a later date</span>
        </label>
        {choice === "later" ? (
          <input
            className="input tl-radio-date"
            type="date"
            value={laterDay}
            min={addDays(today, 2)}
            onChange={(event) => setLaterDay(event.target.value)}
            aria-label="Date it comes back"
            disabled={busy}
          />
        ) : null}
        <label className="tl-radio">
          <input
            type="radio"
            name="reappear"
            checked={choice === "never"}
            onChange={() => setChoice("never")}
            disabled={busy}
          />
          <span>No, take it off the list</span>
        </label>

        <label className="auth-label" htmlFor={`${titleId}-note`}>
          Reason (required)
        </label>
        <textarea
          id={`${titleId}-note`}
          className="input textarea"
          rows={3}
          value={note}
          maxLength={NOTE_MAX}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Why is this task not moving today?"
          disabled={busy}
        />

        {error ? (
          <p className="auth-error" role="alert">
            {error}
          </p>
        ) : null}
        {asking ? <DiscardLine onDiscard={onClose} onKeep={keep} /> : null}

        <div className="modal-actions">
          <button className="btn-outline hover-text" type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn-primary" type="button" onClick={save} disabled={busy || !complete}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── One task ─────────────────────────────────────────────── */

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

export function TaskDetailDialog({
  task,
  day,
  today,
  options,
  onClose,
  onChanged
}: {
  task: TaskRow;
  day: string;
  today: string;
  options: TaskOptions | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const past = day < today;
  const startEvent: EventChoice = {
    eventId: task.eventId,
    eventLabel: task.eventId || task.eventName === INTERNAL ? null : task.eventName
  };
  const startPeople = task.people.map((person) => person.id);

  const [history, setHistory] = useState<TaskHistoryEntry[] | null>(null);
  const [historyError, setHistoryError] = useState("");
  const [note, setNote] = useState("");
  const [event, setEvent] = useState<EventChoice>(startEvent);
  const [title, setTitle] = useState(task.title);
  const [people, setPeople] = useState<string[]>(startPeople);
  const [due, setDue] = useState(task.due ?? "");
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const { busy: noting, run: runNote } = useSubmitLock();
  const { busy: saving, run: runSave } = useSubmitLock();
  const { busy: deleting, run: runDelete } = useSubmitLock();
  const busy = noting || saving || deleting;
  const titleId = useId();

  useEffect(() => {
    let live = true;
    fetch(`/api/tasks/${task.id}`)
      .then(async (response) => {
        if (!response.ok) throw new Error((await response.text()) || "Could not load the history.");
        return response.json();
      })
      .then((body) => live && setHistory(body.history ?? []))
      .catch((problem: Error) => live && setHistoryError(problem.message));
    return () => {
      live = false;
    };
  }, [task.id]);

  const eventChanged = event.eventId !== startEvent.eventId || (event.eventLabel ?? "") !== (startEvent.eventLabel ?? "");
  const changed = eventChanged || title.trim() !== task.title || !sameIds(people, startPeople) || due !== (task.due ?? "");

  const { cardRef, asking, tryClose, keep } = useDialogShell({ busy, dirty: note.trim() !== "" || changed, onClose });

  /* Two things can be saved here. Saving one keeps the dialog open while the other is
     still waiting, so nothing typed is thrown away. */
  const addNote = () =>
    runNote(async () => {
      setError("");
      const problem = await send(`/api/tasks/${task.id}/updates`, "POST", { note: note.trim() }, "Could not save the update.");
      if (problem) {
        setError(problem);
        return;
      }
      setNote("");
      onChanged();
      if (!changed) onClose();
    });

  const saveEdits = () =>
    runSave(async () => {
      setError("");
      const body: Record<string, unknown> = {};
      if (title.trim() !== task.title) body.title = title.trim();
      if (!sameIds(people, startPeople)) body.assigneeIds = people;
      if (due !== (task.due ?? "")) body.due = due || null;
      if (eventChanged) {
        body.eventId = event.eventId;
        body.eventLabel = event.eventId ? null : event.eventLabel;
      }
      const problem = await send(`/api/tasks/${task.id}`, "PATCH", body, "Could not save the changes.");
      if (problem) {
        setError(problem);
        return;
      }
      onChanged();
      if (note.trim() === "") onClose();
    });

  const remove = () =>
    runDelete(async () => {
      setError("");
      const problem = await send(`/api/tasks/${task.id}`, "DELETE", undefined, "Could not delete this task.");
      if (problem) {
        setError(problem);
        return;
      }
      onChanged();
      onClose();
    });

  const historyList = (
    <div className="tl-history">
      <h4 className="tl-sub">History</h4>
      {historyError ? (
        <p className="auth-error">{historyError}</p>
      ) : !history ? (
        <div className="skeleton skeleton-text medium" />
      ) : history.length === 0 ? (
        <p className="muted">Nothing has happened to this task yet.</p>
      ) : (
        history.map((entry) => (
          <div key={entry.id} className="history-item">
            <div>
              <strong>{entry.by ?? "Someone"}</strong> · {atText(entry.at)}
            </div>
            {entry.status ? <div>{statusLabel(entry.status)}</div> : null}
            {entry.change ? <div className="muted">{entry.change}</div> : null}
            {entry.note ? <div>{entry.note}</div> : null}
            {entry.reappearOn ? <div className="muted">Back on {niceDay(entry.reappearOn, today)}</div> : null}
          </div>
        ))
      )}
    </div>
  );

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={tryClose}>
      <div className="modal-card tl-detail" ref={cardRef} onClick={(click) => click.stopPropagation()}>
        <h3 id={titleId}>{task.title}</h3>
        <p className="muted">
          #{task.number} · {task.eventName} · added by {task.createdBy.name}
        </p>

        {past ? (
          <>
            <p className="muted">This is how the task stood on {niceDay(day, today)}. Go to today to change it.</p>
            {historyList}
            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={onClose}>
                Close
              </button>
            </div>
          </>
        ) : (
          <>
            <label className="auth-label" htmlFor={`${titleId}-note`}>
              Add an update
            </label>
            <textarea
              id={`${titleId}-note`}
              className="input textarea"
              rows={3}
              value={note}
              maxLength={NOTE_MAX}
              onChange={(change) => setNote(change.target.value)}
              placeholder="What happened with this task?"
              disabled={busy}
            />
            <p className="muted">This replaces the note people see in the list. The old one stays in the history.</p>
            <div className="tl-actions">
              <button
                className="btn-outline hover-text"
                type="button"
                onClick={addNote}
                disabled={busy || note.trim() === ""}
              >
                {noting ? "Saving…" : "Save update"}
              </button>
            </div>

            <h4 className="tl-sub">Details</h4>
            <label className="auth-label" htmlFor={`${titleId}-title`}>
              Task
            </label>
            <input
              id={`${titleId}-title`}
              className="input"
              value={title}
              maxLength={TITLE_MAX}
              onChange={(change) => setTitle(change.target.value)}
              disabled={busy}
            />
            <label className="auth-label">Event</label>
            <EventPicker
              value={event}
              onChange={setEvent}
              events={options?.events ?? []}
              label="Event"
              disabled={busy}
            />
            <label className="auth-label">POC</label>
            <PeoplePicker
              value={people}
              onChange={setPeople}
              people={options?.people ?? []}
              former={task.people.filter((person) => !person.active)}
              label="People responsible"
              disabled={busy}
            />
            <label className="auth-label" htmlFor={`${titleId}-due`}>
              Deadline
            </label>
            <input
              id={`${titleId}-due`}
              className="input"
              type="date"
              value={due}
              onChange={(change) => setDue(change.target.value)}
              disabled={busy}
            />
            <div className="tl-actions">
              <button
                className="btn-primary"
                type="button"
                onClick={saveEdits}
                disabled={busy || !changed || title.trim() === "" || people.length === 0}
              >
                {saving ? "Saving…" : "Save"}
              </button>
            </div>

            {historyList}

            {task.canDelete ? (
              <div className="tl-delete">
                {confirmDelete ? (
                  <>
                    <p className="muted">Delete this task? It comes off everyone&apos;s list.</p>
                    <div className="tl-actions">
                      <button
                        className="btn-outline hover-text"
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        disabled={busy}
                      >
                        Keep it
                      </button>
                      <button className="btn-danger" type="button" onClick={remove} disabled={busy}>
                        {deleting ? "Deleting…" : "Yes, delete"}
                      </button>
                    </div>
                  </>
                ) : (
                  <button
                    className="link-button hover-text"
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    disabled={busy}
                  >
                    Delete task
                  </button>
                )}
              </div>
            ) : (
              <p className="muted">
                Only {task.createdBy.name}, who added it, or the Managing Director can delete this task.
              </p>
            )}

            {error ? (
              <p className="auth-error" role="alert">
                {error}
              </p>
            ) : null}
            {asking ? <DiscardLine onDiscard={onClose} onKeep={keep} /> : null}

            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={tryClose} disabled={busy}>
                Close
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
