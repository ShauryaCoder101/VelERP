import { prisma } from "../../../../../lib/db";
import { requireEmployee } from "../../_shared";

/* "Cancel" — stop copying what has not been copied yet.
 *
 * Cancelling is a database-only act: there is nothing to call in Cloudflare and
 * no way to reach into a queue consumer mid-part. The Worker finds out on its
 * next callback — claim answers { action: "skip" } and progress answers
 * { cancelled: true }, at which point it aborts the multipart upload it holds
 * and drops the message. A 64 MiB part already in flight finishes; the next one
 * never starts.
 *
 * Files that have ALREADY landed stay. They are real files in the event's
 * gallery or category, and removing them would be a deletion — which in this
 * codebase never happens as a side effect of something else (CLAUDE.md). The
 * ordinary media/artifact delete is how they go, if they should.
 *
 * Idempotent: cancelling twice is the same as cancelling once. */

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const employee = await requireEmployee(request);
  if (employee instanceof Response) return employee;

  const { id } = await context.params;

  const row = await prisma.driveImport.findUnique({
    where: { id },
    select: { id: true, status: true }
  });
  if (!row) return Response.json({ error: "Import not found" }, { status: 404 });

  if (row.status === "DONE" || row.status === "FAILED") {
    return Response.json({ error: "This import has already finished" }, { status: 409 });
  }

  /* The import is marked FIRST. Every callback reads the import's status before
     it does anything, so from this moment on a claim is refused even though the
     items below have not been updated yet — whereas marking the items first
     would leave a window where an item is CANCELLED but the import still reads
     RUNNING, and settleImportStatus would then call the import DONE. */
  await prisma.driveImport.update({
    where: { id },
    data: { status: "CANCELLED", finishedAt: new Date() }
  });

  const stopped = await prisma.driveImportItem.updateMany({
    where: { importId: id, status: { in: ["PENDING", "COPYING"] } },
    data: { status: "CANCELLED" }
  });

  return Response.json({ ok: true, cancelled: stopped.count });
}
