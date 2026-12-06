import { Prisma } from "@prisma/client";
import { prisma } from "../../../lib/db";
import {
  canonicalDriveUrl,
  DriveError,
  isDriveConfigured,
  listTree,
  parseDriveUrl,
  type DriveTreeFile
} from "../../../lib/google-drive";
import {
  buildDedupeIndex,
  enqueueItems,
  loadImportSummaries,
  WORKER_OFF_MESSAGE,
  workerBaseUrl
} from "../../../lib/drive-imports";
import { isImportSigningConfigured } from "../../../lib/import-signing";
import { normalizeFolderPath } from "../../../lib/upload-links";
import { parseImportRequest, requireEmployee } from "./_shared";

/* Create an import, and list an event's imports.
 *
 * "Start import" is the only write in the feature that an employee makes
 * directly: it re-lists the Drive folder, decides what is new, writes one row
 * per file and hands the ids to the Worker's queue. Everything after that
 * happens in Cloudflare and comes back through the callbacks under ./worker.
 *
 * The folder is listed AGAIN rather than trusting the preview's answer. The
 * preview is a separate request, possibly minutes old, and its figures came
 * back to a browser — so treating them as the work list would let a caller
 * nominate the files, the sizes and (through relPath) the destination folders.
 * Re-listing costs one more pass over the Drive API and makes the stored rows
 * the server's own description of the folder. */

export const maxDuration = 60;

/** The progress panel's page. Twenty imports is months of a busy event. */
const LIST_LIMIT = 20;

/* One insert per 500 files. The cap is 20,000 files (lib/google-drive.ts
   MAX_TREE_FILES) and a single createMany of that many rows is a multi-megabyte
   statement; 500 keeps each one small enough to be unremarkable. */
const INSERT_CHUNK = 500;

export async function GET(request: Request) {
  const employee = await requireEmployee(request);
  if (employee instanceof Response) return employee;

  const eventId = new URL(request.url).searchParams.get("eventId");
  if (!eventId) return Response.json({ error: "Missing eventId" }, { status: 400 });

  return Response.json({ imports: await loadImportSummaries(eventId, LIST_LIMIT) });
}

