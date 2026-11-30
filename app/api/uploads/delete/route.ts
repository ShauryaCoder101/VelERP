import { getRequestUser } from "../../../../lib/rbac-server";
import { isManagingDirector } from "../../../../lib/event-artifacts";
import { deleteEventMedia, MAX_DELETE_IDS, MEDIA_DELETE_CONFIRM } from "../../../../lib/media-delete";

/* A 500 file batch is up to 2000 single object deletes (original, thumbnail,
   preview, archive copy) after the transaction commits. The default 10s would
   abort that halfway, leaving rows deleted and objects behind. */
export const maxDuration = 60;

/**
 * Delete photos and videos from an event. Body:
 * `{ eventId, ids: string[], confirm: "CONFIRM" }` -> `{ deleted, failed }`.
 *
 * POST rather than DELETE: this takes a body of up to 500 ids, and a DELETE with
 * a body is the one shape proxies and fetch implementations are least reliable
 * about. The artifact route (app/api/events/[id]/artifacts/[artifactId]) deletes
 * ONE file identified by its path and stays a DELETE.
 *
 * Managing Director only. This is the single most destructive action in the ERP:
 * media is what the client paid for, there is no undo, and the objects leave
 * storage in the same request. Everyone else — including the employee who
 * uploaded the file, who may delete their own ARTIFACTS — gets a 403, because
 * "I uploaded it" is not a reason to be able to destroy an event's delivery.
 *
 * lib/media-delete.ts records every deletion in MediaDeletion first, so what was
 * removed and by whom survives the rows and the event.
 */
export async function POST(request: Request) {
  const { id: userId, role, status } = await getRequestUser(request);
  /* getRequestUser hands back the anonymous shape for a photographer session as
     well as for no session at all, so this one check shuts the route on both. */
  if (!userId || status !== "ACTIVE") return Response.json({ error: "Forbidden" }, { status: 403 });

  /* Before the word is even looked at: a caller who may not do this must learn
     nothing from the shape of the refusal, and must never be sent away to go and
     type something. */
  if (!isManagingDirector(role)) {
    return Response.json(
      { error: "Only the Managing Director can delete event media" },
      { status: 403 }
    );
  }

  /* A request with no body at all lands here too — request.json() rejects and
     the catch turns it into null. */
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: `Type ${MEDIA_DELETE_CONFIRM} to delete` }, { status: 400 });
  }

  /* Exact and case-sensitive, and checked here rather than only in the dialog:
     this endpoint is reachable without it (a stale tab, a script, a retried
     fetch), and the server is the only place that can insist the second step was
     taken. It is not a security control — the permission check above is. */
  if (body.confirm !== MEDIA_DELETE_CONFIRM) {
    return Response.json({ error: `Type ${MEDIA_DELETE_CONFIRM} to delete` }, { status: 400 });
  }

  const eventId = typeof body.eventId === "string" ? body.eventId : "";
  if (!eventId) return Response.json({ error: "Missing eventId" }, { status: 400 });

  const ids: string[] = Array.isArray(body.ids)
    ? body.ids.filter((id: unknown): id is string => typeof id === "string" && id.length > 0)
    : [];
  if (ids.length === 0) return Response.json({ error: "Nothing was selected" }, { status: 400 });
  if (ids.length > MAX_DELETE_IDS) {
    return Response.json(
      { error: `Delete at most ${MAX_DELETE_IDS} files at a time` },
      { status: 400 }
    );
  }

  const result = await deleteEventMedia({ eventId, ids, actorId: userId });
  return Response.json(result);
}
