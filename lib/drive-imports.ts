import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { Prisma, type ArtifactCategory, type DriveImport } from "@prisma/client";
import { prisma } from "./db";
import { getProfile, type StorageProfile } from "./storage";
import { signImportRequest } from "./import-signing";
import { driveFileName } from "./google-drive";
import {
  buildUploadKey,
  derivativeKeyFor,
  displayNameFromFileUrl,
  folderFromFileUrl,
  sanitizeSegment
} from "./uploadKey";
import { normalizeFolderPath, pathUnderRoot, MAX_KEY_BYTES } from "./upload-links";
import {
  buildArtifactKey,
  normalizeArtifactSourcePath,
  normalizeFileType
} from "./event-artifacts";
import { kindForFile } from "./artifact-kinds";
import { PREVIEW_EDGE, PREVIEW_JPEG_QUALITY, THUMB_EDGE, THUMB_JPEG_QUALITY } from "./derivatives";
import { logUploadFailure } from "./upload-health";

/* Everything the two sides of a Drive import have to agree about.
 *
 * The ERP decides WHAT is copied and WHERE each file lands; the Cloudflare
 * Worker only moves bytes. Four things therefore have to be computed in exactly
 * one place, because two copies would drift and each drift has a specific
 * consequence:
 *
 *   the destination key     the Worker may write nothing else, so this is the
 *                           authorisation boundary of the whole feature
 *   the stored file name    the dedupe compares names; a name that differs by
 *                           an extension between the two re-imports every
 *                           Google Doc on every run
 *   the dedupe signature    asked once by the preview and again at creation,
 *                           and the two figures are shown to the same person
 *   the counters            the progress panel, the cron and the "is it
 *                           finished" decision all read them
 *
 * Server-only: prisma, storage and a shared secret.
 */

// ---------------------------------------------------------------------------
// Destinations
// ---------------------------------------------------------------------------

/** The import's own shape, as every helper here needs it. */
export type ImportTargeting = Pick<
  DriveImport,
  "eventId" | "target" | "artifactCategory" | "mediaFolder"
>;

export type ItemTargeting = {
  name: string;
  relPath: string;
  mimeType: string;
  exportMimeType: string | null;
};

/**
 * The event-relative folder a MEDIA item lands in: the folder the employee
 * picked, with the file's path inside the Drive folder hung off it.
 *
 * pathUnderRoot sanitises both halves segment by segment — the same function
 * buildUploadKey applies — so "Day 1/Stage" from Drive and the folder the
 * picker shows are the same string.
 */
export const mediaFolderFor = (row: ImportTargeting, item: ItemTargeting) =>
  pathUnderRoot(row.mediaFolder ?? "", item.relPath);

/** The name a Drive file is stored under. Exports gain their extension here. */
export const storedNameFor = (item: ItemTargeting) =>
  driveFileName(item.name, item.exportMimeType).slice(0, 255).trim() || "file";

/** What the finished object's Content-Type will be. */
export const contentTypeFor = (item: ItemTargeting) =>
  normalizeFileType(item.exportMimeType ?? item.mimeType);

/**
 * The destination R2 key. Minted once, at claim, and stored on the item —
 * never recomputed, because both builders stamp the key with Date.now() and a
 * nonce and a second mint would orphan a resumed multipart upload's parts.
 */
export const destinationKeyFor = (row: ImportTargeting, item: ItemTargeting): string => {
  const name = storedNameFor(item);
  if (row.target === "ARTIFACTS") {
    /* The category is NOT NULL for an ARTIFACTS import by construction (the
       create route refuses without one), but the column is nullable because a
       MEDIA import has none — so this falls back rather than asserting. */
    return buildArtifactKey(row.eventId, (row.artifactCategory ?? "CREATIVES") as ArtifactCategory, name);
  }
  return buildUploadKey(row.eventId, mediaFolderFor(row, item), name);
};

