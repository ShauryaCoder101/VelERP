import {
  DriveError,
  isDriveConfigured,
  listTree,
  parseDriveUrl,
  type DriveTreeFile
} from "../../../../lib/google-drive";
import { buildDedupeIndex, WORKER_OFF_MESSAGE, workerBaseUrl } from "../../../../lib/drive-imports";
import { isImportSigningConfigured } from "../../../../lib/import-signing";
import { normalizeFolderPath } from "../../../../lib/upload-links";
import { parseImportRequest, requireEmployee } from "../_shared";

/* "Check" in the dialog: what is in this Drive folder, and how much of it do we
 * already have?
 *
 * Read-only on both sides — nothing is written here and nothing is enqueued.
 * That is the point: a 50 GB folder is listed, counted and compared against the
 * event before anybody commits to copying it, so the employee sees "120 files,
 * 108 already imported, 12 to copy (4.2 GB)" rather than starting an import and
 * watching it skip most of its own work.
 *
 * The listing is the expensive part (one Drive call per sub-folder, plus one per
 * 1000 files) which is why the budget is the full minute. */

export const maxDuration = 60;

/** Enough to recognise the folder, small enough to render in a dialog. */
const SAMPLE = 20;

export async function POST(request: Request) {
  const employee = await requireEmployee(request);
  if (employee instanceof Response) return employee;

  const parsed = await parseImportRequest(request);
  if (parsed instanceof Response) return parsed;

  /* Answered before Drive is touched: if the Worker is not deployed there is
     nothing that could copy the files, and letting the employee check a folder
     they cannot then import is a worse answer than saying so. Same message the
     create route gives, so the dialog has one string to recognise.
   *
   * All THREE conditions the create route checks, deliberately — an environment
   * with the Drive key and the Worker URL set but IMPORT_SHARED_SECRET forgotten
   * would otherwise list a 50 GB folder, show "120 files, 12 to copy", and only
   * answer 503 on "Start import", with the dialog's buttons still live because
   * its switched-off flag is set from the PREVIEW's 503. */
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

  /* The folder the files would land in. Stated by the caller once the dialog has
     a value, and otherwise defaulted to the Drive folder's own name — which is
     what the dialog pre-fills, so the figures below match what the employee is
     about to click "Start import" on. A single file defaults to the event root:
     it has no folder of its own to graft. */
  const mediaFolder =
    parsed.target === "MEDIA"
      ? parsed.mediaFolder ?? (tree.kind === "folder" ? normalizeFolderPath(tree.name) : "")
      : null;

  const index = await buildDedupeIndex({ ...parsed, mediaFolder });

  let alreadyImported = 0;
  let toImport = 0;
  let totalBytes = 0;
  let bytesToImport = 0;

  const sample: {
    name: string;
    relPath: string;
    size: number | null;
    alreadyImported: boolean;
  }[] = [];

  for (const file of tree.files) {
    const skip = index.has(file);
    totalBytes += file.size ?? 0;
    if (skip) {
      alreadyImported += 1;
    } else {
      toImport += 1;
      bytesToImport += file.size ?? 0;
    }
    if (sample.length < SAMPLE) {
      sample.push({
        name: file.name,
        relPath: file.relPath,
        size: file.size,
        alreadyImported: skip
      });
    }
  }

  return Response.json({
    driveName: tree.name,
    driveKind: tree.kind,
    /* The folder the dialog should show in its field, already sanitised the way
       the key will be — so what is displayed is what is used. */
    mediaFolder,
    fileCount: tree.files.length,
    totalBytes,
    alreadyImported,
    toImport,
    bytesToImport,
    sample
  });
}
