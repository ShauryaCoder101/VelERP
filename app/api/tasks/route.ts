import type { Prisma } from "@prisma/client";
import { after } from "next/server";
import { prisma } from "../../../lib/db";
import { getRequestUser, requireMinLevel } from "../../../lib/rbac-server";
import { sendTasksAddedEmail } from "../../../lib/email";
import { isUuid } from "../../../lib/client-id";
import {
  assignablePeople,
  existingEvents,
  eventNameOf,
  taskColumns,
  taskRow,
  type Assignable,
  type TaskRecord
} from "../../../lib/task-store";
import {
  BATCH_MAX,
  INTERNAL,
  LABEL_MAX,
  NOTE_MAX,
  TITLE_MAX,
  compareTasks,
  dateOf,
  dayInIndia,
  dayOf,
  isDay,
  stateOnDay,
  type NewTask,
  type StateRow,
  type TaskListResponse,
  type TaskRow
} from "../../../lib/tasks";

export async function GET(request: Request) {
  const { id: userId, role } = await getRequestUser(request);
  if (!userId) return new Response("Forbidden", { status: 403 });

  const today = dayInIndia();
  const asked = new URL(request.url).searchParams.get("day");
  const day = isDay(asked) && asked <= today ? asked : today;
  const on = dateOf(day);
  const viewer = { id: userId, isMd: requireMinLevel(role, 1) };

  const [rows, earliest, digest] = await Promise.all([
    prisma.task.findMany({
      where: {
        deletedAt: null,
        startDate: { lte: on },
        OR: [{ closedOn: null }, { closedOn: { gte: on } }]
      },
      select: {
        ...taskColumns,
        updates: {
          where: { status: { not: null }, day: { lte: on } },
          orderBy: [{ day: "asc" }, { createdAt: "asc" }],
          select: { day: true, status: true, note: true, reappearOn: true, by: { select: { name: true } } }
        }
      }
    }),
    prisma.task.findFirst({ where: { deletedAt: null }, orderBy: { startDate: "asc" }, select: { startDate: true } }),
    prisma.taskDigest.findUnique({ where: { day_userId: { day: dateOf(today), userId } }, select: { status: true } })
  ]);

  const tasks: TaskRow[] = [];
  const later: TaskRow[] = [];

  for (const row of rows) {
    const task = row as TaskRecord;
    const startDate = dayOf(task.startDate);
    const history: StateRow[] = row.updates.map((u) => ({
      day: dayOf(u.day),
      status: u.status!,
      note: u.note,
      reappearOn: u.reappearOn ? dayOf(u.reappearOn) : null,
      byName: u.by?.name.trim() ?? null
    }));

    const state = stateOnDay(startDate, history, day);
    if (state) {
      tasks.push(taskRow(task, state, viewer));
      continue;
    }
    /* Put off to a later date: only today's list says so, and it says so as things stand. */
    if (day === today && task.closedOn === null) {
      const last = history[history.length - 1];
      later.push(
        taskRow(
          task,
          {
            status: task.status,
            note: task.notes,
            reappearOn: task.reappearOn ? dayOf(task.reappearOn) : null,
            setOn: last ? last.day : startDate,
            byName: last ? last.byName : null
          },
          viewer
        )
      );
    }
  }

  tasks.sort(compareTasks);
  later.sort((a, b) => (a.reappearOn ?? "9999").localeCompare(b.reappearOn ?? "9999") || compareTasks(a, b));

  const body: TaskListResponse = {
    today,
    day,
    firstDay: earliest ? dayOf(earliest.startDate) : today,
    me: userId,
    tasks,
    later,
    mailFailed: digest?.status === "FAILED"
  };
  return Response.json(body);
}

/* ── Adding ───────────────────────────────────────────────── */

type Clean = {
  id: string;
  title: string;
  eventId: string | null;
  eventLabel: string | null;
  assigneeIds: string[];
  due: string | null;
  status: "TBD" | "WAITING_CLIENT";
  note: string | null;
};

const bad = (message: string) => new Response(message, { status: 400 });