/* S3 and R2 both refuse a key over 1024 bytes, and a 40-deep Drive tree with
   long folder names can get there. Checked where the key is minted, because
   the alternative is a file that copies for an hour and fails on the final
   PUT with a storage error nobody can read. */
export const keyTooLong = (key: string) => Buffer.byteLength(key) > MAX_KEY_BYTES;

// ---------------------------------------------------------------------------
// Dedupe
// ---------------------------------------------------------------------------

/* "Already imported" is folder + name + size, not the Drive file id.
 *
 * The id would be the obvious key and is the wrong one: the point of the check
 * is that a 50 GB folder re-pasted after a partial run skips what landed, and
 * what landed may have come from a browser upload, from a previous import, or
 * from a Drive folder that has since been re-created with new ids. Name and
 * size identify a file the way the person asking does.
 *
 * A file whose size is unknown — every Google-native export, since Drive cannot
 * size a render in advance — is NEVER matched. Two documents called "Brief" are
 * not evidence of the same bytes, and the cost of being wrong (a duplicate in
 * the list) is far smaller than the cost of the other mistake (a file the
 * employee believes imported and did not).
 */
const SEP = "\u0000";

/* The size is part of the parameter type, not optional, so a caller cannot
   silently hand over an item without one — which would read as "not a
   duplicate" for every file and re-import the whole folder. */
export type DedupeCandidate = ItemTargeting & { size: number | null };
export type DedupeIndex = { has: (item: DedupeCandidate) => boolean };

export const buildDedupeIndex = async (row: ImportTargeting): Promise<DedupeIndex> => {
  const signatures = new Set<string>();

  if (row.target === "ARTIFACTS") {
    const existing = await prisma.eventArtifact.findMany({
      where: {
        eventId: row.eventId,
        category: (row.artifactCategory ?? undefined) as ArtifactCategory | undefined,
        // Live rows only: a deleted artifact is a file the event no longer has.
        deletedAt: null,
        sizeBytes: { not: null }
      },
      select: { fileName: true, sizeBytes: true }
    });
    for (const a of existing) signatures.add(`${a.fileName}${SEP}${a.sizeBytes}`);

    return {
      has: (item) => {
        if (item.exportMimeType) return false;
        const size = itemSize(item);
        return size === null ? false : signatures.has(`${storedNameFor(item)}${SEP}${size}`);
      }
    };
  }

  /* MEDIA. The folder and the display name are recovered from the stored URL,
     because the key IS the record of where a file sits (lib/uploadKey.ts) —
     there is no folder column to read. Both functions return the SANITISED
     strings the key carries, which is why the candidate side sanitises too. */
  const existing = await prisma.upload.findMany({
    where: { eventId: row.eventId, sizeBytes: { not: null } },
    select: { fileUrl: true, sizeBytes: true }
  });
  for (const u of existing) {
    const folder = normalizeFolderPath(folderFromFileUrl(u.fileUrl, row.eventId));
    signatures.add(`${folder}${SEP}${displayNameFromFileUrl(u.fileUrl)}${SEP}${u.sizeBytes}`);
  }

  return {
    has: (item) => {
      if (item.exportMimeType) return false;
      const size = itemSize(item);
      if (size === null) return false;
      const folder = normalizeFolderPath(mediaFolderFor(row, item));
      return signatures.has(`${folder}${SEP}${sanitizeSegment(storedNameFor(item))}${SEP}${size}`);
    }
  };
};

/* Compared as a decimal STRING, so the Upload/EventArtifact side (a BigInt out
   of Prisma) and the Drive side (a Number) meet without either being coerced
   through the other's type. */
const itemSize = (item: DedupeCandidate) =>
  item.size === null || item.size === undefined ? null : String(item.size);

// ---------------------------------------------------------------------------
// Counters
// ---------------------------------------------------------------------------

export type ImportCounters = {
  itemCount: number;
  doneCount: number;
  doneBytes: number;
  failedCount: number;
  skippedCount: number;
  cancelledCount: number;
  /** PENDING + COPYING — what "still running" means. */
  openCount: number;
};

