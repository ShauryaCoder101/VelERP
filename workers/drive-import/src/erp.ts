import { CopyError, permanent, retryable, type Env } from "./env";
import { signHeaders } from "./signing";

/* The four callbacks under app/api/drive-imports/worker/ on the ERP.
 *
 * The ERP owns every decision; this Worker only moves bytes. In particular the
 * destination R2 key is MINTED BY THE ERP at claim and handed over, and the
 * Worker writes nothing else — so a compromised or buggy Worker can overwrite
 * no existing object, because the key it is given is stamped with a millisecond
 * and a nonce and names an object that does not yet exist.
 */

const TIMEOUT_MS = 30_000;

/* A whole 64 MiB part's worth of multipart state travels on every progress
   call, and the ERP's own parser caps the list at 10 000 parts. */
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export type ClaimCopy = {
  action: "copy";
  driveFileId: string;
  /** The id the resource key belongs to: the pasted folder, or the pasted file. */
  driveId: string | null;
  resourceKey: string | null;
  exportMimeType: string | null;
  /** null for a Google-native export, which Drive cannot size in advance. */
  size: number | null;
  /** The ONLY key this Worker may write. */
  key: string;
  contentType: string;
  /** Multipart resume state: present when a previous leg ran out of wall time. */
  uploadId: string | null;
  partSize: number | null;
  parts: unknown;
};

export type Claim = { action: "skip" } | ClaimCopy;

const endpoint = (env: Env, path: string) => {
  const base = env.ERP_BASE_URL.trim().replace(/\/+$/, "");
  if (!/^https:\/\/[^\s]+$/.test(base)) {
    throw permanent("ERP_BASE_URL isn't configured on the importer");
  }
  return `${base}/api/drive-imports/worker/${path}`;
};

/**
 * One signed POST, and its JSON answer.
 *
 * The status mapping is the interesting part, because it decides whether a file
 * is retried or reported failed:
 *
 *   5xx          the ERP, Vercel or Postgres had a bad moment  -> retryable
 *   403          our signature was rejected: a secret mismatch between the two
 *                sides. Retryable only in the sense that nothing here can fix
 *                it — it must be loud in the logs, and the queue's ceiling
 *                turns it into a final failure after six attempts.
 *   other 4xx    the ERP rejected the request itself (e.g. `done` with 409
 *                "nothing was claimed"): retrying sends the same bytes again
 *                for the same answer -> permanent.
 */
