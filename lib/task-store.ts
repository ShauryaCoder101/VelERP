/* Server-side pieces the task routes share: the columns they read, the row shape the
   page expects, and the gates on who may be put on a task. */

import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { INTERNAL, dayOf, eventTitle, type TaskRow, type TaskState, type TaskStatus } from "./tasks";

/** Only what a row shows. Emails and password hashes are never selected. */
export const taskColumns = {
  id: true,
  number: true,
  title: true,
  eventId: true,
  eventLabel: true,
  dueDate: true,
  startDate: true,
  status: true,
  notes: true,
  reappearOn: true,
  closedOn: true,
  assignedBy: true,
  event: { select: { companyName: true, eventName: true } },
  assignedByUser: { select: { id: true, name: true } },
  assignees: { select: { user: { select: { id: true, name: true, status: true } } }, orderBy: { position: "asc" } }
} satisfies Prisma.TaskSelect;

export type TaskRecord = {
  id: string;
  number: number;
  title: string;
  eventId: string | null;
  eventLabel: string | null;
  dueDate: Date | null;
  startDate: Date;
  status: TaskStatus;
  notes: string | null;
  reappearOn: Date | null;
  closedOn: Date | null;
  assignedBy: string;
  event: { companyName: string; eventName: string } | null;
  assignedByUser: { id: string; name: string };
  assignees: { user: { id: string; name: string; status: string } }[];
};

/** Set, typed by hand, or Internal. */
export const eventNameOf = (task: Pick<TaskRecord, "event" | "eventLabel">) =>
  task.event ? eventTitle(task.event) : task.eventLabel?.trim() || INTERNAL;

export const taskRow = (
  task: TaskRecord,
  state: TaskState & { setOn: string; byName: string | null },
  viewer: { id: string; isMd: boolean }
): TaskRow => ({
  id: task.id,
  number: task.number,
  title: task.title,
  eventId: task.eventId,
  eventName: eventNameOf(task),
  people: task.assignees.map((a) => ({ id: a.user.id, name: a.user.name.trim(), active: a.user.status === "ACTIVE" })),
  due: task.dueDate ? dayOf(task.dueDate) : null,
  startDate: dayOf(task.startDate),
  status: state.status,
  note: state.note,
  setOn: state.setOn,
  setBy: state.byName,
  reappearOn: state.reappearOn,
  createdBy: { id: task.assignedByUser.id, name: task.assignedByUser.name.trim() },
  closedNow: task.closedOn !== null,
  canDelete: viewer.isMd || task.assignedBy === viewer.id
});

export type Assignable = { id: string; name: string; email: string; accountant: boolean };

/* The picker hides people who have left and photographers, but a stale or bypassed
   client is exactly why this is the gate that decides. */
export const assignablePeople = async (ids: string[]): Promise<Map<string, Assignable>> => {
  if (ids.length === 0) return new Map();
  const people = await prisma.user.findMany({
    where: { id: { in: ids }, status: "ACTIVE", role: { not: "PHOTOGRAPHER" } },
    select: { id: true, name: true, email: true, role: true }
  });
  return new Map(
    people.map((p) => [p.id, { id: p.id, name: p.name.trim(), email: p.email, accountant: p.role === "ACCOUNTANT" }])
  );
};

export const existingEvents = async (ids: string[]): Promise<Set<string>> => {
  if (ids.length === 0) return new Set();
  const events = await prisma.event.findMany({ where: { id: { in: ids } }, select: { id: true } });
  return new Set(events.map((e) => e.id));
};

/** An edit: a history row with no status, carrying what changed in words. */
export const recordChange = (
  tx: Prisma.TransactionClient,
  args: { taskId: string; day: Date; byId: string; change: string }
) => tx.taskUpdate.create({ data: { taskId: args.taskId, day: args.day, change: args.change, byId: args.byId } });