/**
 * One grouped read per import.
 *
 * doneBytes is the sum of bytesDone across EVERY item, not of the finished
 * ones: the Worker writes it after each 64 MiB part, so a single 40 GB video
 * moves the byte bar while it copies instead of jumping at the end. Skipped
 * items are created with bytesDone already set to their size, so the bar still
 * reaches the total when half the folder was already present.
 */
export const countersFor = async (importId: string): Promise<ImportCounters> => {
  const groups = await prisma.driveImportItem.groupBy({
    by: ["status"],
    where: { importId },
    _count: { _all: true },
    _sum: { bytesDone: true }
  });

  const counters: ImportCounters = {
    itemCount: 0,
    doneCount: 0,
    doneBytes: 0,
    failedCount: 0,
    skippedCount: 0,
    cancelledCount: 0,
    openCount: 0
  };

  for (const group of groups) {
    const n = group._count._all;
    counters.itemCount += n;
    counters.doneBytes += Number(group._sum.bytesDone ?? 0n);
    if (group.status === "DONE") counters.doneCount += n;
    else if (group.status === "FAILED") counters.failedCount += n;
    else if (group.status === "SKIPPED") counters.skippedCount += n;
    else if (group.status === "CANCELLED") counters.cancelledCount += n;
    else counters.openCount += n;
  }

  return counters;
};

/**
 * Settle the import's own status from its items.
 *
 * Called after every terminal item transition. Never touches a CANCELLED
 * import: cancelling is a decision an employee made, and an in-flight callback
 * landing a second later must not quietly turn it back into a running one.
 *
 * FAILED only when every item failed. A folder where 118 of 120 files landed is
 * DONE with two failures listed — calling it FAILED invites someone to re-run
 * the whole 50 GB for the sake of two.
 */
export const settleImportStatus = async (importId: string): Promise<void> => {
  const row = await prisma.driveImport.findUnique({
    where: { id: importId },
    select: { status: true }
  });
  if (!row || row.status === "CANCELLED") return;

  const counters = await countersFor(importId);

  if (counters.openCount > 0) {
    if (row.status !== "RUNNING") {
      await prisma.driveImport.update({
        where: { id: importId },
        data: { status: "RUNNING", finishedAt: null }
      });
    }
    return;
  }

  const everythingFailed = counters.itemCount > 0 && counters.failedCount === counters.itemCount;
  await prisma.driveImport.update({
    where: { id: importId },
    data: {
      status: everythingFailed ? "FAILED" : "DONE",
      finishedAt: new Date(),
      error: everythingFailed ? "Every file failed to copy" : null
    }
  });
};

// ---------------------------------------------------------------------------
// The Worker
// ---------------------------------------------------------------------------

/** Unset means the feature is not switched on; every write path checks first. */
export const workerBaseUrl = () => {
  const raw = process.env.IMPORT_WORKER_URL;
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/$/, "");
  return /^https:\/\/[^\s]+$/.test(trimmed) ? trimmed : null;
};

export const WORKER_OFF_MESSAGE = "Google Drive import isn't switched on yet";

/* One queue message per file, so the batches are only about the size of the
   enqueue REQUEST. 100 ids is roughly 4 KB — comfortably inside any body limit,
   and small enough that a failure costs one batch rather than the import. */
const ENQUEUE_BATCH = 100;

/**
 * Ask the Worker to queue these items. Returns the first failure's message, or
 * null when every batch was accepted.
 *
 * Deliberately NOT fatal to the caller: the items are already PENDING in the
 * database and the failure is recorded on DriveImport.error, which is what
 * requeueNeverQueued below looks for. A 201 with "couldn't reach the importer"
 * is a better answer than a 500 that leaves the employee unsure whether the
 * import exists — but it is only true because the message is recorded, so a
 * caller that swallows it strands every item it just created.
 */