export async function POST(request: Request) {
  const employee = await requireEmployee(request);
  if (employee instanceof Response) return employee;

  const parsed = await parseImportRequest(request);
  if (parsed instanceof Response) return parsed;

  /* BEFORE anything is written, as the contract requires. An import row with no
     Worker to serve it is a row that sits at QUEUED for ever and shows up in the
     panel as a stuck import — worse than a clear refusal.

     The signing secret is checked in the same breath and answers the same way:
     without it the enqueue cannot be signed and the callbacks could not be
     verified, so the feature is equally not switched on. */
  if (!workerBaseUrl() || !isImportSigningConfigured() || !isDriveConfigured()) {
    return Response.json({ error: WORKER_OFF_MESSAGE }, { status: 503 });
  }

  const link = parseDriveUrl(parsed.url);
  if (!link) {
    return Response.json(
      { error: "That doesn't look like a Google Drive link. Copy the folder's share link from Drive." },
      { status: 400 }
    );
  }

  let tree: { name: string; kind: "folder" | "file"; files: DriveTreeFile[] };
  try {
    tree = await listTree(link.id, link.resourceKey);
  } catch (error) {
    if (error instanceof DriveError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }

  if (!tree.files.length) {
    return Response.json({ error: "That Drive folder has no files in it" }, { status: 400 });
  }

  /* Same default as the preview, so "Start import" without touching the folder
     field puts the files exactly where the preview said it would. */
  const mediaFolder =
    parsed.target === "MEDIA"
      ? parsed.mediaFolder ?? (tree.kind === "folder" ? normalizeFolderPath(tree.name) : "")
      : null;

  const targeting = { ...parsed, mediaFolder };
  const index = await buildDedupeIndex(targeting);

  /* Already-present files become SKIPPED rows rather than being dropped.
     fileCount and totalBytes then describe the WHOLE folder, which is what the
     preview showed — so a re-pasted 50 GB folder reads "120 files · 108 already
     imported" in the panel too, instead of "12 files" with no account of the
     other 108. Nothing claims a SKIPPED item: only PENDING ids are enqueued. */
  let totalBytes = 0n;
  const items = tree.files.map((file) => {
    const size = file.size === null ? null : BigInt(file.size);
    if (size !== null) totalBytes += size;
    const skipped = index.has(file);
    return {
      driveFileId: file.driveFileId,
      name: file.name,
      relPath: file.relPath,
      mimeType: file.mimeType,
      exportMimeType: file.exportMimeType,
      size,
      status: skipped ? ("SKIPPED" as const) : ("PENDING" as const),
      /* A skipped file's bytes are already accounted for, so they count towards
         the byte bar immediately — otherwise a mostly-skipped import would
         finish with the bar a long way short of its own total. */
      bytesDone: skipped ? size ?? 0n : 0n
    };
  });

  let created;
  try {
    created = await prisma.driveImport.create({
      data: {
        eventId: parsed.eventId,
        target: parsed.target,
        artifactCategory: parsed.artifactCategory,
        mediaFolder,
        driveId: link.id,
        /* Rebuilt from the id and the resource key rather than stored as pasted.
           The column is read back by the claim callback — the resource key a
           pre-2021 link carries is the second half of the credential for that
           folder and has nowhere else to live — and it is also handed to every
           employee's browser by GET /api/drive-imports, so what it holds has to
           be a Drive link and not whatever string happened to contain an id (see
           canonicalDriveUrl). */
        driveUrl: canonicalDriveUrl(link),
        driveName: tree.name.slice(0, 255),
        createdById: employee.id,
        fileCount: tree.files.length,
        totalBytes
      },
      select: { id: true }
    });
  } catch (error) {
    /* The event went away between parseImportRequest's check and here — the one
       way the foreign key can fail for a caller that did everything right. */
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      return Response.json({ error: "Event not found" }, { status: 404 });
    }
    throw error;
  }

  for (let at = 0; at < items.length; at += INSERT_CHUNK) {
    await prisma.driveImportItem.createMany({
      data: items.slice(at, at + INSERT_CHUNK).map((item) => ({ ...item, importId: created.id }))
    });
  }

  const pending = await prisma.driveImportItem.findMany({
    where: { importId: created.id, status: "PENDING" },
    select: { id: true }
  });

  /* Nothing to copy: the whole folder is already here. Settled immediately
     rather than left QUEUED, so the panel shows it finished instead of looking
     stuck waiting for a queue that was never given anything. */
  let error: string | null = null;
  if (!pending.length) {
    await prisma.driveImport.update({
      where: { id: created.id },
      data: { status: "DONE", finishedAt: new Date() }
    });
  } else {
    /* Recorded on the row rather than thrown, and the RECORD is what makes that
       safe: the items stay PENDING, and DriveImport.error is the marker both the
       daily cron's sweep and "Retry failed" look for when they re-queue items
       whose enqueue never reached the Worker (lib/drive-imports.ts
       requeueNeverQueued). So a Worker that was briefly unreachable is a delay,
       not a lost import — whereas a 500 here would leave the employee unsure
       whether the import exists at all. */
    error = await enqueueItems(pending.map((item) => item.id));
    if (error) {
      await prisma.driveImport.update({ where: { id: created.id }, data: { error } });
    }
  }

  /* Looked up BY ID in the page rather than taken as the first row: two imports
     started in the same millisecond sort arbitrarily, and handing the dialog
     somebody else's import would show the wrong progress bar. */
  const page = await loadImportSummaries(parsed.eventId, LIST_LIMIT);
  const summary = page.find((row) => row.id === created.id) ?? null;
  return Response.json({ import: summary, warning: error }, { status: 201 });
}
