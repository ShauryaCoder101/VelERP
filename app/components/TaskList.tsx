"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  TASK_STATUSES,
  TITLE_MAX,
  addDays,
  compareTasks,
  dayInIndia,
  isClosed,
  isOverdue,
  statusLabel,
  type TaskListResponse,
  type TaskOptions,
  type TaskRow,
  type TaskStart,
  type TaskStatus
} from "../../lib/tasks";
import { newClientId } from "../../lib/client-id";
import { useSubmitLock } from "../../lib/use-submit-lock";
import { EventPicker, PeoplePicker, type EventChoice } from "./TaskPickers";
import TaskPasteDialog from "./TaskPasteDialog";
import { OtherReasonDialog, TaskDetailDialog, niceDay, send } from "./TaskDialogs";
import "./tasks.css";

type PickKey = "all" | "overdue" | TaskStatus;

const PICKS: { key: PickKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "overdue", label: "Past the deadline" },
  { key: "TBD", label: "TBD" },
  { key: "WAITING_CLIENT", label: "Waiting on the client" },
  { key: "LOST", label: "Lost" },
  { key: "OTHER", label: "Other reason" },
  { key: "COMPLETED", label: "Completed" }
];

const INTERNAL_EVENT: EventChoice = { eventId: null, eventLabel: null };

/** The key the event box uses: the event's id, or its typed name when it has no card. */
const eventKeyOf = (task: TaskRow) => task.eventId ?? `name:${task.eventName}`;

