-- The artifact auto-sorter, artifact client links, and the media-deletion audit.
--
-- Three things, one migration, because they ship as one feature:
--
--   1. "EventArtifact"."kind"       every artifact is sorted into a TYPE folder
--      "EventArtifact"."sourcePath" inside its category, derived from the file
--                                   itself, plus the folder it was dropped from.
--   2. "ArtifactShare"             a client link to one category, or to one type
--                                   folder inside it. Never Customer Data.
--   3. "MediaDeletion"             what was deleted from an event's media, kept
--                                   after the "Upload" row itself is gone.
--
-- Purely additive: one new enum, two new columns, two new tables, one new index.
-- Nothing is dropped or rewritten — the only data change is the one-time
-- backfill of "kind" for the rows that existed before the column did.
--
-- Hand-written, because this project's migration history has drifted from the
-- live database (sales_module.sql was applied directly) and `prisma migrate dev`
-- therefore wants a destructive reset. Apply with `npx prisma migrate deploy` —
-- never `migrate dev`.

-- ---------------------------------------------------------------------------
-- 1. Type folders on EventArtifact
-- ---------------------------------------------------------------------------

-- The order matters: the UI lists type folders in this order.
CREATE TYPE "ArtifactKind" AS ENUM ('PPT', 'AI', 'IMAGES', 'VIDEOS', 'EXCEL', 'PDF', 'DOCS', 'AUDIO', 'ARCHIVES', 'OTHER');

-- DEFAULT 'OTHER' is what makes NOT NULL possible on a table that already has
-- rows, and it is also the right value for a registration that somehow omits
-- the kind: "unsorted" rather than a wrong folder.
ALTER TABLE "EventArtifact" ADD COLUMN "kind" "ArtifactKind" NOT NULL DEFAULT 'OTHER';

-- The folder a file sat in inside a dropped folder ("Day 1/Stage"); NULL for a
-- file picked on its own. NOT part of the storage key — keys stay
-- artifacts/<eventId>/<CATEGORY>/<stamped name> — so this is the only place the
-- shape the employee dropped survives.
ALTER TABLE "EventArtifact" ADD COLUMN "sourcePath" TEXT;

