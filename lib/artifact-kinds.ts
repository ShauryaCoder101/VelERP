/* The type folders inside an artifact category.
 *
 * A category (lib/event-artifacts.ts) says what a file is FOR — a deck, a
 * creative, a layout. A kind says what it IS. The two are orthogonal on purpose:
 * "Creatives / AI" and "PPT / PDF" are both ordinary things to want, so the kind
 * is a second axis inside each category rather than more categories.
 *
 * The classification is DERIVED, never asked for: an employee drops a whole
 * folder and every file lands in a type folder without anyone choosing one.
 * That is the only requirement that shapes this module — kindForFile must answer
 * for every file it is ever handed, which is what OTHER is for, and it must
 * never throw, because one odd file in a 300-file drop must not stop the drop.
 *
 * Its own module, and client-safe (no prisma, no storage, no node builtins),
 * because three very different things read it: the server, which decides the
 * stored kind; the staff UI; and the PUBLIC client page (app/files/[token]),
 * which must be able to render these labels without importing anything that
 * reaches the database.
 */

/** Fixed set, fixed display order: the UI lists type folders in this order. */
export const ARTIFACT_KINDS = [
  "PPT",
  "AI",
  "IMAGES",
  "VIDEOS",
  "EXCEL",
  "PDF",
  "DOCS",
  "AUDIO",
  "ARCHIVES",
  "OTHER"
] as const;

export type ArtifactKindKey = (typeof ARTIFACT_KINDS)[number];

export const ARTIFACT_KIND_LABELS: Record<ArtifactKindKey, string> = {
  PPT: "PPT / Keynote",
  AI: "AI (Illustrator & design)",
  IMAGES: "Images",
  VIDEOS: "Videos",
  EXCEL: "Excel / CSV",
  PDF: "PDF",
  DOCS: "Documents",
  AUDIO: "Audio",
  ARCHIVES: "ZIP / Archives",
  OTHER: "Other"
};

/** The list the API hands the UI, so the labels live in exactly one place. */
export const ARTIFACT_KIND_LIST: { key: ArtifactKindKey; label: string }[] =
  ARTIFACT_KINDS.map((key) => ({ key, label: ARTIFACT_KIND_LABELS[key] }));

/* The extension table.
 *
 * Lower-case, no leading dot, and every entry appears under exactly one kind —
 * the lookup below is built from this and a duplicate would silently resolve to
 * whichever kind was declared last.
 *
 * Kept in step BY HAND with the CASE in
 * prisma/migrations/20261124000000_artifact_sorter_links/migration.sql, which
 * backfills the rows that existed before the column did. If you add an
 * extension here, the backfill is already applied and does not need it — but the
 * two must still agree about the extensions it does cover, or an old row and a
 * new one with the same name end up in different type folders.
 *
 * OTHER has no extensions on purpose: it is what the lookup failing means.
 */
const KIND_EXTENSIONS: Record<ArtifactKindKey, readonly string[]> = {
  PPT: ["ppt", "pptx", "pptm", "pps", "ppsx", "pot", "potx", "key", "odp"],
  AI: ["ai", "eps", "psd", "psb", "cdr", "indd", "idml", "sketch", "fig", "xd", "afdesign", "afphoto"],
  IMAGES: [
    "jpg",
    "jpeg",
    "png",
    "gif",
    "webp",
    "heic",
    "heif",
    "tif",
    "tiff",
    "bmp",
    "svg",
    "avif",
    "raw",
    "cr2",
    "cr3",
    "nef",
    "arw",
    "dng"
  ],
  VIDEOS: ["mp4", "mov", "m4v", "avi", "mkv", "webm", "wmv", "mts", "m2ts", "3gp"],
  EXCEL: ["xls", "xlsx", "xlsm", "xlsb", "csv", "tsv", "numbers", "ods"],
  PDF: ["pdf"],
  DOCS: ["doc", "docx", "rtf", "txt", "pages", "odt", "md"],
  AUDIO: ["mp3", "wav", "m4a", "aac", "flac", "ogg"],
  ARCHIVES: ["zip", "rar", "7z", "tar", "gz"],
  OTHER: []
};

const EXTENSION_KIND: ReadonlyMap<string, ArtifactKindKey> = new Map(
  ARTIFACT_KINDS.flatMap((kind) =>
    KIND_EXTENSIONS[kind].map((extension) => [extension, kind] as [string, ArtifactKindKey])
  )
);

/**
 * Everything after the LAST dot, lower-cased. "" when there is no dot.
 *
 * Deliberately the exact rule the migration's `substring(... from '[.]([^.]*)$')`
 * applies, down to the edge cases: ".png" yields "png" and "deck." yields "",
 * so a row classified by the backfill and the same file registered today land in
 * the same type folder. No trimming, for the same reason — and nothing is lost
 * by that, since the register route trims the name before it is stored.
 */
const extensionOf = (fileName: string) => {
  const at = fileName.lastIndexOf(".");
  return at === -1 ? "" : fileName.slice(at + 1).toLowerCase();
};

/* The MIME families worth a second guess.
 *
 * A fallback, not the primary signal, because fileType is whatever the uploading
 * browser claimed and Windows in particular reports nothing at all for plenty of
 * real files. It earns its place on the other side: a phone photo or a camera
 * clip arriving with a name carrying an extension nobody listed above is still
 * obviously an image or a video, and the family says so. Only these three, since
 * a family is only this informative when the whole family is one kind —
 * application/* is everything from a deck to a ZIP and would classify neither.
 */
const MIME_FAMILY_KIND: Record<string, ArtifactKindKey> = {
  image: "IMAGES",
  video: "VIDEOS",
  audio: "AUDIO"
};

/**
 * Which type folder does this file belong in?
 *
 * Extension first, MIME family second, OTHER last. Total — every file gets an
 * answer, so the sorter never has to ask the employee about one.
 *
 * Called on the SERVER with the registered name and type (never with a
 * client-sent kind, which would make the type folder a request rather than a
 * fact) and on the client only to preview where a file is about to go.
 */
export const kindForFile = (fileName: string, fileType?: string | null): ArtifactKindKey => {
  const byExtension = EXTENSION_KIND.get(extensionOf(String(fileName ?? "")));
  if (byExtension) return byExtension;

  /* Parameters dropped and lower-cased the way lib/event-artifacts.ts
     normalizeFileType does — "IMAGE/JPEG;charset=binary" is a real File.type. */
  const family = String(fileType ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase()
    .split("/")[0];
  return MIME_FAMILY_KIND[family] ?? "OTHER";
};

/** A kind from a request or a query string, or null. Never a cast: the value
 *  reaches a Prisma enum column, where an unknown string is a 500 at the write. */
export const parseArtifactKind = (value: unknown): ArtifactKindKey | null =>
  typeof value === "string" && (ARTIFACT_KINDS as readonly string[]).includes(value)
    ? (value as ArtifactKindKey)
    : null;
