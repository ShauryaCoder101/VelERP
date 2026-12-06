import { prisma } from "../../../../../lib/db";
import {
  contentTypeFor,
  destinationKeyFor,
  keyTooLong,
  mediaProfile,
  settleImportStatus
} from "../../../../../lib/drive-imports";
import { parseDriveUrl } from "../../../../../lib/google-drive";
import { itemIdFrom, requireWorker } from "../../_shared";
import { isStopped, loadItem } from "../_item";

/* The Worker asks "what should I do with this item?" and the ERP answers.
 *
 * This is where the destination key is decided, and that is the security
 * boundary of the whole feature. The Worker holds an R2 binding over the bucket
 * that holds every event's media; it may write only a key that came out of
 * here, and it never computes one itself. A compromised or buggy Worker can
 * therefore overwrite nothing — the key it is given is freshly stamped with a
 * millisecond and 48 bits of nonce, so it names an object that does not exist.
 *
 * The key is minted ONCE and stored. On a resumed copy the same key comes back,
 * because a second mint would send the remaining parts of a 40 GB video to a
 * different object and orphan every part already written. */

export const maxDuration = 30;

export async function POST(request: Request) {
  const signed = await requireWorker(request);
  if (signed instanceof Response) return signed;

  const itemId = itemIdFrom(signed.body);
  if (!itemId) return Response.json({ error: "Invalid request" }, { status: 400 });

  const item = await loadItem(itemId);
  /* An unknown id is a skip, not a 404: the only way the Worker holds one is a
     message for an item whose event (and so whose import, by cascade) was
     deleted, and the queue has to be able to drain it. */
  if (!item) return Response.json({ action: "skip" });

  if (isStopped(item)) {
    /* A cancelled import's PENDING items were already marked, but a message
       delivered a second after the cancel can arrive with the item still
       COPYING — stamped here so nothing is left mid-flight for ever. */
    if (item.import.status === "CANCELLED" && (item.status === "PENDING" || item.status === "COPYING")) {
      await prisma.driveImportItem.update({ where: { id: item.id }, data: { status: "CANCELLED" } });
    }
    return Response.json({ action: "skip" });
  }

  const profile = mediaProfile();
  if (!profile) {
    /* Nothing to write to. A 503 rather than a skip, because the queue should
       retry this: it is a server misconfiguration, not a finished item. */
    return Response.json({ error: "Storage isn't configured" }, { status: 503 });
  }

  const key = item.key ?? destinationKeyFor(item.import, item);

  /* A deep Drive tree with long folder names can exceed storage's 1024-byte key
     limit. Caught here, where the key is minted, because the alternative is a
     file that copies for an hour and dies on the final PUT with a storage error
     nobody can read. Final — a retry would mint the same length again. */
  if (keyTooLong(key)) {
    await prisma.driveImportItem.update({
      where: { id: item.id },
      data: { status: "FAILED", error: "That file's folder path is too long to store" }
    });
    await settleImportStatus(item.importId);
    return Response.json({ action: "skip" });
  }

  /* Scoped to PENDING/COPYING, as an updateMany, the same way progress/route.ts
     is: between the read above and this write the item may have been cancelled
     or reported failed by another message, and claiming it anyway would restart
     a file the panel has already settled. Nothing claimed means nothing to do —
     the queue drops the message. */
  const claimed = await prisma.driveImportItem.updateMany({
    where: { id: item.id, status: { in: ["PENDING", "COPYING"] } },
    data: { status: "COPYING", key, attempts: { increment: 1 }, error: null }
  });
  if (claimed.count === 0) return Response.json({ action: "skip" });

  /* QUEUED -> RUNNING on the first claim, so the panel stops saying "queued"
     the moment bytes start moving. Narrowed to QUEUED rather than going through
     settleImportStatus: that one reads every item's status, and this is the
     hottest callback in the feature.
     updateMany, not update: five Worker consumers claim concurrently, only one
     of them finds the row still QUEUED, and update would throw P2025 at the
     other four — failing a claim that did nothing wrong. */
  if (item.import.status === "QUEUED") {
    await prisma.driveImport.updateMany({
      where: { id: item.importId, status: "QUEUED" },
      data: { status: "RUNNING" }
    });
  }

  /* The resource key for a folder shared by link before Drive's 2021 change.
     Recovered from the stored URL rather than kept in its own column: the URL
     is the only place it ever existed, and parseDriveUrl is the one function
     that knows how Drive spells it. */
  const resourceKey = parseDriveUrl(item.import.driveUrl)?.resourceKey ?? null;

  return Response.json({
    action: "copy",
    driveFileId: item.driveFileId,
    /* The id the resource key BELONGS to — the pasted link's own item, which is
       the folder for a folder import and the file itself for a single file.
       Drive wants the pair `<thatId>/<key>`, which is what lib/google-drive.ts
       sends when listing; pairing the key with the child file's id instead is a
       header Drive ignores, and a pre-2021 link-shared folder then 404s on every
       file with "no longer in Google Drive" as the reason. */
    driveId: item.import.driveId,
    resourceKey,
    exportMimeType: item.exportMimeType,
    // null for an export, which Drive cannot size in advance — the Worker buffers those.
    size: item.size === null ? null : Number(item.size),
    key,
    contentType: contentTypeFor(item),
    /* Multipart resume state. Absent on a first attempt; present when a
       previous invocation ran out of wall time part-way through. */
    uploadId: item.uploadId,
    partSize: item.partSize === null ? null : Number(item.partSize),
    parts: item.parts ?? null
  });
}