export const enqueueItems = async (itemIds: string[]): Promise<string | null> => {
  const base = workerBaseUrl();
  if (!base) return WORKER_OFF_MESSAGE;

  for (let at = 0; at < itemIds.length; at += ENQUEUE_BATCH) {
    const body = JSON.stringify({ itemIds: itemIds.slice(at, at + ENQUEUE_BATCH) });
    const headers = signImportRequest(body);
    if (!headers) return "The importer's shared secret isn't configured on the server";

    let response: Response;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        response = await fetch(`${base}/enqueue`, {
          method: "POST",
          headers,
          body,
          signal: controller.signal,
          cache: "no-store"
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      console.error(`[drive-import] enqueue failed: ${(error as Error)?.name ?? "Error"}`);
      return "Couldn't reach the importer. It will be retried automatically.";
    }

    if (!response.ok) {
      console.error(`[drive-import] enqueue rejected: ${response.status}`);
      return "The importer refused the batch. It will be retried automatically.";
    }
  }

  return null;
};

/* How many never-queued items one sweep takes on. Each 100 of them is one
   enqueue round trip against a healthy Worker (~100 ms), and an unreachable one
   costs a single 15 s timeout rather than ten, because enqueueItems returns on
   the first failing batch. */
export const REQUEUE_LIMIT = 1000;

/**
 * Re-queue items that are PENDING because their enqueue never reached the
 * Worker — the one failure nothing else recovers from.
 *
 * The create and retry routes both answer 201/200 with a warning when
 * enqueueItems fails, on the grounds that the rows survive and something will
 * pick them up. Nothing did: the cron's stuck-item sweep only ever looked at
 * COPYING, and "Retry failed" only ever selected FAILED. An import whose enqueue
 * failed therefore sat at QUEUED for ever with a bar that never moved and no
 * button that could do anything about it, and the only way out was Cancel plus
 * re-pasting the link — which re-copies from scratch.
 *
 * The predicate is narrow on purpose. A PENDING item with attempts 0 is
 * indistinguishable from one WAITING ITS TURN in the queue (one message per
 * file, max_concurrency 5, so a 20,000-file folder has messages queued for
 * hours), and re-queueing those would put two consumers on one file. What
 * separates the two is DriveImport.error: the enqueue failure recorded it, and
 * it is cleared only once the items it stranded have been queued — which is
 * also what stops the next sweep from queueing the same ids a second time.
 */
export const requeueNeverQueued = async (opts: {
  /** One import (the "Retry failed" button), or every one of them (the cron). */
  importId?: string;
  /** The cron's staleness cutoff; omitted for a person pressing a button. */
  updatedBefore?: Date;
  limit: number;
}): Promise<{ requeued: number; enqueueError: string | null }> => {
  const where: Prisma.DriveImportItemWhereInput = {
    status: "PENDING",
    // Never claimed: an item a consumer has touched is the queue's business.
    attempts: 0,
    ...(opts.updatedBefore ? { updatedAt: { lt: opts.updatedBefore } } : {}),
    import: {
      ...(opts.importId ? { id: opts.importId } : {}),
      status: { in: ["QUEUED", "RUNNING"] },
      error: { not: null }
    }
  };

  const items = await prisma.driveImportItem.findMany({
    where,
    select: { id: true, importId: true },
    orderBy: { updatedAt: "asc" },
    take: opts.limit
  });
  if (!items.length) return { requeued: 0, enqueueError: null };

  const ids = items.map((item) => item.id);
  const enqueueError = await enqueueItems(ids);
  // The marker stands, so the next sweep tries the same ids again.
  if (enqueueError) return { requeued: 0, enqueueError };

  /* Cleared per import, and only for the ones this pass finished. A folder with
     more never-queued items than the limit keeps its marker so the remainder is
     swept next time, instead of being stranded by the clear. */
  const importIds = [...new Set(items.map((item) => item.importId))];
  const leftBehind = await prisma.driveImportItem.groupBy({
    by: ["importId"],
    where: { ...where, importId: { in: importIds }, id: { notIn: ids } },
    _count: { _all: true }
  });
  const stillStranded = new Set(leftBehind.map((group) => group.importId));
  const finished = importIds.filter((id) => !stillStranded.has(id));
  if (finished.length) {
    await prisma.driveImport.updateMany({
      where: { id: { in: finished } },
      data: { error: null }
    });
  }

  return { requeued: ids.length, enqueueError: null };
};

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/** The media bucket, or null when storage is unconfigured. */
export const mediaProfile = (): StorageProfile | null => getProfile("media");

/**
 * Register a finished copy and return the row id to stamp on the item.
 *
 * Idempotent on both paths — (eventId, fileUrl) is unique on EventArtifact and
 * read-then-create on Upload — because the `done` callback is a queue callback:
 * a response lost on the wire means the Worker reports the same file again, and
 * a second gallery row for one object is something no employee can untangle.
 */
export const registerCopy = async (args: {
  row: DriveImport;
  item: ItemTargeting & { key: string };
  sizeBytes: bigint | null;
  profile: StorageProfile;
}): Promise<string> => {
  const { row, item, sizeBytes, profile } = args;
  const fileUrl = `${profile.publicBaseUrl}/${item.key}`;
  const fileType = contentTypeFor(item);

  if (row.target === "ARTIFACTS") {
    const category = (row.artifactCategory ?? "CREATIVES") as ArtifactCategory;
    try {
      const created = await prisma.eventArtifact.create({
        data: {
          eventId: row.eventId,
          category,
          /* Derived from the file, exactly as a browser registration derives it:
             the sorter's promise is that one file always lands in one type
             folder, which only holds if one function decides. */
          kind: kindForFile(storedNameFor(item), fileType),
          /* The Drive sub-folder becomes the provenance label, the same way a
             dropped folder's webkitRelativePath does. */
          sourcePath: normalizeArtifactSourcePath(item.relPath),
          fileUrl,
          fileName: storedNameFor(item),
          fileType,
          sizeBytes,
          uploadedById: row.createdById
        },
        select: { id: true }
      });
      return created.id;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const winner = await prisma.eventArtifact.findFirst({
          where: { eventId: row.eventId, fileUrl },
          select: { id: true }
        });
        if (winner) return winner.id;
      }
      throw error;
    }
  }

  const already = await prisma.upload.findFirst({
    where: { eventId: row.eventId, fileUrl },
    select: { id: true }
  });
  if (already) return already.id;

  const upload = await prisma.upload.create({
    data: {
      eventId: row.eventId,
      fileUrl,
      fileType,
      /* The import's creator owns the files. An import is an employee action
         and employees have no quota, so there is no ledger to settle and no
         contributor to record. */
      uploadedBy: row.createdById,
      sizeBytes
    },
    select: { id: true }
  });
  return upload.id;
};

