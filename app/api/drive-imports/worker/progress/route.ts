import { Prisma } from "@prisma/client";
import { prisma } from "../../../../../lib/db";
import { itemIdFrom, requireWorker } from "../../_shared";
import { loadItem, parseBytes, parseParts, parseText } from "../_item";

/* The Worker reports after every 64 MiB part, and the ERP writes it down.
 *
 * This is what makes a 40 GB video possible at all. A queue consumer gets 15
 * minutes of wall time; the Worker stops starting new parts at about 11 and
 * re-enqueues the same message, and the next invocation resumes from the upload
 * id and the parts recorded here instead of starting the file again. Without
 * this row a file larger than one invocation could copy for ever and never
 * finish.
 *
 * It is also how a cancel reaches the Worker: there is no way to interrupt a
 * queue consumer, so the answer carries `cancelled` and the Worker aborts the
 * multipart upload it is holding and drops the message. */

export const maxDuration = 30;

export async function POST(request: Request) {
  const signed = await requireWorker(request);
  if (signed instanceof Response) return signed;

  const itemId = itemIdFrom(signed.body);
  if (!itemId) return Response.json({ error: "Invalid request" }, { status: 400 });

  const item = await loadItem(itemId);
  /* Unknown or already finished: answer cancelled so the Worker tidies up its
     multipart upload and stops, rather than retrying against a row that will
     never accept the result. */
  if (!item || item.status === "DONE" || item.status === "SKIPPED") {
    return Response.json({ ok: true, cancelled: true });
  }

  const cancelled = item.import.status === "CANCELLED" || item.status === "CANCELLED";

  const uploadId = parseText(signed.body.uploadId, 1024);
  const partSize = parseBytes(signed.body.partSize);
  const bytesDone = parseBytes(signed.body.bytesDone);
  const parts = parseParts(signed.body.parts);

  /* The length the Worker MEASURED, which supersedes the figure the listing
     recorded: that one was Drive's answer when the folder was walked, and a
     50 GB folder's queue can be hours long. Optional, and only ever written when
     it is a real number — the Worker is the only caller and always sends it, but
     an older deployment would not.
   *
     Two things read it. The Worker compares it against this column on its next
     claim to decide whether the parts in R2 still describe the same file, and
     the dedupe compares it (via the registered row) the next time somebody
     pastes the folder. Both want the measurement, not the listing. */
  const measured = parseBytes(signed.body.size);

  /* All four or none. A half-written resume record is worse than no resume
     record: the next claim would hand the Worker an upload id with the wrong
     part list and completeMultipartUpload would reject the finished file. */
  if (!uploadId || partSize === null || partSize <= 0n || bytesDone === null || !parts) {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }

  /* Not written when the import is cancelled — there is nothing left to resume,
     and the row should keep the state the cancel left it in. The Worker is told
     so and aborts.
   *
   * Scoped to PENDING/COPYING, as an updateMany, for the one case that is not
   * obvious: a message the queue has already dead-lettered can still be in
   * flight, and its progress call would otherwise flip a FAILED item back to
   * COPYING — leaving the import RUNNING with nothing working on it until the
   * daily cron notices 45 minutes later. A no-op update is the right answer
   * there, and updateMany gives one instead of a P2025. */
  if (!cancelled) {
    await prisma.driveImportItem.updateMany({
      where: { id: item.id, status: { in: ["PENDING", "COPYING"] } },
      data: {
        uploadId,
        partSize,
        ...(measured !== null && measured > 0n ? { size: measured } : {}),
        /* Cast because Prisma types a Json column as InputJsonValue and an
           array of plain objects does not narrow to it on its own. The shape is
           validated by parseParts, which is the actual guarantee. */
        parts: parts as unknown as Prisma.InputJsonValue,
        bytesDone,
        /* Still copying — and `updatedAt` moves, which is what keeps the daily
           cron from treating a long but healthy copy as stuck. */
        status: "COPYING"
      }
    });
  }

  return Response.json({ ok: true, cancelled });
}