const deadlineText = (task: TaskRow, day: string, today: string) => {
  if (!task.due) return { text: "No deadline", late: "" };
  const text = task.due === day ? "Today" : niceDay(task.due, today);
  if (!isOverdue(task, day)) return { text, late: "" };
  const late = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${task.due}T00:00:00Z`)) / 86_400_000);
  return { text, late: late === 1 ? "1 day late" : `${late} days late` };
};

/** What an "Other reason" row says about coming back, while it is still away. */
const comebackText = (task: TaskRow, day: string, today: string) => {
  if (task.status !== "OTHER") return "";
  if (!task.reappearOn) return "Comes off the list tomorrow";
  if (task.reappearOn <= day) return "";
  return task.reappearOn === addDays(day, 1) ? "Back tomorrow" : `Back on ${niceDay(task.reappearOn, today)}`;
};

/* Excel reads a leading =, +, - or @ as a formula. */
const csvCell = (value: string) => {
  const safe = /^[=+\-@\t]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
};

const download = (tasks: TaskRow[], day: string) => {
  const rows = [
    ["Event", "Task", "POC", "Deadline", "Status", "Note", "Added by"],
    ...tasks.map((task) => [
      task.eventName,
      task.title,
      task.people.map((person) => person.name).join(", "),
      task.due ?? "",
      statusLabel(task.status),
      task.note ?? "",
      task.createdBy.name
    ])
  ];
  const body = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([`\ufeff${body}`], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `tasks-${day}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export default function TaskList({ start }: { start: TaskStart }) {
  /* Empty means today, so a page left open overnight asks for the new day when it reloads. */
  const [wantDay, setWantDay] = useState(start.day);
  const [data, setData] = useState<TaskListResponse | null>(null);
  const [options, setOptions] = useState<TaskOptions | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [pick, setPick] = useState<PickKey>("all");
  const [query, setQuery] = useState("");
  const [person, setPerson] = useState(start.mine ? "me" : "");
  const [eventKey, setEventKey] = useState(start.event);

  const [newEvent, setNewEvent] = useState<EventChoice>(INTERNAL_EVENT);
  const [newTitle, setNewTitle] = useState("");
  const [newPeople, setNewPeople] = useState<string[]>([]);
  const [newDue, setNewDue] = useState("");
  const [newId, setNewId] = useState(() => newClientId());
  const [addError, setAddError] = useState("");
  const [addMissing, setAddMissing] = useState<string[]>([]);
  const [addOpen, setAddOpen] = useState(false);
  const titleBox = useRef<HTMLInputElement>(null);

  const [otherTask, setOtherTask] = useState<TaskRow | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pending, setPending] = useState<Record<string, TaskStatus>>({});
  const [rowError, setRowError] = useState<Record<string, string>>({});

  const { busy: adding, run: runAdd } = useSubmitLock();
  /* The boxes are locked while a task is being added, and a locked box cannot take the
     cursor, so it goes back once they open again. */
  const backToTitle = useRef(false);
  useEffect(() => {
    if (adding || !backToTitle.current) return;
    backToTitle.current = false;
    titleBox.current?.focus();
  }, [adding]);
  const { busy: moving, run: runMove } = useSubmitLock();

  const request = useRef(0);
  const loadedAt = useRef(0);
  const dialogOpen = !!otherTask || !!detailId || pasteOpen;
  const dialogRef = useRef(dialogOpen);
  dialogRef.current = dialogOpen;

  const load = useCallback(
    async (silent: boolean) => {
      const mine = ++request.current;
      if (!silent) setLoading(true);
      try {
        const response = await fetch(wantDay ? `/api/tasks?day=${wantDay}` : "/api/tasks");
        if (mine !== request.current) return;
        if (!response.ok) {
          const text = (await response.text()) || "Could not load the tasks.";
          if (mine === request.current && !silent) setLoadError(text);
          return;
        }
        const body: TaskListResponse = await response.json();
        if (mine !== request.current) return;
        setData(body);
        setLoadError("");
      } catch {
        if (mine === request.current && !silent) setLoadError("Could not load the tasks.");
      } finally {
        if (mine === request.current) {
          loadedAt.current = Date.now();
          if (!silent) setLoading(false);
        }
      }
    },
    [wantDay]
  );

  useEffect(() => {
    load(false);
  }, [load]);

  useEffect(() => {
    fetch("/api/tasks/options")
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => body && setOptions(body))
      .catch(() => {});
  }, []);

  /* Someone comes back to the tab after a meeting: the list should already be right. */
  useEffect(() => {
    const refresh = () => {
      if (dialogRef.current || document.visibilityState === "hidden") return;
      if (Date.now() - loadedAt.current < 30_000) return;
      load(true);
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  /* A page left open past midnight moves on to the new day by itself. */
  const loadedDay = data?.today;
  useEffect(() => {
    const timer = setInterval(() => {
      if (!loadedDay || dayInIndia() === loadedDay) return;
      if (dialogRef.current || document.visibilityState === "hidden") return;
      load(true);
    }, 60_000);
    return () => clearInterval(timer);
  }, [load, loadedDay]);

  const today = data?.today ?? dayInIndia();
  const day = data?.day ?? (wantDay || today);
  const onToday = day === today;
  const tasks = useMemo(() => (data ? [...data.tasks].sort(compareTasks) : []), [data]);

  const statusOf = (task: TaskRow) => pending[task.id] ?? task.status;

  const people = useMemo(() => {
    const counts = new Map<string, { name: string; open: number }>();
    for (const task of tasks) {
      for (const member of task.people) {
        const seen = counts.get(member.id) ?? { name: member.name, open: 0 };
        if (!isClosed(task)) seen.open += 1;
        counts.set(member.id, seen);
      }
    }
    return [...counts.entries()]
      .map(([id, seen]) => ({ id, ...seen }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [tasks]);

  const events = useMemo(() => {
    const seen = new Map<string, string>();
    for (const task of tasks) seen.set(eventKeyOf(task), task.eventName);
    return [...seen.entries()]
      .map(([key, name]) => ({ key, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [tasks]);

  /* Everything except the status buttons, so those can count what is left for them. */
  const narrowed = useMemo(() => {
    const words = query.trim().toLowerCase();
    return tasks.filter((task) => {
      if (person === "me" && !task.people.some((member) => member.id === data?.me)) return false;
      if (person && person !== "me" && !task.people.some((member) => member.id === person)) return false;
      if (eventKey && eventKeyOf(task) !== eventKey) return false;
      if (!words) return true;
      const hay = [
        task.title,
        task.eventName,
        task.note ?? "",
        `#${task.number}`,
        ...task.people.map((member) => member.name),
        task.createdBy.name
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(words);
    });
  }, [tasks, query, person, eventKey, data?.me]);

  const matches = (task: TaskRow, key: PickKey) =>
    key === "all" ? true : key === "overdue" ? isOverdue(task, day) : task.status === key;

  const counts = useMemo(() => {
    const out = {} as Record<PickKey, number>;
    for (const entry of PICKS) out[entry.key] = narrowed.filter((task) => matches(task, entry.key)).length;
    return out;
  }, [narrowed, day]);

  const shown = useMemo(() => narrowed.filter((task) => matches(task, pick)), [narrowed, pick, day]);

  const filtered = pick !== "all" || query.trim() !== "" || person !== "" || eventKey !== "";
  const clearFilters = () => {
    setPick("all");
    setQuery("");
    setPerson("");
    setEventKey("");
  };

  const detail = detailId ? [...tasks, ...(data?.later ?? [])].find((task) => task.id === detailId) ?? null : null;

  const goDay = (next: string) => {
    setWantDay(next === today ? "" : next);
    setPending({});
    setRowError({});
  };

  const saveStatus = async (task: TaskRow, status: TaskStatus) => {
    setPending((prev) => ({ ...prev, [task.id]: status }));
    setRowError((prev) => ({ ...prev, [task.id]: "" }));
    const problem = await send(`/api/tasks/${task.id}/updates`, "POST", { status }, "Could not save the status.");
    if (problem) setRowError((prev) => ({ ...prev, [task.id]: problem }));
    else await load(true);
    setPending((prev) => {
      const next = { ...prev };
      delete next[task.id];
      return next;
    });
  };

  const onStatusPicked = (task: TaskRow, status: TaskStatus) => {
    if (status === statusOf(task)) return;
    if (status === "OTHER") {
      setOtherTask(task);
      return;
    }
    saveStatus(task, status);
  };

  const bringBack = (task: TaskRow, thenToday: boolean) =>
    runMove(async () => {
      const problem = await send(`/api/tasks/${task.id}/updates`, "POST", { status: "TBD" }, "Could not bring it back.");
      if (problem) {
        setRowError((prev) => ({ ...prev, [task.id]: problem }));
        return;
      }
      if (thenToday) goDay(today);
      else await load(true);
    });

  const add = () =>
    runAdd(async () => {
      const title = newTitle.trim();
      const missing: string[] = [];
      if (!title) missing.push("a task");
      if (newPeople.length === 0) missing.push("a POC");
      setAddMissing(missing);
      if (missing.length > 0) {
        setAddError("");
        return;
      }
      setAddError("");
      const problem = await send(
        "/api/tasks",
        "POST",
        {
          tasks: [
            {
              id: newId,
              title,
              eventId: newEvent.eventId,
              eventLabel: newEvent.eventId ? null : newEvent.eventLabel,
              assigneeIds: newPeople,
              due: newDue || null
            }
          ]
        },
        "Could not add the task."
      );
      if (problem) {
        setAddError(problem);
        return;
      }
      setAddMissing([]);
      setNewTitle("");
      setNewPeople([]);
      setNewDue("");
      setNewId(newClientId());
      backToTitle.current = true;
      await load(true);
    });

  const skeleton = (
    <>
      {[1, 2, 3, 4, 5].map((row) => (
        <tr key={row}>
          {[0, 1, 2, 3, 4].map((cell) => (
            <td key={cell}>
              <div className="skeleton skeleton-cell" style={{ width: cell === 1 ? 220 : 110, height: 14 }} />
            </td>
          ))}
        </tr>
      ))}
    </>
  );

  const addRow = (
    <tr className={`tl-add${addOpen ? " tl-add-open" : ""}`}>
      <td data-label="Event">
        <EventPicker
          value={newEvent}
          onChange={setNewEvent}
          events={options?.events ?? []}
          label="Event for the new task"
          disabled={adding}
        />
      </td>
      <td data-label="Task">
        <input
          ref={titleBox}
          className="input"
          value={newTitle}
          maxLength={TITLE_MAX}
          onChange={(change) => setNewTitle(change.target.value)}
          onKeyDown={(key) => {
            if (key.key === "Enter") {
              key.preventDefault();
              add();
            }
          }}
          placeholder="What has to be done"
          aria-label="New task"
          disabled={adding}
        />
      </td>
      <td data-label="POC">
        <PeoplePicker
          value={newPeople}
          onChange={setNewPeople}
          people={options?.people ?? []}
          label="Who is responsible"
          invalid={addMissing.includes("a POC")}
          disabled={adding}
        />
      </td>
      <td data-label="Deadline">
        <input
          className="input"
          type="date"
          value={newDue}
          onChange={(change) => setNewDue(change.target.value)}
          aria-label="Deadline for the new task"
          disabled={adding}
        />
      </td>
      <td data-label="">
        <button className="btn-primary" type="button" onClick={add} disabled={adding}>
          {adding ? "Adding…" : "Add"}
        </button>
        {addMissing.length > 0 || addError ? (
          <p className="auth-error" role="alert">
            {addMissing.length > 0 ? `Add ${addMissing.join(" and ")}.` : addError}
          </p>
        ) : null}
      </td>
    </tr>
  );

  return (
    <>
      <section className="page-header">
        <div>
          <h1>Tasks</h1>
          <p>Everything the team is working on today, and what is still open from before. Anyone can add or change a task.</p>
        </div>
      </section>

      {data?.mailFailed ? (
        <p className="muted tl-mail">Your 1 pm task email could not be sent today. Everything in it is on this page.</p>
      ) : null}

      <section className="panel">
        <div className="tl-daybar">
          <button
            className="btn-outline hover-text"
            type="button"
            onClick={() => goDay(addDays(day, -1))}
            disabled={loading || (!!data && day <= data.firstDay)}
            aria-label="Previous day"
          >
            ←
          </button>
          <strong className="tl-day">{onToday ? `Today, ${niceDay(day, today)}` : niceDay(day, today)}</strong>
          <button
            className="btn-outline hover-text"
            type="button"
            onClick={() => goDay(addDays(day, 1))}
            disabled={loading || onToday}
            aria-label="Next day"
          >
            →
          </button>
          <input
            className="input tl-daypick"
            type="date"
            value={day}
            min={data?.firstDay ?? day}
            max={today}
            onChange={(change) => change.target.value && goDay(change.target.value)}
            aria-label="Go to a day"
          />
          {!onToday ? (
            <button className="link-button hover-text" type="button" onClick={() => goDay(today)}>
              Back to today
            </button>
          ) : null}
        </div>

        <div className="tl-picks">
          {PICKS.map((entry) => (
            <button
              key={entry.key}
              type="button"
              className="tl-pick"
              aria-pressed={pick === entry.key}
              onClick={() => setPick(entry.key)}
            >
              {entry.label} <span className="tl-pick-count">{counts[entry.key] ?? 0}</span>
            </button>
          ))}
        </div>

        <div className="tl-tools">
          <input
            className="input tl-search"
            type="search"
            value={query}
            onChange={(change) => setQuery(change.target.value)}
            placeholder="Search a task, event, person, note or #12"
            aria-label="Search tasks"
          />
          <select
            className="input select"
            value={person}
            onChange={(change) => setPerson(change.target.value)}
            aria-label="Whose tasks"
          >
            <option value="">Everyone</option>
            <option value="me">My tasks</option>
            {people.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name} ({member.open})
              </option>
            ))}
            {/* Someone chosen on another day stays chosen, and stays named. */}
            {person && person !== "me" && !people.some((member) => member.id === person) && (
              <option value={person}>
                {options?.people.find((member) => member.id === person)?.name ?? "This person"} (0)
              </option>
            )}
          </select>
          <select
            className="input select"
            value={eventKey}
            onChange={(change) => setEventKey(change.target.value)}
            aria-label="Event"
          >
            <option value="">All events</option>
            {events.map((entry) => (
              <option key={entry.key} value={entry.key}>
                {entry.name}
              </option>
            ))}
            {eventKey && !events.some((entry) => entry.key === eventKey) && (
              <option value={eventKey}>
                {options?.events.find((entry) => entry.id === eventKey)?.name ??
                  (eventKey.startsWith("name:") ? eventKey.slice(5) : "This event")}
              </option>
            )}
          </select>
          <button
            className="btn-outline hover-text"
            type="button"
            onClick={() => download(shown, day)}
            disabled={shown.length === 0}
          >
            Download for Excel
          </button>
          {onToday ? (
            <button className="btn-outline hover-text" type="button" onClick={() => setPasteOpen(true)}>
              Paste from Excel
            </button>
          ) : null}
          {filtered ? (
            <button className="link-button hover-text" type="button" onClick={clearFilters}>
              Clear filters
            </button>
          ) : null}
        </div>

        {!onToday ? (
          <p className="muted tl-readonly">This is how the list stood on {niceDay(day, today)}. It cannot be changed.</p>
        ) : null}

        <div className="panel-body">
          {onToday ? (
            <button className="btn-outline hover-text tl-add-toggle" type="button" onClick={() => setAddOpen((was) => !was)}>
              {addOpen ? "Close the form" : "Add task"}
            </button>
          ) : null}
          <div className="table-wrap">
            <table className="tl-table">
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Task</th>
                  <th>POC</th>
                  <th>Deadline</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {onToday && !loading && !loadError ? addRow : null}
                {loading ? (
                  skeleton
                ) : loadError ? (
                  <tr>
                    <td colSpan={5}>
                      <div className="empty-state">
                        {loadError}{" "}
                        <button type="button" className="link-button hover-text" onClick={() => load(false)}>
                          Try again
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : tasks.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      <div className="empty-state">
                        {onToday
                          ? "Nothing on the list today. Add the first task in the row above."
                          : "Nothing was on the list that day."}
                      </div>
                    </td>
                  </tr>
                ) : shown.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      <div className="empty-state">
                        No tasks match what you are looking for.{" "}
                        <button type="button" className="link-button hover-text" onClick={clearFilters}>
                          Clear filters
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : (
                  shown.map((task) => {
                    const status = statusOf(task);
                    const deadline = deadlineText({ ...task, status }, day, today);
                    const comeback = comebackText(task, day, today);
                    const done = isClosed({ status, reappearOn: task.reappearOn });
                    return (
                      <tr key={task.id} className={done ? "tl-done" : undefined}>
                        <td data-label="Event">{task.eventName}</td>
                        <td data-label="Task">
                          <button className="link-button hover-text tl-title" type="button" onClick={() => setDetailId(task.id)}>
                            {task.title}
                          </button>{" "}
                          <span className="tl-tail">
                            <span className="cell-meta tl-number">#{task.number}</span>
                            {onToday ? (
                              <button
                                className="link-button hover-text tl-edit"
                                type="button"
                                onClick={() => setDetailId(task.id)}
                                aria-label={`Edit ${task.title}`}
                              >
                                Edit
                              </button>
                            ) : null}
                          </span>
                          {task.note ? (
                            <div className="cell-meta tl-note">
                              {task.note}
                              {task.setBy ? ` · ${task.setBy}` : ""}
                              {task.setOn !== day ? `, ${niceDay(task.setOn, today)}` : ""}
                            </div>
                          ) : null}
                        </td>
                        <td data-label="POC">
                          {task.people.length === 0
                            ? "—"
                            : task.people
                                .map((member) => (member.active ? member.name : `${member.name} (left)`))
                                .join(", ")}
                        </td>
                        <td data-label="Deadline">
                          <span className={task.due ? undefined : "muted"}>{deadline.text}</span>
                          {deadline.late ? <div className="tl-late">{deadline.late}</div> : null}
                        </td>
                        <td data-label="Status">
                          {onToday ? (
                            <select
                              className="input select tl-status"
                              value={status}
                              onChange={(change) => onStatusPicked(task, change.target.value as TaskStatus)}
                              aria-label={`Status of ${task.title}`}
                            >
                              {TASK_STATUSES.map((entry) => (
                                <option key={entry.value} value={entry.value}>
                                  {entry.label}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span>{statusLabel(status)}</span>
                          )}
                          {comeback ? <div className="cell-meta">{comeback}</div> : null}
                          {!onToday && task.closedNow ? (
                            <button
                              className="link-button hover-text"
                              type="button"
                              onClick={() => bringBack(task, true)}
                              disabled={moving}
                            >
                              Bring back to today
                            </button>
                          ) : null}
                          {rowError[task.id] ? (
                            <p className="auth-error" role="alert">
                              {rowError[task.id]}
                            </p>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {onToday && data && data.later.length > 0 ? (
            <details className="tl-later">
              <summary>Put off to a later date ({data.later.length})</summary>
              {data.later.map((task) => (
                <div key={task.id} className="tl-later-row">
                  <div>
                    <button className="link-button hover-text tl-title" type="button" onClick={() => setDetailId(task.id)}>
                      {task.title}
                    </button>{" "}
                    <span className="cell-meta tl-number">#{task.number}</span>
                    <button
                      className="link-button hover-text tl-edit"
                      type="button"
                      onClick={() => setDetailId(task.id)}
                      aria-label={`Edit ${task.title}`}
                    >
                      Edit
                    </button>
                    <div className="cell-meta">
                      {task.eventName} · {task.people.map((member) => member.name).join(", ") || "—"}
                    </div>
                    {task.note ? <div className="cell-meta">{task.note}</div> : null}
                    {rowError[task.id] ? (
                      <p className="auth-error" role="alert">
                        {rowError[task.id]}
                      </p>
                    ) : null}
                  </div>
                  <div className="tl-later-when">
                    {task.reappearOn ? <span className="cell-meta">Back on {niceDay(task.reappearOn, today)}</span> : null}
                    <button
                      className="btn-outline hover-text"
                      type="button"
                      onClick={() => bringBack(task, false)}
                      disabled={moving}
                    >
                      Bring back now
                    </button>
                  </div>
                </div>
              ))}
            </details>
          ) : null}
        </div>
      </section>

      {otherTask ? (
        <OtherReasonDialog
          task={otherTask}
          today={today}
          onClose={() => setOtherTask(null)}
          onSaved={() => {
            setOtherTask(null);
            load(true);
          }}
        />
      ) : null}

      {detail ? (
        <TaskDetailDialog
          task={detail}
          day={day}
          today={today}
          options={options}
          onClose={() => setDetailId(null)}
          onChanged={() => load(true)}
        />
      ) : null}

      {pasteOpen && options ? (
        <TaskPasteDialog
          options={options}
          today={today}
          onClose={() => setPasteOpen(false)}
          onAdded={() => {
            setPasteOpen(false);
            load(true);
          }}
        />
      ) : null}
    </>
  );
}