// ---------------------------------------------------------------------------
// Derivatives
// ---------------------------------------------------------------------------

/* The gallery renders a 400px thumb and a 1600px preview and never the
   original, because browsing a 300 GB shoot at full resolution is the whole
   cost problem. The browser makes them at upload time (lib/derivatives.ts); a
   Drive import has no browser in the loop, so they are made here instead — same
   edges, same JPEG quality, same keys, so an imported photo and an uploaded one
   are indistinguishable to every reader.

   Images only: a video poster frame needs a decoder the server does not have.
   So an imported video is a thumb-less row, which a browser upload never
   produces (lib/derivatives.ts renders a frame for every video/*) — and BOTH
   galleries' <img> onError therefore had to stop treating a missing thumbnail as
   "serve the original instead". For a 12 GB video that fallback was the whole
   file, streamed into a 200px tile on every page view (EventMedia.tsx,
   MediaGallery.tsx: a video tile now falls through to its play badge). */
const DERIVABLE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/tiff",
  "image/gif",
  "image/avif"
]);

/* 60 MB of JPEG decodes to a few hundred MB of raw pixels, which is what the
   function's memory actually has to hold. Above it the original simply serves
   itself, which is what happens today for every HEIC the browser could not
   decode. */
const MAX_DERIVATIVE_SOURCE_BYTES = 60 * 1024 * 1024;