const post = async <T>(env: Env, path: string, payload: unknown): Promise<T> => {
  const raw = JSON.stringify(payload);
  const headers = await signHeaders(env.IMPORT_SHARED_SECRET, raw);

  let response: Response;
  try {
    response = await fetch(endpoint(env, path), {
      method: "POST",
      headers,
      body: raw,
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (error) {
    if (error instanceof CopyError) throw error;
    const name = error instanceof Error ? error.name : "Error";
    throw retryable(`Couldn't reach the ERP (${path}): ${name}`);
  }

  if (!response.ok) {
    /* The body is read for the log only. The ERP's messages are already written
       for an employee to read, so the useful ones (409, 400) are passed on. */
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    console.error(`[drive-import] ERP ${path} answered ${response.status}: ${detail}`);
    if (response.status === 403) {
      throw retryable("The ERP rejected the importer's signature — check IMPORT_SHARED_SECRET");
    }
    if (response.status >= 500) throw retryable(`The ERP couldn't answer ${path} right now`);
    throw permanent(messageFrom(detail) ?? `The ERP refused ${path} (${response.status})`);
  }

  const text = await response.text();
  if (text.length > MAX_RESPONSE_BYTES) throw retryable(`The ERP's ${path} answer was too large`);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw retryable(`The ERP's ${path} answer wasn't JSON`);
  }
};

/** The ERP's own `{ error }` string, when the body carries one. */
const messageFrom = (detail: string): string | null => {
  try {
    const body = JSON.parse(detail) as { error?: unknown };
    return typeof body.error === "string" && body.error ? body.error : null;
  } catch {
    return null;
  }
};

/**
 * "What should I do with this item?"
 *
 * `skip` covers a cancelled import, an already-finished item (a lost response
 * means the queue delivers the same message again) and an item whose event has
 * been deleted. All three mean: drop the message, do not retry.
 */
export const claimItem = async (env: Env, itemId: string): Promise<Claim> => {
  /* `action` is widened to unknown deliberately: the answer is JSON off the
     wire, and both branches have to be testable without TypeScript assuming
     the union it declared. */
  const answer = await post<Omit<Partial<ClaimCopy>, "action"> & { action?: unknown }>(
    env,
    "claim",
    { itemId }
  );
  if (answer.action === "skip") return { action: "skip" };

  if (
    answer.action !== "copy" ||
    typeof answer.driveFileId !== "string" ||
    !answer.driveFileId ||
    typeof answer.key !== "string" ||
    !answer.key
  ) {
    /* The ERP decides the key and the file; without both there is nothing this
       Worker is allowed to do, and a retry would get the same answer. */
    throw permanent("The ERP's claim answer was incomplete");
  }

  return {
    action: "copy",
    driveFileId: answer.driveFileId,
    driveId: typeof answer.driveId === "string" && answer.driveId ? answer.driveId : null,
    resourceKey: typeof answer.resourceKey === "string" ? answer.resourceKey : null,
    exportMimeType: typeof answer.exportMimeType === "string" ? answer.exportMimeType : null,
    size: byteCount(answer.size),
    key: answer.key,
    contentType:
      typeof answer.contentType === "string" && answer.contentType
        ? answer.contentType
        : "application/octet-stream",
    uploadId: typeof answer.uploadId === "string" && answer.uploadId ? answer.uploadId : null,
    partSize: byteCount(answer.partSize),
    parts: answer.parts ?? null
  };
};

const byteCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

/**
 * Persist the multipart state and learn whether the import was cancelled.
 *
 * Called after every part, and once immediately after createMultipartUpload —
 * the upload id has to be on the row BEFORE the first part, or an isolate that
 * dies mid-part leaves an orphaned multipart upload nothing can resume or
 * abort.
 *
 * There is no way to interrupt a running queue consumer, so `cancelled` coming
 * back here is the only channel a cancel has: the Worker aborts the multipart
 * upload it is holding and drops the message.
 */
export const reportProgress = async (
  env: Env,
  args: {
    itemId: string;
    uploadId: string;
    partSize: number;
    parts: R2UploadedPart[];
    bytesDone: number;
    /** The file's MEASURED length, which supersedes Drive's listed figure. */
    size: number;
  }
): Promise<{ cancelled: boolean }> => {
  const answer = await post<{ ok?: boolean; cancelled?: boolean }>(env, "progress", {
    itemId: args.itemId,
    uploadId: args.uploadId,
    partSize: args.partSize,
    size: args.size,
    /* Only the two fields the ERP validates and hands back at the next claim.
       R2's own part objects carry nothing else today, but spreading them would
       make the stored JSON whatever the runtime happens to return. */
    parts: args.parts.map((part) => ({ partNumber: part.partNumber, etag: part.etag })),
    bytesDone: args.bytesDone
  });
  return { cancelled: answer.cancelled === true };
};

/** The copy landed: turn the object into an Upload or EventArtifact row. */
export const reportDone = async (env: Env, itemId: string, size: number): Promise<void> => {
  await post<{ ok?: boolean }>(env, "done", { itemId, size });
};

/**
 * The copy did not land.
 *
 * `final` is the difference the employee sees: not-final goes back to PENDING
 * and the import keeps running, final is FAILED with the reason listed under
 * "Retry failed". Either way the multipart state stays on the row, so a retry
 * resumes a 40 GB video from the parts already in R2.
 */
export const reportFailure = async (
  env: Env,
  itemId: string,
  error: string,
  final: boolean
): Promise<void> => {
  await post<{ ok?: boolean }>(env, "fail", { itemId, error: error.slice(0, 500), final });
};
