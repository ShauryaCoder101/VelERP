import { prisma } from "../../../../../lib/db";
import {
  enqueueItems,
  requeueNeverQueued,
  REQUEUE_LIMIT,
  settleImportStatus,
  WORKER_OFF_MESSAGE,
  workerBaseUrl
} from "../../../../../lib/drive-imports";
import { isImportSigningConfigured } from "../../../../../lib/import-signing";
import { requireEmployee } from "../../_shared";

/* "Retry failed" — put the files that failed back in the queue.
 *
 * Two kinds of file need it, and the second one has no other way out:
 *
 *   FAILED        the queue gave up on it. Re-queued with `attempts` reset,
 *                 because that is what the retry ceiling is measured against —
 *                 a file that exhausted six attempts yesterday has to be
 *                 allowed six more today.
 *   never queued  PENDING, untouched, on an import whose enqueue never reached
 *                 the Worker. No message for it was ever created, so no
 *                 callback will ever arrive and no failure is listed; without
 *                 this the only way out was Cancel plus re-pasting the link,
 *                 which re-copies the whole folder from scratch. The daily cron
 *                 sweeps these too, but a person watching a stuck bar should
 *                 not have to wait a day.
 *
 * The multipart state is deliberately LEFT ALONE. A 40 GB video that failed on
 * its last part has 39 GB of parts sitting in R2 against its upload id, and the
 * Worker resumes from claim.parts; clearing them would re-copy the lot and
 * leave the old parts to be swept. If R2 will not accept that upload any more,
 * the Worker is the half that notices and starts the file again
 * (workers/drive-import/src/copy.ts, DeadResume). */

// Two enqueue calls (stranded items, then the FAILED ones) can each wait out a 15 s timeout.
export const maxDuration = 60;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const employee = await requireEmployee(request);
  if (employee instanceof Response) return employee;

  if (!workerBaseUrl() || !isImportSigningConfigured()) {
    return Response.json({ error: WORKER_OFF_MESSAGE }, { status: 503 });
  }

  const { id } = await context.params;

  const row = await prisma.driveImport.findUnique({
    where: { id },
    select: { id: true, status: true }
  });
  if (!row) return Response.json({ error: "Import not found" }, { status: 404 });

  /* A cancelled import's outstanding items are CANCELLED, not FAILED, so there
     would be nothing to re-queue — and silently returning "0 retried" reads as
     a broken button. Starting again means pasting the link again, which also
     re-checks what the event has since gained. */
  if (row.status === "CANCELLED") {
    return Response.json(
      { error: "This import was cancelled. Paste the link again to start a new one." },
      { status: 409 }
    );
  }

  const failed = await prisma.driveImportItem.findMany({
    where: { importId: id, status: "FAILED" },
    select: { id: true }
  });
  const ids = failed.map((item) => item.id);

  /* The never-queued files FIRST, while the failed ones are still FAILED.
   *
   * One import can hold both — a create whose first batch of 100 was accepted
   * and whose second was refused leaves 100 files copying (some of which may
   * then fail) and 200 with no message behind them. Running this before the
   * flip below is what keeps the two sets apart: afterwards the failed items are
   * PENDING with attempts 0 too, and requeueNeverQueued would pick them up and
   * send a second message for each.
   *
   * No staleness cutoff here, unlike the cron's sweep: a person pressed the
   * button on an import the panel is showing as stuck. */
  const stranded = await requeueNeverQueued({ importId: id, limit: REQUEUE_LIMIT });

  if (ids.length) {
    /* Scoped to the ids just read AND to status FAILED: an item the Worker
       claimed in the meantime is COPYING, and resetting it to PENDING would have
       the queue copy one file twice. */
    await prisma.driveImportItem.updateMany({
      where: { id: { in: ids }, status: "FAILED" },
      data: { status: "PENDING", attempts: 0, error: null }
    });

    /* RUNNING again, and finishedAt cleared, before the enqueue: the panel
       should say "running" the moment the button is pressed rather than after
       the first callback. */
    await settleImportStatus(id);
  }

  const error = (ids.length ? await enqueueItems(ids) : null) ?? stranded.enqueueError;

  /* Written once, after both enqueues have had their say, because this column is
     the marker the cron sweep and the branch above look for. Clearing it on the
     way out of a press that only re-queued the FAILED half would strand the
     other half for good — and a press that re-queued nothing at all does not
     write to the row, so it cannot wipe the note on an import that simply has
     nothing left to retry. */
  const requeued = ids.length + stranded.requeued;
  if (requeued > 0 || stranded.enqueueError) {
    await prisma.driveImport.update({ where: { id }, data: { error } });
  }
  return error
    ? Response.json({ ok: true, requeued, warning: error })
    : Response.json({ ok: true, requeued });
}
