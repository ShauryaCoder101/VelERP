import { NextRequest } from "next/server";
import { prisma } from "../../../../../lib/db";
import { getRequestUser } from "../../../../../lib/rbac-server";
import { encodeEventUploads } from "../../../../../lib/event-uploads-wire";

/* The event's media list, split off from GET /api/events/[id].
 *
 * It used to ride along in that payload, which meant every open of the event
 * page — the overview, the cost sheet, the finance tab — paid for tens of
 * thousands of upload rows before it could render anything. Functions and
 * database sit in the same region now, but a row is still a row: this is the
 * one consumer that needs them, so it fetches them on its own.
 *
 * Same door as GET /api/events/[id]: employees only. getRequestUser returns the
 * anonymous shape for a photographer session, and clients have no session. */

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id: userId } = await getRequestUser(request);
  if (!userId) return new Response("Forbidden", { status: 403 });

  const { id } = await context.params;

  /* In parallel: an unknown id must still be a 404, and nothing about the file
     list depends on the answer, so the two queries must not be serialised —
     one round trip, not two. */
  const [event, uploads] = await Promise.all([
    prisma.event.findUnique({ where: { id }, select: { id: true } }),
    prisma.upload.findMany({
      where: { eventId: id },
      /* `user` as a relation select is one extra query for the DISTINCT set of
         uploaders, not one per row: without the relationJoins preview feature
         Prisma resolves a to-one relation with a single `WHERE id IN (...)`
         against the deduplicated parent keys. */
      select: {
        id: true,
        fileUrl: true,
        fileType: true,
        createdAt: true,
        sizeBytes: true,
        user: { select: { id: true, name: true } }
      },
      /* Newest first; id breaks the tie so two files registered inside the same
         millisecond keep a stable order between requests. */
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    })
  ]);

  if (!event) return new Response("Not found", { status: 404 });

  return Response.json(
    encodeEventUploads(
      uploads.map((upload) => ({
        ...upload,
        sizeBytes: upload.sizeBytes === null ? null : Number(upload.sizeBytes)
      }))
    )
  );
}