export const shouldMakeDerivatives = (fileType: string, size: bigint | null) =>
  DERIVABLE_TYPES.has(fileType) &&
  size !== null &&
  size > 0n &&
  size <= BigInt(MAX_DERIVATIVE_SOURCE_BYTES);

/**
 * Read the imported original back out of R2 and write its thumb and preview
 * beside it. Best-effort by contract: a failure is logged and the import is
 * still a success, because a missing derivative costs a slower gallery tile and
 * a missing file costs the delivery.
 */
export const makeDerivativesFromStorage = async (args: {
  profile: StorageProfile;
  key: string;
  importId: string;
  userId: string;
  eventId: string;
}): Promise<{ thumb: boolean; preview: boolean }> => {
  const { profile, key } = args;
  const result = { thumb: false, preview: false };

  try {
    /* Imported lazily so that a runtime without sharp — or a build where it was
       pruned — costs the derivatives and nothing else. Without this the whole
       `done` callback would 500 and the file would never register. */
    const sharp = (await import("sharp")).default;

    const object = await profile.client.send(
      new GetObjectCommand({ Bucket: profile.bucket, Key: key })
    );
    if (!object.Body) return result;
    const original = Buffer.from(await object.Body.transformToByteArray());

    /* fit "inside" + withoutEnlargement is exactly what the browser's
       Math.min(1, maxEdge / Math.max(w, h)) does: scale the longest edge down
       to the limit, never up. `.rotate()` with no angle applies the EXIF
       orientation, which createImageBitmap also does — without it every
       portrait photo off a phone would import sideways while the same photo
       uploaded from a browser is upright. */
    const render = (edge: number, quality: number) =>
      sharp(original, { failOn: "none" })
        .rotate()
        .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality })
        .toBuffer();

    const [thumb, preview] = await Promise.all([
      render(THUMB_EDGE, THUMB_JPEG_QUALITY),
      render(PREVIEW_EDGE, PREVIEW_JPEG_QUALITY)
    ]);

    await Promise.all([
      profile.client.send(
        new PutObjectCommand({
          Bucket: profile.bucket,
          Key: derivativeKeyFor(key, "thumb"),
          Body: thumb,
          ContentType: "image/jpeg",
          ContentLength: thumb.byteLength
        })
      ),
      profile.client.send(
        new PutObjectCommand({
          Bucket: profile.bucket,
          Key: derivativeKeyFor(key, "preview"),
          Body: preview,
          ContentType: "image/jpeg",
          ContentLength: preview.byteLength
        })
      )
    ]);

    result.thumb = true;
    result.preview = true;
  } catch (error) {
    logUploadFailure({
      route: "drive-imports/worker/done",
      action: "derivatives",
      userId: args.userId,
      eventId: args.eventId,
      key,
      error
    });
  }

  return result;
};

// ---------------------------------------------------------------------------
// The shape the UI reads
// ---------------------------------------------------------------------------

/* How many failures travel with one import. A 20,000-file folder that lost its
   share permission mid-run fails every file, and the panel needs the reasons,
   not the list — the reasons are almost always one string repeated. */
const MAX_FAILURES = 50;

export type ImportSummary = {
  id: string;
  target: DriveImport["target"];
  artifactCategory: ArtifactCategory | null;
  mediaFolder: string | null;
  driveName: string;
  driveUrl: string;
  status: DriveImport["status"];
  fileCount: number;
  totalBytes: number;
  doneCount: number;
  doneBytes: number;
  failedCount: number;
  skippedCount: number;
  createdAt: Date;
  finishedAt: Date | null;
  error: string | null;
  createdBy: { name: string };
  failures: { itemId: string; name: string; relPath: string; error: string | null }[];
};