-- Backfill the rows written before the column existed, from the file name's
-- extension.
--
-- This CASE is the SQL twin of KIND_EXTENSIONS in lib/artifact-kinds.ts and the
-- two must agree: if they disagree, one file registered last month and the same
-- file registered today end up in different type folders for no visible reason.
-- The extension rule is the same one too — everything after the LAST dot,
-- lower-cased — so ".png" reads as "png" and "deck." reads as "" (no match,
-- hence OTHER), exactly as extensionOf does.
--
-- '[.]' rather than '\.' so the pattern does not depend on
-- standard_conforming_strings. substring() returns NULL for a name with no dot,
-- and NULL IN (...) is NULL, so those rows fall through to OTHER.
--
-- The MIME-family fallback kindForFile applies after the extension lookup is
-- deliberately NOT reproduced here: it exists for files whose name says nothing,
-- and guessing from a stored "fileType" would at best move a handful of rows out
-- of Other, where they are perfectly usable.
UPDATE "EventArtifact" AS a
SET "kind" = (
  CASE
    WHEN x.ext IN ('ppt', 'pptx', 'pptm', 'pps', 'ppsx', 'pot', 'potx', 'key', 'odp') THEN 'PPT'
    WHEN x.ext IN ('ai', 'eps', 'psd', 'psb', 'cdr', 'indd', 'idml', 'sketch', 'fig', 'xd', 'afdesign', 'afphoto') THEN 'AI'
    WHEN x.ext IN ('jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'tif', 'tiff', 'bmp', 'svg', 'avif', 'raw', 'cr2', 'cr3', 'nef', 'arw', 'dng') THEN 'IMAGES'
    WHEN x.ext IN ('mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', 'wmv', 'mts', 'm2ts', '3gp') THEN 'VIDEOS'
    WHEN x.ext IN ('xls', 'xlsx', 'xlsm', 'xlsb', 'csv', 'tsv', 'numbers', 'ods') THEN 'EXCEL'
    WHEN x.ext IN ('pdf') THEN 'PDF'
    WHEN x.ext IN ('doc', 'docx', 'rtf', 'txt', 'pages', 'odt', 'md') THEN 'DOCS'
    WHEN x.ext IN ('mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg') THEN 'AUDIO'
    WHEN x.ext IN ('zip', 'rar', '7z', 'tar', 'gz') THEN 'ARCHIVES'
    ELSE 'OTHER'
  END
)::"ArtifactKind"
FROM (
  SELECT "id", lower(substring("fileName" from '[.]([^.]*)$')) AS ext FROM "EventArtifact"
) AS x
WHERE x."id" = a."id";

-- What a client link reads: one event's live files in one category and one type
-- folder. The existing (eventId, category, deletedAt) index is left in place —
-- it still serves the whole-category reads with deletedAt one column earlier.
CREATE INDEX "EventArtifact_eventId_category_kind_deletedAt_idx"
  ON "EventArtifact"("eventId", "category", "kind", "deletedAt");

-- ---------------------------------------------------------------------------
-- 2. ArtifactShare — client links to artifacts
-- ---------------------------------------------------------------------------

-- A link covers one category, or one type folder inside one category
-- ("kind" NULL = the whole category). Its own table rather than a flag on
-- "MediaShare": that token is served by /api/share out of the "Upload" table,
-- and an artifact token must not be able to be mistaken for a media one by any
-- reader of either.
CREATE TABLE "ArtifactShare" (
    "id"           TEXT NOT NULL,
    "eventId"      TEXT NOT NULL,
    "category"     "ArtifactCategory" NOT NULL,
    -- NULL means the whole category.
    "kind"         "ArtifactKind",
    -- Stored, not merely verified: staff must be able to copy a link they
    -- already handed out instead of minting a second one for the same files.
    "token"        TEXT NOT NULL,
    "createdById"  TEXT NOT NULL,
    "expiresAt"    TIMESTAMP(3) NOT NULL,
    -- Soft revoke, so a withdrawn link can tell the client it was withdrawn
    -- rather than answering 404 and reading as a broken link.
    "revokedAt"    TIMESTAMP(3),
    "revokedById"  TEXT,
    "viewCount"    INTEGER NOT NULL DEFAULT 0,
    "lastViewedAt" TIMESTAMP(3),
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArtifactShare_pkey" PRIMARY KEY ("id")
);

-- Customer Data is the guest list, and handing it to a client is the one mistake
-- in this feature that cannot be taken back. The API refuses it; this refuses it
-- again, so no future endpoint, script or console session can write such a row.
ALTER TABLE "ArtifactShare"
  ADD CONSTRAINT "ArtifactShare_category_not_customer_data"
  CHECK ("category" <> 'CUSTOMER_DATA');

-- The token IS the credential, so it has to be unique, and the lookup on the
-- public page is a point read on it.
CREATE UNIQUE INDEX "ArtifactShare_token_key" ON "ArtifactShare"("token");

CREATE INDEX "ArtifactShare_eventId_idx" ON "ArtifactShare"("eventId");

-- The tracker's "open links" read, and anything that ever sweeps expired ones.
CREATE INDEX "ArtifactShare_expiresAt_idx" ON "ArtifactShare"("expiresAt");

-- CASCADE on the event, for the reason "MediaShare" taught us: under RESTRICT a
-- single share row permanently blocks deleting the event.
ALTER TABLE "ArtifactShare"
  ADD CONSTRAINT "ArtifactShare_eventId_fkey"
  FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RESTRICT on the creator, as on "MediaShare"."createdBy": a live link must
-- always be able to say who handed it out.
ALTER TABLE "ArtifactShare"
  ADD CONSTRAINT "ArtifactShare_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- SET NULL on the revoker: the fact that a link was withdrawn outlives the
-- account that withdrew it.
ALTER TABLE "ArtifactShare"
  ADD CONSTRAINT "ArtifactShare_revokedById_fkey"
  FOREIGN KEY ("revokedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 3. MediaDeletion — the audit for deleted photos and videos
-- ---------------------------------------------------------------------------

-- Deleting an event's media is new, destructive and irreversible: the "Upload"
-- row goes and the object leaves storage in the same request. Only the Managing
-- Director may do it, and this table is the only record that it happened.
--
-- It therefore holds COPIES of the "Upload" columns instead of referencing the
-- row — a foreign key to "Upload" would delete the audit along with the thing it
-- audits — and "eventId" is a plain column with NO foreign key for the same
-- reason: a CASCADE from "Event" would erase the trail at exactly the moment it
-- matters, and a RESTRICT would let one deleted photo block deleting the event.
CREATE TABLE "MediaDeletion" (
    "id"            TEXT NOT NULL,
    "eventId"       TEXT NOT NULL,
    "uploadId"      TEXT NOT NULL,
    "fileUrl"       TEXT NOT NULL,
    "fileName"      TEXT NOT NULL,
    "fileType"      TEXT NOT NULL,
    "sizeBytes"     BIGINT,
    -- Nullable because these are copies of whatever the "Upload" row said, and
    -- a link upload records the firm's account plus a contributor.
    "uploadedById"  TEXT,
    "contributorId" TEXT,
    "deletedById"   TEXT,
    "deletedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaDeletion_pkey" PRIMARY KEY ("id")
);

-- One event's deletions, newest first — the only way this is ever read.
CREATE INDEX "MediaDeletion_eventId_deletedAt_idx" ON "MediaDeletion"("eventId", "deletedAt");

-- SET NULL, matching every other audit column here: the record outlives the
-- account that made it.
ALTER TABLE "MediaDeletion"
  ADD CONSTRAINT "MediaDeletion_deletedById_fkey"
  FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
