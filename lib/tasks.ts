/* The rules of the daily task list, shared by the page, the API and the 1 pm email.

   A day is always a calendar day in India, written "YYYY-MM-DD", so days compare as text. */

export type TaskStatus = "TBD" | "WAITING_CLIENT" | "COMPLETED" | "OTHER" | "LOST";

/** In the order the status box lists them. */
export const TASK_STATUSES: { value: TaskStatus; label: string }[] = [
  { value: "COMPLETED", label: "Completed" },
  { value: "TBD", label: "TBD" },
  { value: "WAITING_CLIENT", label: "Waiting on the client" },
  { value: "LOST", label: "Lost" },
  { value: "OTHER", label: "Other reason" }
];

export const statusLabel = (status: TaskStatus) => TASK_STATUSES.find((s) => s.value === status)!.label;

export const isTaskStatus = (value: unknown): value is TaskStatus => TASK_STATUSES.some((s) => s.value === value);

export const INTERNAL = "Internal";

export const TITLE_MAX = 300;
export const NOTE_MAX = 2000;
export const LABEL_MAX = 120;
/** Most tasks one request may add, which is also the most rows a paste can hold. */
export const BATCH_MAX = 200;

/* ── Days ─────────────────────────────────────────────────── */

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The calendar day it is in India at that moment. */
export const dayInIndia = (at: Date = new Date()) => new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 10);

export const isDay = (value: unknown): value is string => {
  if (typeof value !== "string" || !DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

/** DATE columns arrive as midnight UTC. */
export const dayOf = (date: Date) => date.toISOString().slice(0, 10);
export const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);

export const addDays = (day: string, days: number) => dayOf(new Date(dateOf(day).getTime() + days * 86_400_000));

/** "Thu, 24 Dec", with the year when it is not this one. */
export const formatDay = (day: string, today: string = dayInIndia()) =>
  dateOf(day).toLocaleDateString("en-IN", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" })
  });

/* ── Which tasks are on the list for a day ────────────────── */

export type TaskState = { status: TaskStatus; note: string | null; reappearOn: string | null };

/** One state-setting row of the history. */
export type StateRow = TaskState & { day: string; byName: string | null };

/** Finished with: it leaves the list the day after. */
export const isClosed = (state: Pick<TaskState, "status" | "reappearOn">) =>
  state.status === "COMPLETED" || state.status === "LOST" || (state.status === "OTHER" && !state.reappearOn);

const NEW: TaskState = { status: "TBD", note: null, reappearOn: null };

/** How a task stood at the end of `day`, or null when it was not on that day's list.
    `rows` are its state rows, oldest first; later days are ignored. */
export function stateOnDay(startDate: string, rows: StateRow[], day: string): (TaskState & { setOn: string; byName: string | null }) | null {
  if (day < startDate) return null;
  const known = rows.filter((row) => row.day <= day);
  const last = known[known.length - 1];
  if (!last) return { ...NEW, setOn: startDate, byName: null };
  const carriedOver = !isClosed(last) && (last.status !== "OTHER" || last.reappearOn! <= day);
  /* A later note repeats the status it found, so the decision is where that run of rows began.
     On the day something is decided the task stays visible, whatever was decided. */
  let decided = known.length - 1;
  while (decided > 0 && known[decided - 1].status === last.status && known[decided - 1].reappearOn === last.reappearOn) decided -= 1;
  if (known[decided].day !== day && !carriedOver) return null;
  return { status: last.status, note: last.note, reappearOn: last.reappearOn, setOn: last.day, byName: last.byName };
}

/* ── What the API sends ───────────────────────────────────── */

export type TaskPerson = { id: string; name: string; active: boolean };

export type TaskRow = {
  id: string;
  number: number;
  title: string;
  /** Null for Internal and for a name typed by hand. */
  eventId: string | null;
  /** What the Event column shows. */
  eventName: string;
  people: TaskPerson[];
  due: string | null;
  startDate: string;
  status: TaskStatus;
  note: string | null;
  /** When the status or note was last set, and by whom. */
  setOn: string;
  setBy: string | null;
  reappearOn: string | null;
  createdBy: { id: string; name: string };
  /** Off the list as things stand now, whatever the day being looked at. */
  closedNow: boolean;
  /** Only its creator and the Managing Director may delete a task. */
  canDelete: boolean;
};

export type TaskListResponse = {
  today: string;
  day: string;
  /** The first day that has any tasks. */
  firstDay: string;
  me: string;
  tasks: TaskRow[];
  /** Today only: tasks put off to a later date. */
  later: TaskRow[];
  /** The reader's own 1 pm email failed today. */
  mailFailed: boolean;
};

export type TaskOptions = {
  people: { id: string; name: string }[];
  events: { id: string; name: string; finished: boolean }[];
};

export type NewTask = {
  /** Made in the browser once per row, so a repeated save cannot add the task twice. */
  id: string;
  title: string;
  eventId?: string | null;
  eventLabel?: string | null;
  assigneeIds: string[];
  due?: string | null;
  status?: "TBD" | "WAITING_CLIENT";
  note?: string | null;
};

export type TaskHistoryEntry = {
  id: string;
  at: string;
  by: string | null;
  status: TaskStatus | null;
  note: string | null;
  reappearOn: string | null;
  change: string | null;
};

/** What the address of the task page can ask for: ?mine=1, ?event=<id>, ?day=YYYY-MM-DD. */
export type TaskSearch = Record<string, string | string[] | undefined>;
export type TaskStart = { mine: boolean; event: string; day: string };
export const startFrom = (search: TaskSearch): TaskStart => ({
  mine: search.mine === "1",
  event: typeof search.event === "string" ? search.event : "",
  day: isDay(search.day) ? search.day : ""
});

/** "Client – Event", without saying the client twice when the event name already does. */
export const eventTitle = (event: { companyName: string; eventName: string }) => {
  const company = event.companyName.trim();
  const name = event.eventName.trim();
  return name.toLowerCase().includes(company.toLowerCase()) ? name : `${company} – ${name}`;
};

/** Past its deadline on that day. While the client has it, the delay is the client's, not ours. */
export const isLate = (task: Pick<TaskRow, "due" | "status">, day: string) =>
  !!task.due && task.due < day && task.status !== "WAITING_CLIENT";

/** Late, and still being worked on. */
export const isOverdue = (task: Pick<TaskRow, "due" | "status" | "reappearOn">, day: string) =>
  isLate(task, day) && !isClosed(task);

/* The oldest deadline first, tasks with no deadline after them, finished ones last. */
export const compareTasks = (a: TaskRow, b: TaskRow) =>
  Number(isClosed(a)) - Number(isClosed(b)) ||
  (a.due ?? "9999").localeCompare(b.due ?? "9999") ||
  a.eventName.localeCompare(b.eventName) ||
  a.number - b.number;