/**
 * One event's imports, newest first, with their counters and failures.
 *
 * Two queries whatever the number of imports — the rows and one grouped read of
 * every item — plus one small read for each import that actually HAS failures,
 * which is normally none. This is polled every five seconds while anything is
 * running, so the counters deliberately do not cost a round trip per import.
 */
export const loadImportSummaries = async (
  eventId: string,
  take: number
): Promise<ImportSummary[]> => {
  const rows = await prisma.driveImport.findMany({
    where: { eventId },
    orderBy: { createdAt: "desc" },
    take,
    select: {
      id: true,
      target: true,
      artifactCategory: true,
      mediaFolder: true,
      driveName: true,
      driveUrl: true,
      status: true,
      fileCount: true,
      totalBytes: true,
      createdAt: true,
      finishedAt: true,
      error: true,
      createdBy: { select: { name: true } }
    }
  });
  if (!rows.length) return [];

  const ids = rows.map((row) => row.id);

  const groups = await prisma.driveImportItem.groupBy({
    by: ["importId", "status"],
    where: { importId: { in: ids } },
    _count: { _all: true },
    _sum: { bytesDone: true }
  });

  type Tally = { done: number; failed: number; skipped: number; bytes: number };
  const tallies = new Map<string, Tally>();
  for (const group of groups) {
    const tally = tallies.get(group.importId) ?? { done: 0, failed: 0, skipped: 0, bytes: 0 };
    const n = group._count._all;
    tally.bytes += Number(group._sum.bytesDone ?? 0n);
    if (group.status === "DONE") tally.done += n;
    else if (group.status === "FAILED") tally.failed += n;
    else if (group.status === "SKIPPED") tally.skipped += n;
    tallies.set(group.importId, tally);
  }

  /* One bounded read PER IMPORT THAT HAS FAILURES, not one page shared between
     them. Shared and ordered by importId, a single 20,000-file import that lost
     its share permission mid-run consumed the whole page, and every import after
     it rendered "N failed" with an empty list and no "Show failures" button —
     the reasons this panel exists to show, missing from exactly the rows a
     person would look at. The grouped read above already says which imports have
     any, so this asks about none in the ordinary case and at most `take` of
     them, each a MAX_FAILURES slice off the ([importId, status]) index. */
  const failures = new Map<string, ImportSummary["failures"]>();
  await Promise.all(
    ids
      .filter((id) => (tallies.get(id)?.failed ?? 0) > 0)
      .map(async (importId) => {
        const failed = await prisma.driveImportItem.findMany({
          where: { importId, status: "FAILED" },
          orderBy: { updatedAt: "desc" },
          take: MAX_FAILURES,
          select: { id: true, name: true, relPath: true, error: true }
        });
        failures.set(
          importId,
          failed.map((item) => ({
            itemId: item.id,
            name: item.name,
            relPath: item.relPath,
            error: item.error
          }))
        );
      })
  );

  return rows.map((row) => {
    const tally = tallies.get(row.id);
    return {
      id: row.id,
      target: row.target,
      artifactCategory: row.artifactCategory,
      mediaFolder: row.mediaFolder,
      driveName: row.driveName,
      driveUrl: row.driveUrl,
      status: row.status,
      fileCount: row.fileCount,
      // BigInt is not JSON-serialisable; byte counts are far inside Number's exact range.
      totalBytes: Number(row.totalBytes),
      doneCount: tally?.done ?? 0,
      doneBytes: tally?.bytes ?? 0,
      failedCount: tally?.failed ?? 0,
      skippedCount: tally?.skipped ?? 0,
      createdAt: row.createdAt,
      finishedAt: row.finishedAt,
      error: row.error,
      createdBy: { name: row.createdBy.name },
      failures: failures.get(row.id) ?? []
    };
  });
};
