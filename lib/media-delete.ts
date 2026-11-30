import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { getProfile, resolveForUrl, type StorageProfile } from "./storage";
import { derivativeKeyFor, displayNameFromFileUrl } from "./uploadKey";
import { releaseQuotaMany } from "./photographers";
import { logUploadFailure } from "./upload-health";

/* Deleting an event's photos and videos — the only place in the ERP where media
 * leaves us for good.
 *
 * Server-only: database, storage credentials and the photographer quota ledger.
 * Authorisation is NOT here, deliberately, for the same reason it is not in
 * lib/media-items.ts: "is this caller the Managing Director" looks nothing like
 * the rest of this file, and burying it here would make this callable without
 * one. The route gates, then calls.
 *
 * Nothing in the schema points AT an Upload row — Event and User are pointed at
 * BY it, and MediaDeletion deliberately holds copies rather than a foreign key —
 * so a hard delete breaks no constraint. Every reader of the table (the staff
 * gallery, /api/share client galleries, the ZIP builder, the folder listing, the
 * skip-already-uploaded check, the per-link stats, upload health) reads live rows
 * with no cached count beside them, so a deleted file simply stops appearing.
 * The one behavioural consequence worth stating: the skip check (
 * app/api/uploads/existing) no longer recognises the file, so re-uploading it
 * sends it again rather than skipping it. That is the right answer — it is gone.
 */

/** The typed word. Exported so the route and the dialog cannot drift from it. */
export const MEDIA_DELETE_CONFIRM = "CONFIRM";

/* One request, one screenful of selection. The ceiling is what keeps the
   storage pass (three objects per file, see below) inside the route's 60 second
   budget; the gallery cannot select more than this anyway. */
export const MAX_DELETE_IDS = 500;

/** Parallel storage deletes. Ten keeps a 500 file batch near 20s and is well
 *  under anything either bucket rate-limits. */
const STORAGE_CONCURRENCY = 10;

type DoomedRow = {
  id: string;
  fileUrl: string;
  fileType: string;
  sizeBytes: bigint | null;
  uploadedBy: string;
  contributorId: string | null;
};

export type MediaDeleteResult = {
  /** Upload rows this call actually removed. */
  deleted: number;
  /* Ids that were asked for and are not accounted for: not in this event, or
     already deleted by someone else. Never a storage failure — by then the row
     is gone and the caller cannot usefully retry (see the storage pass). */
  failed: string[];
};

/* displayNameFromFileUrl runs decodeURIComponent, which throws on a malformed
   %-escape. The audit row must be written either way, so a name we cannot decode
   falls back to the raw last segment rather than failing the deletion. */
const safeName = (fileUrl: string) => {
  try {
    return displayNameFromFileUrl(fileUrl);
  } catch {
    return fileUrl.split("/").pop() || "file";
  }
};

/* Every object one Upload row owns.
 *
 * The original, plus the thumbnail and preview the browser generated beside it
 * (lib/uploadKey.ts derivativeKeyFor) — those are never written to the database,
 * so this function is the only thing that knows they exist, and leaving them
 * behind would mean "deleted" media still costs storage forever.
 *
 * And the archive bucket. rclone copies cold ORIGINALS to the same key in
 * S3_ARCHIVE_BUCKET (lib/archive.ts, lib/storage.ts archiveProfile) and never
 * touches .derived/, so the archive gets the original key and nothing else. It
 * is skipped when the stored URL already resolves to that bucket, so a row whose
 * canonical URL is the archive one is not deleted twice. */
const objectsFor = (fileUrl: string): { profile: StorageProfile; key: string }[] => {
  /* resolveForUrl decodes the key, and decodeURIComponent throws on a malformed
     %-escape. By this point the rows are already deleted and committed, so a
     throw here would surface as a 500 on a deletion that in fact succeeded —
     contained to one row instead, which is then reported as unresolved below. */
  let found: ReturnType<typeof resolveForUrl> = null;
  try {
    found = resolveForUrl(fileUrl);
  } catch {
    found = null;
  }
  if (!found) return [];

  const out = [
    { profile: found.profile, key: found.key },
    { profile: found.profile, key: derivativeKeyFor(found.key, "thumb") },
    { profile: found.profile, key: derivativeKeyFor(found.key, "preview") }
  ];

  const archive = getProfile("archive");
  if (archive && archive.bucket !== found.profile.bucket) {
    out.push({ profile: archive, key: found.key });
  }
  return out;
};

/* The irreversible half, and best effort by design.
 *
 * The row is already gone, which is what was asked for. A bucket that refuses
 * the delete leaves an object costing storage with no row pointing at it, and
 * this log is the ONLY trace of that — but it must not come back as an error the
 * Managing Director is told to retry, because a retry finds no row and deletes
 * nothing. Same contract as the artifact delete.
 *
 * A missing object is not a failure: thumbnails exist only for files uploaded
 * after derivatives shipped, and S3/R2 answer 204 for a key that was never
 * there, so there is nothing to special-case. */
