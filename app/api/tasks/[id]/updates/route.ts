import type { Prisma } from "@prisma/client";
import { prisma } from "../../../../../lib/db";
import { getRequestUser } from "../../../../../lib/rbac-server";
import { NOTE_MAX, dateOf, dayInIndia, isClosed, isDay, isTaskStatus, type TaskStatus } from "../../../../../lib/tasks";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  const { id: userId } = await getRequestUser(request);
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

  /* No status means "just a note": the task stays exactly where it stands, including the
     day it comes back. */
  const wanted = body.status;
  if (wanted !== undefined && !isTaskStatus(wanted)) return new Response("Choose a status.", { status: 400 });

  let note: string | null = null;
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== "string") return new Response("The note is not text.", { status: 400 });
    note = body.note.trim() || null;
    if (note && note.length > NOTE_MAX) return new Response(`Keep the note under ${NOTE_MAX} characters.`, { status: 400 });
  }

  if (wanted === undefined && !note) return new Response("Write the update first.", { status: 400 });

  const today = dayInIndia();
  let reappearOn: string | null = null;

  if (wanted === "OTHER") {
    if (!note) return new Response("Write why, so everyone knows where this stands.", { status: 400 });
    if (body.reappearOn !== undefined && body.reappearOn !== null) {
      if (!isDay(body.reappearOn)) return new Response("That date is not a date.", { status: 400 });
      if (body.reappearOn <= today) return new Response("Pick a day after today for it to come back.", { status: 400 });
      reappearOn = body.reappearOn;
    }
  }

  const day = dateOf(today);

  const found = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    /* Two people can answer the same task at the same moment. Locking the task row
       first keeps Task and the newest TaskUpdate telling the same story. */
    const locked = await tx.$queryRaw<{ status: TaskStatus; notes: string | null; reappearOn: Date | null }[]>`
      SELECT "status", "notes", "reappearOn" FROM "Task" WHERE "id" = ${id} AND "deletedAt" IS NULL FOR UPDATE
    `;
    const current = locked[0];
    if (!current) return false;
    const last = await tx.taskUpdate.findFirst({
      where: { taskId: id },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true }
    });

    const status = wanted ?? current.status;
    let saved = note;
    if (body.note === undefined) {
      /* An unanswered note box keeps what is there, except on the way out of
         "Other reason", where the old reason no longer applies. */
      saved = current.status === "OTHER" && status !== "OTHER" ? null : current.notes;
    }

    /* The history is read in createdAt order, so a row must never land before the one
       this update followed. */
    const at = new Date(Math.max(Date.now(), last ? last.createdAt.getTime() + 1 : 0));
    const comeBack = wanted === undefined ? current.reappearOn : reappearOn ? dateOf(reappearOn) : null;

    await tx.taskUpdate.create({
      data: { taskId: id, day, status, note: saved, reappearOn: comeBack, byId: userId, createdAt: at }
    });
    await tx.task.update({
      where: { id },
      data:
        wanted === undefined
          ? { notes: saved }
          : { status, notes: saved, reappearOn: comeBack, closedOn: isClosed({ status, reappearOn }) ? day : null }
    });
    return true;
  });

  if (!found) return new Response("That task is not here any more.", { status: 404 });
  return Response.json({ ok: true });
}
