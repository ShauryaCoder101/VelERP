-- Google Drive imports: staff paste a Drive folder link into an event's Media
-- section or an Event Artifacts category, and a Cloudflare Worker copies the
-- files Drive -> R2 directly. Nothing travels through the laptop, so a 50 GB
-- folder keeps copying with the tab closed.
--
-- Two tables, because the two halves of the job have different lifetimes. The
-- import is the request — one pasted link, one destination, one set of counters
-- the progress panel reads. The item is one file, and it is also that file's
-- RESUME RECORD: a 40 GB video cannot be copied inside one Worker invocation,
-- so the upload id and the parts already written live on the row and the next
-- invocation picks up from them instead of starting the file again.
--
-- The destination key is a column, set by the ERP when the Worker claims the
-- item, and not something the Worker computes. That is the security boundary of
-- the whole feature: the Worker holds an R2 binding over the bucket that holds
-- every event's media, and it may only ever write a key the ERP handed it.
--
-- Purely additive: three new enums, two new tables, and no change to anything
-- that exists.
--
-- Hand-written, because this project's migration history has drifted from the
-- live database (sales_module.sql was applied directly) and `prisma migrate dev`
-- therefore wants a destructive reset. Apply with `npx prisma migrate deploy` —
-- never `migrate dev`.

-- CreateEnum
-- MEDIA lands as an "Upload" row under uploads/<eventId>/; ARTIFACTS lands as
-- an "EventArtifact" row under artifacts/<eventId>/<CATEGORY>/. Different
-- tables under different key prefixes, which is what keeps an internal deck out
-- of a client's gallery (see 20261023000000_event_artifacts).
CREATE TYPE "DriveImportTarget" AS ENUM ('MEDIA', 'ARTIFACTS');

-- CreateEnum
-- FAILED is reserved for "every single file failed". A partial failure stays
-- DONE with a non-empty failure list, because the files that did land are real
-- files the event now holds and calling the import failed would invite someone
-- to re-run the whole 50 GB.
CREATE TYPE "DriveImportStatus" AS ENUM ('QUEUED', 'RUNNING', 'DONE', 'FAILED', 'CANCELLED');

-- CreateEnum
-- SKIPPED is set at creation for a file the event already holds. Recorded as a
-- row rather than dropped silently so that the preview's "108 already imported"
-- and the progress panel's figures are the same figures — otherwise a re-pasted
-- folder shows 120 files in the dialog and 12 in the panel, and nobody can tell
-- whether 108 files were skipped or lost.
CREATE TYPE "DriveImportItemStatus" AS ENUM ('PENDING', 'COPYING', 'DONE', 'FAILED', 'SKIPPED', 'CANCELLED');

-- CreateTable
CREATE TABLE "DriveImport" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "target" "DriveImportTarget" NOT NULL,
    -- Set for ARTIFACTS, NULL for MEDIA: which category tab the files are filed
    -- under. The type folder inside it is derived per file at registration, as
    -- for any other artifact.
    "artifactCategory" "ArtifactCategory",
    -- Set for MEDIA, NULL for ARTIFACTS: the event-relative folder the Drive
    -- tree is grafted onto, already sanitised the way a key's segments are
    -- (lib/uploadKey.ts). '' means the event root.
    "mediaFolder" TEXT,
    "driveId" TEXT NOT NULL,
    -- The URL as pasted, kept so a failed import can be re-run without the
    -- employee going back to Drive for the link.
    "driveUrl" TEXT NOT NULL,
    "driveName" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "status" "DriveImportStatus" NOT NULL DEFAULT 'QUEUED',
    -- The WHOLE listing, skipped files included — see "DriveImportItemStatus".
    "fileCount" INTEGER NOT NULL,
    "totalBytes" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    -- Why the import as a whole stopped, when that is not a per-file thing: the
    -- folder stopped being shared, or the queue refused the batch.
    "error" TEXT,

    CONSTRAINT "DriveImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DriveImportItem" (
    "id" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "driveFileId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    -- The folder inside the pasted Drive folder, '' for a file at the top
    -- level. Becomes the MEDIA sub-folder and the ARTIFACTS sourcePath.
    "relPath" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    -- Google Docs / Sheets / Slides / Drawings have no bytes to download: they
    -- are EXPORTED, to docx / xlsx / pptx / png. NULL for an ordinary file.
    "exportMimeType" TEXT,
    -- Drive's reported size. NULL for an export, which Drive cannot size in
    -- advance — which is also why an export is never deduplicated by size.
    "size" BIGINT,
    "status" "DriveImportItemStatus" NOT NULL DEFAULT 'PENDING',
    -- The destination R2 key, minted by the ERP at claim and NEVER regenerated.
    -- The key carries a millisecond-and-nonce stamp, so minting a second one
    -- would send a resumed multipart upload's remaining parts to a different
    -- object and orphan every part already written.
    "key" TEXT,
    -- R2 multipart state, persisted by the Worker after every part so the next
    -- invocation resumes instead of restarting the file.
    "uploadId" TEXT,
    "partSize" BIGINT,
    -- [{ partNumber, etag }], in part order.
    "parts" JSONB,
    "bytesDone" BIGINT NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    -- "Upload"."id" or "EventArtifact"."id" once the copy is registered.
    "resultId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DriveImportItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
-- The only read on the hot path: one event's imports, newest first.
CREATE INDEX "DriveImport_eventId_createdAt_idx" ON "DriveImport"("eventId", "createdAt");

-- CreateIndex
-- The counters the progress panel groups by, and the enqueue list.
CREATE INDEX "DriveImportItem_importId_status_idx" ON "DriveImportItem"("importId", "status");

-- CreateIndex
-- The daily cron's question: items stuck in COPYING since before a cutoff,
-- across every import. Without this it is a sequential scan of every file of
-- every import ever run.
CREATE INDEX "DriveImportItem_status_updatedAt_idx" ON "DriveImportItem"("status", "updatedAt");

-- AddForeignKey
-- CASCADE on the event, as on "EventArtifact": an import of a deleted event
-- means nothing, and under RESTRICT one pasted link would permanently block
-- deleting the event.
ALTER TABLE "DriveImport" ADD CONSTRAINT "DriveImport_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
-- RESTRICT on the creator, matching "Upload"."uploadedBy": every file this
-- import copies is registered under this account's name, so it must not be
-- deletable out from under them.
ALTER TABLE "DriveImport" ADD CONSTRAINT "DriveImport_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriveImportItem" ADD CONSTRAINT "DriveImportItem_importId_fkey" FOREIGN KEY ("importId") REFERENCES "DriveImport"("id") ON DELETE CASCADE ON UPDATE CASCADE;