export async function POST(request: Request) {
  const { id: userId, name: userName } = await getRequestUser(request);
  if (!userId) return new Response("Forbidden", { status: 403 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return bad("That did not arrive in one piece. Try saving again.");
  }

  const list = (body as { tasks?: unknown } | null)?.tasks;
  if (!Array.isArray(list) || list.length === 0) return bad("Add at least one task.");
  if (list.length > BATCH_MAX) return bad(`Add at most ${BATCH_MAX} tasks at a time.`);

  /* Several rows at once come from a paste, where saying which row is wrong is the
     whole point; a single row speaks for itself. */
  const many = list.length > 1;
  const where = (index: number, message: string) => bad(many ? `Task ${index + 1}: ${message}` : message);

  const clean: Clean[] = [];
  const ids = new Set<string>();

  for (let i = 0; i < list.length; i++) {
    const raw = list[i] as Partial<NewTask> | null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return where(i, "this row is not a task.");

    if (!isUuid(raw.id)) return where(i, "this row is missing its key. Reload the page and try again.");
    if (ids.has(raw.id)) return where(i, "this row is listed twice.");
    ids.add(raw.id);

    const title = typeof raw.title === "string" ? raw.title.trim() : "";
    if (!title) return where(i, "write what the task is.");
    if (title.length > TITLE_MAX) return where(i, `keep the task under ${TITLE_MAX} characters.`);

    let note: string | null = null;
    if (raw.note !== undefined && raw.note !== null) {
      if (typeof raw.note !== "string") return where(i, "the note is not text.");
      note = raw.note.trim() || null;
      if (note && note.length > NOTE_MAX) return where(i, `keep the note under ${NOTE_MAX} characters.`);
    }

    let eventId: string | null = null;
    let eventLabel: string | null = null;
    if (raw.eventId !== undefined && raw.eventId !== null) {
      if (typeof raw.eventId !== "string" || !raw.eventId) return where(i, "that event is not one we have.");
      eventId = raw.eventId;
    } else if (raw.eventLabel !== undefined && raw.eventLabel !== null) {
      if (typeof raw.eventLabel !== "string") return where(i, "the event name is not text.");
      const label = raw.eventLabel.trim();
      if (label.length > LABEL_MAX) return where(i, `keep the event name under ${LABEL_MAX} characters.`);
      if (label && label.toLowerCase() !== INTERNAL.toLowerCase()) eventLabel = label;
    }

    let due: string | null = null;
    if (raw.due !== undefined && raw.due !== null) {
      if (!isDay(raw.due)) return where(i, "that deadline is not a date.");
      due = raw.due;
    }

    if (!Array.isArray(raw.assigneeIds)) return where(i, "choose at least one person.");
    const assigneeIds = Array.from(new Set(raw.assigneeIds.filter((id): id is string => typeof id === "string" && !!id)));
    if (assigneeIds.length === 0) return where(i, "choose at least one person.");

    const status = raw.status === undefined || raw.status === null ? "TBD" : raw.status;
    if (status !== "TBD" && status !== "WAITING_CLIENT") return where(i, "that status cannot be set while adding.");

    clean.push({ id: raw.id, title, eventId, eventLabel, assigneeIds, due, status, note });
  }

  const [people, events] = await Promise.all([
    assignablePeople(Array.from(new Set(clean.flatMap((t) => t.assigneeIds)))),
    existingEvents(Array.from(new Set(clean.map((t) => t.eventId).filter((id): id is string => !!id))))
  ]);

  for (let i = 0; i < clean.length; i++) {
    const task = clean[i];
    if (task.assigneeIds.some((id) => !people.has(id))) return where(i, "one of those people cannot take tasks.");
    if (task.eventId && !events.has(task.eventId)) return where(i, "that event is not one we have.");
  }

  const today = dayInIndia();
  const startDate = dateOf(today);

  /* createManyAndReturn with skipDuplicates hands back only the rows that did not
     already exist, so a repeated save adds nothing and mails nobody. */
  const added = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const created = await tx.task.createManyAndReturn({
      data: clean.map((task) => ({
        id: task.id,
        title: task.title,
        dueDate: task.due ? dateOf(task.due) : null,
        eventId: task.eventId,
        eventLabel: task.eventLabel,
        startDate,
        status: task.status,
        notes: task.note,
        assignedBy: userId
      })),
      skipDuplicates: true,
      select: { id: true }
    });
    if (created.length === 0) return [];

    const fresh = new Set(created.map((row) => row.id));
    const mine = clean.filter((task) => fresh.has(task.id));

    await tx.taskAssignee.createMany({
      data: mine.flatMap((task) => task.assigneeIds.map((userId, position) => ({ taskId: task.id, userId, position })))
    });

    const stated = mine.filter((task) => task.note || task.status !== "TBD");
    if (stated.length > 0) {
      await tx.taskUpdate.createMany({
        data: stated.map((task) => ({
          taskId: task.id,
          day: startDate,
          status: task.status,
          note: task.note,
          byId: userId
        }))
      });
    }
    return mine;
  });

  const forPerson = new Map<string, { person: Assignable; tasks: Clean[] }>();
  for (const task of added) {
    for (const id of task.assigneeIds) {
      if (id === userId) continue;
      const entry = forPerson.get(id);
      if (entry) entry.tasks.push(task);
      else forPerson.set(id, { person: people.get(id)!, tasks: [task] });
    }
  }

  if (forPerson.size > 0) {
    const named = await prisma.event.findMany({
      where: { id: { in: Array.from(new Set(added.map((t) => t.eventId).filter((id): id is string => !!id))) } },
      select: { id: true, companyName: true, eventName: true }
    });
    const byEvent = new Map(named.map((e) => [e.id, e]));
    const eventNames = new Map(
      added.map(
        (task) =>
          [task.id, eventNameOf({ event: (task.eventId && byEvent.get(task.eventId)) || null, eventLabel: task.eventLabel })] as const
      )
    );
    /* Saving must not wait on the mail server. */
    after(async () => {
      for (const { person, tasks } of forPerson.values()) {
        await sendTasksAddedEmail({
          to: person.email,
          name: person.name,
          addedBy: userName.trim(),
          accountant: person.accountant,
          tasks: tasks.map((task) => ({
            title: task.title,
            eventName: eventNames.get(task.id) ?? INTERNAL,
            due: task.due,
            note: task.note
          }))
        });
      }
    });
  }

  return Response.json({ added: added.length });
}
