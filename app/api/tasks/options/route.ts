import { prisma } from "../../../../lib/db";
import { isOver } from "../../../../lib/event-phase";
import { getRequestUser } from "../../../../lib/rbac-server";
import { eventTitle, type TaskOptions } from "../../../../lib/tasks";

export async function GET(request: Request) {
  const { id: userId } = await getRequestUser(request);
  if (!userId) return new Response("Forbidden", { status: 403 });

  const [people, events] = await Promise.all([
    prisma.user.findMany({
      where: { status: "ACTIVE", role: { not: "PHOTOGRAPHER" } },
      orderBy: { name: "asc" },
      select: { id: true, name: true }
    }),
    prisma.event.findMany({
      orderBy: { createdAt: "desc" },
      select: { id: true, companyName: true, eventName: true, phase: true }
    })
  ]);

  const body: TaskOptions = {
    people: people
      .map((person) => ({ id: person.id, name: person.name.trim() }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    events: events.map((event) => ({ id: event.id, name: eventTitle(event), finished: isOver(event.phase) }))
  };
  return Response.json(body);
}
