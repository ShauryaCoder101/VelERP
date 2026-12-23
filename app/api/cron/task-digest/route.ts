import { Prisma } from "@prisma/client";
import { prisma } from "../../../../lib/db";
import { sendTaskDigestEmail, type DigestTask } from "../../../../lib/email";
import { eventNameOf } from "../../../../lib/task-store";
import { addDays, dateOf, dayInIndia, dayOf } from "../../../../lib/tasks";

/* The 1 pm list. Vercel runs this route openly, so it refuses anything without the
   shared secret — otherwise a stranger could make the system mail the whole team.

   vercel.json books it twice: 1 pm India, and a second run early in the afternoon that
   picks up anyone the first run could not reach. TaskDigest makes the second run
   harmless — a person already sent to is never sent to again. */

export const maxDuration = 60;

const CLAIM_STALE_MS = 10 * 60_000;
const AT_ONCE = 4;

const authorised = (request: Request) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false; // fail closed
  return request.headers.get("authorization") === `Bearer ${secret}`;
};

type Recipient = { id: string; name: string; email: string; accountant: boolean; tasks: DigestTask[] };

export async function GET(request: Request) {
  if (!authorised(request)) return new Response("Forbidden", { status: 403 });

  const today = dayInIndia();
  const day = dateOf(today);

  const tasks = await prisma.task.findMany({
    where: {
      deletedAt: null,
      closedOn: null,
      startDate: { lte: day },
      /* Put off past tomorrow: nothing to do about it today. */
      OR: [{ status: { not: "OTHER" } }, { reappearOn: null }, { reappearOn: { lte: dateOf(addDays(today, 1)) } }]
    },
    select: {
      title: true,
      dueDate: true,
      status: true,
      notes: true,
      eventLabel: true,
      event: { select: { companyName: true, eventName: true } },
      assignees: {
        orderBy: { position: "asc" },
        select: { user: { select: { id: true, name: true, email: true, role: true, status: true } } }
      }
    }
  });

  const recipients = new Map<string, Recipient>();
  for (const task of tasks) {
    const eventName = eventNameOf(task);
    for (const { user } of task.assignees) {
      if (user.status !== "ACTIVE" || user.role === "PHOTOGRAPHER") continue;
      let entry = recipients.get(user.id);
      if (!entry) {
        entry = {
          id: user.id,
          name: user.name.trim(),
          email: user.email,
          accountant: user.role === "ACCOUNTANT",
          tasks: []
        };
        recipients.set(user.id, entry);
      }
      entry.tasks.push({
        title: task.title,
        eventName,
        due: task.dueDate ? dayOf(task.dueDate) : null,
        others: task.assignees.filter((a) => a.user.id !== user.id).map((a) => a.user.name.trim()),
        note: task.notes,
        status: task.status
      });
    }
  }

  /* Claiming the day before sending is what stops a second run, or a run that overlaps
     this one, sending the same person a second copy. */
  const claim = async (userId: string, taskCount: number) => {
    try {
      await prisma.taskDigest.create({ data: { day, userId, taskCount } });
      return true;
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    }
    /* A claim only passes to this run if the last one failed or died half-way, and the
       count decides it, not a read. */
    const { count } = await prisma.taskDigest.updateMany({
      where: {
        day,
        userId,
        OR: [{ status: "FAILED" }, { status: "SENDING", claimedAt: { lt: new Date(Date.now() - CLAIM_STALE_MS) } }]
      },
      data: { status: "SENDING", claimedAt: new Date(), taskCount }
    });
    return count === 1;
  };

  const queue = Array.from(recipients.values());
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let next = 0;

  const run = async () => {
    for (let i = next++; i < queue.length; i = next++) {
      const person = queue[i];
      try {
        if (!(await claim(person.id, person.tasks.length))) {
          skipped++;
          continue;
        }
        const ok = await sendTaskDigestEmail({
          to: person.email,
          name: person.name,
          accountant: person.accountant,
          day: today,
          tasks: person.tasks
        });
        await prisma.taskDigest.update({
          where: { day_userId: { day, userId: person.id } },
          data: { status: ok ? "SENT" : "FAILED" }
        });
        if (ok) sent++;
        else failed++;
      } catch (error: any) {
        // One bad address or one lost connection must not hold up the rest of the team.
        console.error(`task digest for ${person.id} failed: ${error?.message ?? error}`);
        failed++;
        await prisma.taskDigest
          .updateMany({ where: { day, userId: person.id }, data: { status: "FAILED" } })
          .catch(() => {});
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, run));

  return Response.json({ day: today, sent, failed, skipped });
}
