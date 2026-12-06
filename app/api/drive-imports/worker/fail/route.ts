import { prisma } from "../../../../../lib/db";
import { settleImportStatus } from "../../../../../lib/drive-imports";
import { itemIdFrom, requireWorker } from "../../_shared";
import { loadItem, parseText } from "../_item";

/* A file did not copy.
 *
 * Two answers, and the difference matters to the employee watching the panel:
 *
 *   final false  the queue has attempts left, so the item goes back to PENDING
 *                and the reason is recorded as the LAST thing that went wrong.
 *                The panel shows the import still running, which it is.
 *   final true   the queue has given up (max_retries 6, then the dead-letter
 *                queue). FAILED, and it appears in the failures list with its
 *                reason, where "Retry failed" can pick it up.
 *
 * The multipart state is left on the row either way, so a retry resumes a 40 GB
 * video from the parts already in R2 rather than starting it again. */

export const maxDuration = 30;

/* Long enough for a Drive or R2 error message, short enough that a runaway
   stack trace cannot fill the column — the value is rendered in the panel. */
const MAX_ERROR = 500;

export async function POST(request: Request) {
  const signed = await requireWorker(request);
  if (signed instanceof Response) return signed;

  const itemId = itemIdFrom(signed.body);
  if (!itemId) return Response.json({ error: "Invalid request" }, { status: 400 });

  const item = await loadItem(itemId);
  if (!item) return Response.json({ ok: true, skipped: true });

  /* A failure report for a file that actually landed. Reachable when the `done`
     callback succeeded but its response was lost and the Worker treated the
     timeout as an error — the row is correct and must not be undone. */
  if (item.status === "DONE" || item.status === "SKIPPED") {
    return Response.json({ ok: true, ignored: true });
  }

  const message = parseText(signed.body.error, MAX_ERROR) ?? "The copy failed";
  const final = signed.body.final === true;

  /* A cancelled import's items stay cancelled: the reason they stopped is the
     cancel, not whatever the Worker hit on its way out. */
  if (item.import.status === "CANCELLED") {
    await prisma.driveImportItem.update({
      where: { id: item.id },
      data: { status: "CANCELLED", error: message }
    });
    return Response.json({ ok: true, cancelled: true });
  }

  await prisma.driveImportItem.update({
    where: { id: item.id },
    data: { status: final ? "FAILED" : "PENDING", error: message }
  });

  /* Called either way, not only for a final failure. A final one can be what
     finishes the import; a retryable one can be what REOPENS it, because the
     item may have been FAILED a moment ago and the import therefore already
     settled. One grouped read on an error path is worth not leaving an import
     marked DONE with a PENDING item under it. */
  await settleImportStatus(item.importId);

  return Response.json({ ok: true, status: final ? "FAILED" : "PENDING" });
}
