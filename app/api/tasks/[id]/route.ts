import type { Prisma } from "@prisma/client";
import { after } from "next/server";
import { prisma } from "../../../../lib/db";
import { getRequestUser, requireMinLevel } from "../../../../lib/rbac-server";
import { sendTasksAddedEmail } from "../../../../lib/email";
import { assignablePeople, existingEvents, eventNameOf, recordChange } from "../../../../lib/task-store";
import {
  INTERNAL,
  LABEL_MAX,
  TITLE_MAX,
  dateOf,
  dayInIndia,
  dayOf,
  isDay,
  type TaskHistoryEntry,
  type TaskStatus
} from "../../../../lib/tasks";

type Context = { params: Promise<{ id: string }> };

/** "24 Dec", as a deadline is said out loud. */
const shortDay = (day: string) =>
  dateOf(day).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short" });

export async function GET(request: Request, context: Context) {
  const { id: userId } = await getRequestUser(request);
  if (!userId) return new Response("Forbidden", { status: 403 });

  const { id } = await context.params;
  const task = await prisma.task.findFirst({ where: { id, deletedAt: null }, select: { id: true } });
  if (!task) return new Response("That task is not here any more.", { status: 404 });

  const updates = await prisma.taskUpdate.findMany({
    where: { taskId: id },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      createdAt: true,
      status: true,
      note: true,
      reappearOn: true,
      change: true,
      by: { select: { name: true } }
    }
  });

  const history: TaskHistoryEntry[] = updates.map((u) => ({
    id: u.id,
    at: u.createdAt.toISOString(),
    by: u.by?.name.trim() ?? null,
    status: u.status as TaskStatus | null,
    note: u.note,
    reappearOn: u.reappearOn ? dayOf(u.reappearOn) : null,
    change: u.change
  }));
  return Response.json({ history });
}