const purgeStorage = async (
  rows: DoomedRow[],
  context: { eventId: string; actorId: string }
): Promise<void> => {
  const targets = rows.flatMap((row) => {
    const objects = objectsFor(row.fileUrl);
    if (objects.length === 0) {
      logUploadFailure({
        route: "uploads/delete",
        action: "delete:unresolved",
        userId: context.actorId,
        eventId: context.eventId,
        key: row.fileUrl,
        uploadId: row.id,
        error: new Error("fileUrl does not resolve to any storage profile")
      });
    }
    return objects.map((object) => ({ ...object, uploadId: row.id }));
  });

  let next = 0;
  const worker = async () => {
    for (;;) {
      const target = targets[next++];
      if (!target) return;
      try {
        await target.profile.client.send(
          new DeleteObjectCommand({ Bucket: target.profile.bucket, Key: target.key })
        );
      } catch (error) {
        logUploadFailure({
          route: "uploads/delete",
          action: `delete:object:${target.profile.id}`,
          userId: context.actorId,
          eventId: context.eventId,
          key: target.key,
          uploadId: target.uploadId,
          error
        });
      }
    }
  };

  /* One object at a time per worker rather than DeleteObjects: the batch API is
     not used anywhere else in this codebase, and a destructive path is the wrong
     place to find out how R2 answers it. 500 files is 2000 single deletes at
     this concurrency, which fits the route's budget. */
  await Promise.all(Array.from({ length: Math.min(STORAGE_CONCURRENCY, targets.length) }, worker));
};

/**
 * Delete photos and videos from one event: the rows, the audit, the quota and
 * the objects.
 *
 * `ids` is filtered by `eventId` in the database, so an id belonging to another
 * event is simply not found — there is no way to reach another event's media
 * through this call.
 *
 * The row, the audit row and the quota refund commit together or not at all, and
 * the rows are claimed with SELECT ... FOR UPDATE. That is what makes a repeated
 * or concurrent call harmless: of two callers sent the same selection the second
 * blocks until the first commits and then finds the rows gone (Postgres
 * re-evaluates the lock target after the wait), so it reports them as `failed`,
 * writes no audit row and refunds nothing. Without the claim both would record
 * the deletion and both would hand the firm its bytes back.
 *
 * Storage comes last, after the commit, because it is the only part that cannot
 * be rolled back.
 */
export async function deleteEventMedia(opts: {
  eventId: string;
  ids: string[];
  /** The Managing Director making the call; recorded on every audit row. */
  actorId: string;
}): Promise<MediaDeleteResult> {
  const { eventId, actorId } = opts;

  const ids = [...new Set(opts.ids.filter((id): id is string => typeof id === "string" && id.length > 0))].slice(
    0,
    MAX_DELETE_IDS
  );
  if (ids.length === 0) return { deleted: 0, failed: [] };

  const rows = await prisma.$transaction(async (tx) => {
    /* Ordered by id, which is what keeps two overlapping deletions from
       deadlocking: both take the Upload locks in the same order, and
       releaseQuotaMany does the same for PhotographerProfile afterwards. */
    const doomed = await tx.$queryRaw<DoomedRow[]>`
      SELECT "id", "fileUrl", "fileType", "sizeBytes", "uploadedBy", "contributorId"
        FROM "Upload"
       WHERE "eventId" = ${eventId}
         AND "id" IN (${Prisma.join(ids)})
       ORDER BY "id"
         FOR UPDATE`;
    if (doomed.length === 0) return [];

    /* The audit first, so a failure writing it cannot leave a deletion with no
       record. It outlives both the Upload row and the event (plain eventId
       column, no foreign key — see the migration). */
    await tx.mediaDeletion.createMany({
      data: doomed.map((row) => ({
        eventId,
        uploadId: row.id,
        fileUrl: row.fileUrl,
        fileName: safeName(row.fileUrl),
        fileType: row.fileType,
        sizeBytes: row.sizeBytes,
        uploadedById: row.uploadedBy,
        contributorId: row.contributorId,
        deletedById: actorId
      }))
    });

    await tx.upload.deleteMany({ where: { eventId, id: { in: doomed.map((row) => row.id) } } });

    /* A photographer firm is charged for what it stores, and the charge sits in
       PhotographerProfile.allocatedBytes with the UploadCharge row already
       settled as "registered" — nothing else will ever revisit it. So the bytes
       have to be handed back here or the firm pays for a file nobody has. Only
       for a PHOTOGRAPHER: employees have no ceiling and no profile row, and
       sizeBytes is null on rows written before the column existed, which is
       unknown rather than zero and must not be guessed at.

       The ORIGINAL's bytes only. The thumbnail and preview slots were charged at
       presign too (app/api/uploads/presign), and their UploadCharge rows settled
       as "registered" long ago — a few hundred KB per file that stays allocated
       after the delete. Reaching into those rows from here would mean a second
       path that moves quota without going through the ledger's settlement states,
       which is the shape of every permanent-debit bug lib/upload-charges.ts and
       lib/photographers.ts were written to end. Under-refunding by a fraction of
       a percent is the safe direction; over-refunding hands out free storage. */
    const firms = await tx.user.findMany({
      where: { id: { in: [...new Set(doomed.map((row) => row.uploadedBy))] }, role: "PHOTOGRAPHER" },
      select: { id: true }
    });
    const isFirm = new Set(firms.map((firm) => firm.id));

    const refunds = doomed
      .filter((row) => row.sizeBytes !== null && isFirm.has(row.uploadedBy))
      .map((row) => ({ userId: row.uploadedBy, bytes: Number(row.sizeBytes) }));
    if (refunds.length > 0) await releaseQuotaMany(refunds, tx);

    return doomed;
  });

  if (rows.length === 0) return { deleted: 0, failed: ids };

  await purgeStorage(rows, { eventId, actorId });

  const gone = new Set(rows.map((row) => row.id));
  return { deleted: rows.length, failed: ids.filter((id) => !gone.has(id)) };
}