export async function PATCH(request: Request, context: Context) {
  const { id: userId, name: userName } = await getRequestUser(request);
  if (!userId) return new Response("Forbidden", { status: 403 });

  const { id } = await context.params;

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
    body = parsed as Record<string, unknown>;
  } catch {
    return new Response("That did not arrive in one piece. Try saving again.", { status: 400 });
  }

  const task = await prisma.task.findFirst({
    where: { id, deletedAt: null },
    select: {
      title: true,
      dueDate: true,
      eventId: true,
      eventLabel: true,
      event: { select: { companyName: true, eventName: true } },
      assignees: { orderBy: { position: "asc" }, select: { userId: true } }
    }
  });
  if (!task) return new Response("That task is not here any more.", { status: 404 });

  const data: Prisma.TaskUncheckedUpdateInput = {};
  const changes: string[] = [];
  let newEventName: string | null = null;

  if (body.title !== undefined) {
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title) return new Response("Write what the task is.", { status: 400 });
    if (title.length > TITLE_MAX) return new Response(`Keep the task under ${TITLE_MAX} characters.`, { status: 400 });
    if (title !== task.title) {
      data.title = title;
      changes.push(`Renamed from "${task.title}"`);
    }
  }

  if (body.due !== undefined) {
    let due: string | null = null;
    if (body.due !== null) {
      if (!isDay(body.due)) return new Response("That deadline is not a date.", { status: 400 });
      due = body.due;
    }
    const was = task.dueDate ? dayOf(task.dueDate) : null;
    if (due !== was) {
      data.dueDate = due ? dateOf(due) : null;
      if (was && due) changes.push(`Deadline moved from ${shortDay(was)} to ${shortDay(due)}`);
      else if (due) changes.push(`Deadline set to ${shortDay(due)}`);
      else changes.push("Deadline removed");
    }
  }

  let assigneeIds: string[] | null = null;
  if (body.assigneeIds !== undefined) {
    if (!Array.isArray(body.assigneeIds)) return new Response("Choose at least one person.", { status: 400 });
    assigneeIds = Array.from(new Set(body.assigneeIds.filter((v): v is string => typeof v === "string" && !!v)));
    if (assigneeIds.length === 0) return new Response("Choose at least one person.", { status: 400 });
  }

  const was = task.assignees.map((a) => a.userId);
  const addedIds = assigneeIds ? assigneeIds.filter((personId) => !was.includes(personId)) : [];
  /* Someone who has left may stay on a task they were already on, but nobody can be put
     on one now. */
  const people = await assignablePeople(addedIds);
  if (addedIds.some((personId) => !people.has(personId))) {
    return new Response("One of those people cannot take tasks.", { status: 400 });
  }

  const peopleChanged = assigneeIds !== null && (assigneeIds.length !== was.length || assigneeIds.some((v, i) => v !== was[i]));

  if (body.eventId !== undefined || body.eventLabel !== undefined) {
    let eventId: string | null = null;
    let eventLabel: string | null = null;
    if (body.eventId !== undefined && body.eventId !== null) {
      if (typeof body.eventId !== "string" || !body.eventId) {
        return new Response("That event is not one we have.", { status: 400 });
      }
      eventId = body.eventId;
    } else if (body.eventLabel !== undefined && body.eventLabel !== null) {
      if (typeof body.eventLabel !== "string") return new Response("The event name is not text.", { status: 400 });
      const label = body.eventLabel.trim();
      if (label.length > LABEL_MAX) {
        return new Response(`Keep the event name under ${LABEL_MAX} characters.`, { status: 400 });
      }
      if (label && label.toLowerCase() !== INTERNAL.toLowerCase()) eventLabel = label;
    }

    if (eventId && eventId !== task.eventId && !(await existingEvents([eventId])).has(eventId)) {
      return new Response("That event is not one we have.", { status: 400 });
    }
    if (eventId !== task.eventId || eventLabel !== task.eventLabel) {
      data.eventId = eventId;
      data.eventLabel = eventLabel;
      const event = eventId
        ? await prisma.event.findUnique({ where: { id: eventId }, select: { companyName: true, eventName: true } })
        : null;
      newEventName = eventNameOf({ event, eventLabel });
      changes.push(`Event changed to ${newEventName}`);
    }
  }

  if (peopleChanged) {
    const names = await prisma.user.findMany({
      where: { id: { in: assigneeIds! } },
      select: { id: true, name: true }
    });
    const byId = new Map(names.map((p) => [p.id, p.name.trim()]));
    changes.push(`POC changed to ${assigneeIds!.map((personId) => byId.get(personId) ?? "someone").join(", ")}`);
  }

  if (changes.length === 0) return Response.json({ ok: true });

  const today = dateOf(dayInIndia());
  const saved = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    /* Two people can change the POC at the same moment: the second waits for the first. */
    const locked = await tx.$queryRaw<unknown[]>`SELECT 1 FROM "Task" WHERE "id" = ${id} AND "deletedAt" IS NULL FOR UPDATE`;
    if (locked.length === 0) return false;
    if (Object.keys(data).length > 0) await tx.task.update({ where: { id }, data });
    if (peopleChanged) {
      await tx.taskAssignee.deleteMany({ where: { taskId: id } });
      await tx.taskAssignee.createMany({
        data: assigneeIds!.map((personId, position) => ({ taskId: id, userId: personId, position }))
      });
    }
    await recordChange(tx, { taskId: id, day: today, byId: userId, change: changes.join(". ") });
    return true;
  });
  if (!saved) return new Response("This task was deleted.", { status: 404 });

  const fresh = addedIds.filter((personId) => personId !== userId);
  if (fresh.length > 0) {
    const title = (data.title as string | undefined) ?? task.title;
    const eventName = newEventName ?? eventNameOf(task);
    const dueDate = data.dueDate !== undefined ? (data.dueDate as Date | null) : task.dueDate;
    after(async () => {
      for (const personId of fresh) {
        const person = people.get(personId)!;
        await sendTasksAddedEmail({
          to: person.email,
          name: person.name,
          addedBy: userName.trim(),
          accountant: person.accountant,
          tasks: [{ title, eventName, due: dueDate ? dayOf(dueDate) : null, note: null }]
        });
      }
    });
  }

  return Response.json({ ok: true });
}

export async function DELETE(request: Request, context: Context) {
  const { id: userId, role } = await getRequestUser(request);
  if (!userId) return new Response("Forbidden", { status: 403 });

  const { id } = await context.params;
  const task = await prisma.task.findFirst({ where: { id, deletedAt: null }, select: { assignedBy: true } });
  if (!task) return new Response("That task is not here any more.", { status: 404 });

  if (task.assignedBy !== userId && !requireMinLevel(role, 1)) {
    return new Response("Only the person who added a task, or the Managing Director, can delete it", { status: 403 });
  }

  await prisma.task.update({ where: { id }, data: { deletedAt: new Date(), deletedById: userId } });
  return Response.json({ ok: true });
}
