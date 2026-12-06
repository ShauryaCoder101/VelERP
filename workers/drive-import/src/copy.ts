import { permanent, retryable, type Env } from "./env";
import { readExport, readMedia, type DriveTarget } from "./google";
import { reportDone, reportProgress, type ClaimCopy } from "./erp";

/* Moving one file's bytes from Google Drive into R2.
 *
 * Three shapes, because the constraints are different:
 *
 *   export        a Google Doc/Sheet/Slides/Drawing. Drive renders it on
 *                 request and reports no length, so it is buffered — safe only
 *                 because Drive caps files.export at 10 MB.
 *   whole file    size known and small enough to stream in one PUT.
 *   multipart     everything bigger. Uniform 64 MiB parts fetched with Range,
 *                 each one uploaded and then RECORDED ON THE ERP, so a leg that
 *                 runs out of wall time resumes instead of starting again.
 *
 * The destination key is never computed here. It arrives on the claim, already
 * minted by the ERP, and nothing else is ever written — that is the whole
 * authorisation boundary of the feature.
 */

/** R2's uniform-part requirement means this cannot change for a file mid-flight,
 *  which is why a resumed copy uses the partSize the ERP recorded, not this. */
const PART_SIZE = 64 * 1024 * 1024;

/* Below this a file is one PUT. Above it, multipart — which costs a progress
   round trip per part but is the only way a copy survives an invocation
   boundary. 100 MB of streaming comfortably fits one leg. */
const WHOLE_FILE_MAX = 100 * 1024 * 1024;

/* R2's own ceiling. 10 000 x 64 MiB = 640 GiB, far past anything a camera
   produces, but a file past it has to fail with a reason rather than at the
   10 001st part. */
const MAX_PARTS = 10_000;

/* Buffered bodies — exports, and the rare ordinary file Drive reports no size
   for. The isolate has 128 MB of memory and a decoded body is held whole, so
   this is a memory limit, not a policy. Drive's own export cap is 10 MB. */
const BUFFER_MAX = 16 * 1024 * 1024;

/* New parts stop being STARTED at this point in the invocation, and the leg
 * re-enqueues itself. A queue consumer gets 15 minutes of wall time; a part
 * started at 10.5 minutes cannot run past 13.5 (src/google.ts caps a media read
 * at 180 s), which leaves room for the uploadPart and the final progress call.
 * Overshooting means the isolate is killed mid-part — survivable, since the
 * parts already recorded stand, but it costs a retry and 64 MiB of re-read. */
const PAUSE_AFTER_MS = 10.5 * 60_000;

export type CopyContext = {
  env: Env;
  itemId: string;
  claim: ClaimCopy;
  /** Date.now() past which no new part is started. */
  deadline: number;
  /** This is the queue's last delivery of the message: the only point at which a
      failing resumed upload is presumed dead (see DeadResume). */
  lastDelivery: boolean;
};

export type CopyOutcome = "done" | "paused" | "cancelled";

const target = (claim: ClaimCopy): DriveTarget => ({
  driveFileId: claim.driveFileId,
  driveId: claim.driveId,
  resourceKey: claim.resourceKey
});

export const pauseDeadline = (startedAt: number) => startedAt + PAUSE_AFTER_MS;

// ---------------------------------------------------------------------------
// Known-length plumbing
// ---------------------------------------------------------------------------

/* R2's put() and uploadPart() will not take a stream whose length they cannot
 * know — they have to declare it to the storage layer before the first byte.
 * A fetch body usually carries its own Content-Length, but not always (a proxy
 * that re-chunks, a Content-Encoding that fetch transparently decodes), and
 * "usually" is not good enough for the final part of a 40 GB video.
 *
 * FixedLengthStream declares the length up front and errors if the source
 * delivers a different number of bytes — so a truncated Drive read becomes a
 * failed part that is retried, rather than a short part that only shows up as a
 * rejected completeMultipartUpload at the very end of the copy.
 */
const knownLength = (body: ReadableStream<Uint8Array>, length: number) => {
  const fixed = new FixedLengthStream(length);
  const abort = new AbortController();
  let pumpError: unknown = null;
  const pumped = body.pipeTo(fixed.writable, { signal: abort.signal }).catch((error: unknown) => {
    pumpError = error;
  });

  return {
    readable: fixed.readable as ReadableStream<Uint8Array>,
    /**
     * Wait for the pump. `settle(false)` tears it down after a failed write —
     * without the abort, pipeTo would sit for ever waiting for a reader that
     * has already gone away, and the invocation would hang to its wall clock.
     */
    settle: async (ok: boolean) => {
      if (!ok) abort.abort();
      await pumped;
      if (ok && pumpError) {
        throw retryable("Google Drive's download ended early. Retrying.");
      }
    }
  };
};

const contentLength = (response: Response): number | null => {
  const raw = response.headers.get("content-length");
  if (!raw || !/^\d{1,19}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

/** The whole file's length, as a ranged response's Content-Range reports it. */
const rangeTotal = (response: Response): number | null => {
  const match = response.headers.get("content-range")?.match(/\/(\d{1,19})\s*$/);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

const errorName = (error: unknown) => (error instanceof Error ? error.name : "Error");

/** Read a whole body into memory, refusing to grow past `cap`. */
const buffered = async (response: Response, cap: number, what: string): Promise<Uint8Array> => {
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel().catch(() => {});
        throw permanent(what);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
};

const put = async (ctx: CopyContext, body: ReadableStream<Uint8Array> | Uint8Array) => {
  try {
    await ctx.env.MEDIA.put(ctx.claim.key, body, {
      httpMetadata: { contentType: ctx.claim.contentType }
    });
  } catch (error) {
    throw retryable(
      `Couldn't write the file to storage (${error instanceof Error ? error.name : "Error"})`
    );
  }
};

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export const runCopy = async (ctx: CopyContext): Promise<CopyOutcome> => {
  const { claim } = ctx;

  if (claim.exportMimeType) return copyExport(ctx, claim.exportMimeType);

  /* Drive omits the size for anything it renders (handled above) and, rarely,
     for an ordinary file. A ranged probe is one request and answers it exactly;
     without a size there is no part arithmetic and no multipart at all. */
  const size = claim.size ?? (await probeSize(ctx));
  if (size === null) return copyUnsized(ctx);
  return copySized(ctx, size);
};

/* No request to Drive at all — there is nothing to ask for, and an empty object
   is what the gallery should show for an empty file. */
const copyEmpty = async (ctx: CopyContext): Promise<CopyOutcome> => {
  await put(ctx, new Uint8Array(0));
  await reportDone(ctx.env, ctx.itemId, 0);
  return "done";
};

const copySized = async (ctx: CopyContext, size: number): Promise<CopyOutcome> => {
  const { claim } = ctx;

  if (size === 0) return copyEmpty(ctx);

  /* claim.uploadId means a previous leg already started a multipart upload for
     this key. Its parts are in R2 against that id and nothing else can finish
     them, so the size threshold does not get a vote. */
  if (size <= WHOLE_FILE_MAX && !claim.uploadId) return copyWhole(ctx, size);
  return copyMultipart(ctx, size);
};

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

const copyExport = async (ctx: CopyContext, exportMimeType: string): Promise<CopyOutcome> => {
  const response = await readExport(ctx.env, target(ctx.claim), exportMimeType);
  const bytes = await buffered(
    response,
    BUFFER_MAX,
    "This Google file is too large for the importer to export"
  );
  await put(ctx, bytes);
  /* The size the ERP records is what LANDED. Drive could not say in advance,
     and the dedupe on a later run compares sizes. */
  await reportDone(ctx.env, ctx.itemId, bytes.byteLength);
  return "done";
};

// ---------------------------------------------------------------------------
// Unknown size
// ---------------------------------------------------------------------------

/**
 * The file's real length, from a one-byte ranged read's Content-Range.
 *
 * Cheaper and more reliable than trusting Drive's listed size: it is the
 * length the download itself will produce. Returns null when Drive will not
 * say, which is the caller's cue to buffer.
 */
const probeSize = async (ctx: CopyContext): Promise<number | null> => {
  let response: Response;
  try {
    response = await readMedia(ctx.env, target(ctx.claim), { offset: 0, length: 1 });
  } catch {
    /* Swallowed on purpose. A probe is an optimisation, and one of its failures
       is a false alarm: Drive answers 416 for `bytes=0-0` on an empty file.
       Everything else fails again on the full read below, with the right
       retryable/permanent verdict and one wasted request. */
    return null;
  }

  const total = rangeTotal(response);
  /* One byte of body, which still has to be dropped or the connection is held
     open for the rest of the invocation. */
  await response.body!.cancel().catch(() => {});
  return total;
};

/**
 * Drive would not say how big this file is. Ask for it and find out.
 *
 * The length the response declares is a real answer and is routed back through
 * the normal dispatch — including into multipart, because "no reported size"
 * says nothing about the file being small and streaming 5 GB through one PUT
 * would run the invocation out of wall time with nothing resumable written.
 */
const copyUnsized = async (ctx: CopyContext): Promise<CopyOutcome> => {
  const response = await readMedia(ctx.env, target(ctx.claim));
  const length = contentLength(response);

  if (length === null) {
    const bytes = await buffered(
      response,
      BUFFER_MAX,
      "Google Drive wouldn't say how big this file is, and it's too large to copy in one piece"
    );
    await put(ctx, bytes);
    await reportDone(ctx.env, ctx.itemId, bytes.byteLength);
    return "done";
  }

  if (length > WHOLE_FILE_MAX || ctx.claim.uploadId) {
    /* This body is no use to the multipart path, which re-reads with Range. */
    await response.body!.cancel().catch(() => {});
    return copyMultipart(ctx, length);
  }

  return streamWhole(ctx, response, length);
};

// ---------------------------------------------------------------------------
// One PUT
// ---------------------------------------------------------------------------

const copyWhole = async (ctx: CopyContext, size: number): Promise<CopyOutcome> => {
  const response = await readMedia(ctx.env, target(ctx.claim));
  /* The response's own length wins over Drive's listed one: the listing is a
     claim made minutes ago, the header describes the bytes arriving now. */
  const length = contentLength(response) ?? size;

  /* The file grew since it was listed — enough that it no longer belongs in one
     PUT. Re-read it in parts rather than hold a multi-gigabyte stream open for
     an invocation that cannot finish it. */
  if (length > WHOLE_FILE_MAX) {
    await response.body!.cancel().catch(() => {});
    return copyMultipart(ctx, length);
  }

  return streamWhole(ctx, response, length);
};

/** The one PUT. Shared by the sized and the unsized paths. */
const streamWhole = async (
  ctx: CopyContext,
  response: Response,
  length: number
): Promise<CopyOutcome> => {
  const stream = knownLength(response.body!, length);
  try {
    await put(ctx, stream.readable);
  } catch (error) {
    await stream.settle(false);
    throw error;
  }
  await stream.settle(true);

  await reportDone(ctx.env, ctx.itemId, length);
  return "done";
};

// ---------------------------------------------------------------------------
// Multipart
// ---------------------------------------------------------------------------

/**
 * The resume record the ERP handed back, or null if it is not one.
 *
 * Validated rather than trusted, because these etags go straight into
 * completeMultipartUpload at the end of a 40 GB copy: a part number past the
 * end of the file, or a duplicate, is a rejection after an hour of work. The
 * ERP validates on the way in too; this is the half that can actually do
 * something about it (see the caller — it starts the upload again).
 */
const parseParts = (value: unknown, totalParts: number): R2UploadedPart[] | null => {
  if (!Array.isArray(value)) return null;
  if (value.length > totalParts) return null;

  const parts: R2UploadedPart[] = [];
  const seen = new Set<number>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return null;
    const partNumber = (entry as { partNumber?: unknown }).partNumber;
    const etag = (entry as { etag?: unknown }).etag;
    if (typeof partNumber !== "number" || !Number.isSafeInteger(partNumber)) return null;
    if (partNumber < 1 || partNumber > totalParts || seen.has(partNumber)) return null;
    if (typeof etag !== "string" || !etag || etag.length > 200) return null;
    seen.add(partNumber);
    parts.push({ partNumber, etag });
  }

  parts.sort((a, b) => a.partNumber - b.partNumber);
  return parts;
};

const lengthOfPart = (partNumber: number, partSize: number, size: number, totalParts: number) =>
  partNumber < totalParts ? partSize : size - (totalParts - 1) * partSize;

/**
 * "The multipart upload the ERP remembered is no longer usable."
 *
 * R2 never says so in as many words: an upload id that has been consumed or
 * swept, or a recorded etag that no longer describes the part in the bucket,
 * arrives as a rejected uploadPart or a rejected complete() — indistinguishable
 * from a transient storage fault and, until this existed, retried as one. Six
 * attempts later the item went FAILED, and "Retry failed" handed the same dead
 * state straight back (the retry route keeps the upload id on purpose, so a
 * 40 GB video resumes from the parts already in R2). Nothing in that loop ever
 * discarded the state, so the file was stuck for ever.
 *
 * Raised ONLY while resuming, and only on the queue's LAST delivery: an ordinary
 * storage blip on leg 3 of a 40 GB video must spend the normal retries resuming
 * from the parts already in R2, not throw them away. Only once those retries are
 * used up is the record presumed dead and the file started again.
 */
class DeadResume extends Error {
  readonly why: string;

  constructor(why: string) {
    super(why);
    this.name = "DeadResume";
    this.why = why;
  }
}

type Resume = { uploadId: string; parts: R2UploadedPart[] };

const abortQuietly = async (ctx: CopyContext, uploadId: string) => {
  await ctx.env.MEDIA.resumeMultipartUpload(ctx.claim.key, uploadId)
    .abort()
    .catch(() => {});
};

const copyMultipart = async (ctx: CopyContext, listed: number): Promise<CopyOutcome> => {
  const { claim, itemId } = ctx;

  /* The size every Range and all of the part arithmetic is derived from is
     MEASURED here, not taken from the claim.
   *
   * claim.size is Drive's own figure from when the folder was walked, which can
   * be minutes — or, behind a queue holding a 50 GB folder, hours — before these
   * bytes are read. An editor who replaces a 4.0 GB cut with a 4.5 GB one in
   * between would otherwise be copied 500 MB short and never know: the part
   * arithmetic says 64 parts, all 64 succeed, complete() succeeds, `done`
   * records the LISTED size, and the gallery shows a playable file that stops
   * early with no failure recorded anywhere. The per-part `served !== length`
   * check cannot see it, because a bounded Range always returns what it asked
   * for. It also fixes the reverse: a file Drive listed at 90 MB that is really
   * 5 GB used to have its 63-part resume record rejected for being "too long"
   * and then be written as a 90 MB object registered as the whole video.
   *
   * One ranged probe per leg (not per part), against ~10 part reads of 64 MiB. */
  const measured = await probeSize(ctx);
  const size = measured ?? listed;
  if (measured !== null && measured !== listed) {
    console.log(
      `[drive-import] item ${itemId}: Drive now reports ${measured} bytes, listed ${listed}`
    );
  }

  /* Reachable only through the unsized path (an empty file Drive would not size,
     with an upload id already on the row), and now also through a file that has
     been emptied in Drive since it was listed. There are no parts to upload. */
  if (size === 0) {
    if (claim.uploadId) await abortQuietly(ctx, claim.uploadId);
    return copyEmpty(ctx);
  }

  /* The RECORDED part size wins, always. R2 requires every part except the last
     to be the same length, so a file resumed after this Worker's PART_SIZE was
     changed must keep copying at the old one or its finished parts become
     unusable. */
  const partSize = claim.partSize && claim.partSize > 0 ? claim.partSize : PART_SIZE;
  const totalParts = Math.ceil(size / partSize);
  if (totalParts > MAX_PARTS) {
    throw permanent(`This file is too large to copy (over ${MAX_PARTS} parts of ${partSize} bytes)`);
  }

  const plan = { size, partSize, totalParts };

  let resume: Resume | null = null;
  if (claim.uploadId) {
    /* A measurement that disagrees with the size the ERP recorded is the one
       case where the parts already in R2 are worse than useless: they were read
       from a different version of the file, and completing them alongside parts
       read now yields an object that is neither version — a video that plays and
       then corrupts, with nothing recorded as wrong. So the record is dropped
       and the file copied again at the length it has now.
     *
     * This converges rather than restarting every leg: the fresh upload's first
     * progress call records the measured size, so the next claim agrees with it.
     *
     * Short of that, part k always covers [(k-1) * partSize, k * partSize)
     * whatever the total length, so a record is usable as long as every part
     * number it holds is inside the current count. */
    const lengthChanged = measured !== null && measured !== listed;
    const parts = lengthChanged ? null : parseParts(claim.parts, totalParts);
    if (parts) {
      resume = { uploadId: claim.uploadId, parts };
    } else {
      /* The old upload is abandoned (and swept by the bucket's abandoned-
         multipart lifecycle, the same one lib/multipart-janitor.ts exists for)
         and the file starts again. */
      console.error(
        `[drive-import] item ${itemId}: ${
          lengthChanged ? "the file's length changed since the stored parts were written" : "unusable resume record"
        }, restarting the copy`
      );
      await abortQuietly(ctx, claim.uploadId);
    }
  }

  if (!resume) return copyParts(ctx, plan, null);

  try {
    return await copyParts(ctx, plan, resume);
  } catch (error) {
    if (!(error instanceof DeadResume)) throw error;
    /* The only escape from a poisoned resume record. The upload is abandoned and
       the file copied again from part 1 — expensive, and still far cheaper than
       a 40 GB video no retry can ever finish.
       copyParts' first act on a fresh upload is to report the new id with an
       empty part list, which OVERWRITES the dead record on the ERP. So even if
       this leg is already past its pause deadline and gives up immediately
       afterwards, the next delivery resumes from clean state. */
    console.error(`[drive-import] item ${itemId}: ${error.why} — starting the copy again`);
    await abortQuietly(ctx, resume.uploadId);
    return copyParts(ctx, plan, null);
  }
};

type PartPlan = { size: number; partSize: number; totalParts: number };

const copyParts = async (
  ctx: CopyContext,
  plan: PartPlan,
  resume: Resume | null
): Promise<CopyOutcome> => {
  const { env, claim, itemId } = ctx;
  const { size, partSize, totalParts } = plan;

  let upload: R2MultipartUpload;
  let parts: R2UploadedPart[];

  if (resume) {
    upload = env.MEDIA.resumeMultipartUpload(claim.key, resume.uploadId);
    parts = [...resume.parts];
  } else {
    try {
      upload = await env.MEDIA.createMultipartUpload(claim.key, {
        httpMetadata: { contentType: claim.contentType }
      });
    } catch (error) {
      throw retryable(`Couldn't start the upload to storage (${errorName(error)})`);
    }
    parts = [];
    /* Recorded BEFORE the first part. An isolate that dies mid-part with no
       upload id on the row leaves a multipart upload nothing can resume and
       nothing can abort — it just accrues storage until the lifecycle rule
       notices. It is also what discards a dead resume record (see DeadResume). */
    const started = await reportProgress(env, {
      itemId,
      uploadId: upload.uploadId,
      partSize,
      parts: [],
      bytesDone: 0,
      /* The measured length, so the ERP's row stops holding the figure from the
         listing. That is what makes the mismatch check above converge, and it is
         also what the dedupe compares the next time this folder is pasted. */
      size
    });
    if (started.cancelled) return abandon(upload, "cancelled before the first part");
  }

  const have = new Set(parts.map((part) => part.partNumber));
  let bytesDone = parts.reduce(
    (total, part) => total + lengthOfPart(part.partNumber, partSize, size, totalParts),
    0
  );
  let uploadedThisLeg = 0;

  for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
    if (have.has(partNumber)) continue;

    if (Date.now() > ctx.deadline) {
      /* Out of wall time. The caller sends a fresh message for the next leg;
         everything needed to resume is already on the ERP's row.
         Unless nothing moved at all — then a single part is taking longer than
         a whole invocation and re-enqueueing would loop for ever, so it goes
         back through the queue's retry ceiling instead. */
      if (uploadedThisLeg === 0) {
        throw retryable("This file didn't make progress inside one pass. Retrying.");
      }
      console.log(
        `[drive-import] item ${itemId}: pausing after part ${partNumber - 1}/${totalParts}`
      );
      return "paused";
    }

    const length = lengthOfPart(partNumber, partSize, size, totalParts);
    const response = await readMedia(env, target(claim), {
      offset: (partNumber - 1) * partSize,
      length
    });

    /* A 200 where a 206 was asked for means Drive ignored the Range and is
       sending the whole file. Accepting it would write the entire file as one
       part. Only safe when there is exactly one part. */
    const served = contentLength(response);
    if (response.status !== 206 && totalParts > 1) {
      await response.body!.cancel().catch(() => {});
      throw retryable("Google Drive ignored the range request. Retrying.");
    }
    if (served !== null && served !== length) {
      await response.body!.cancel().catch(() => {});
      throw retryable(`Google Drive sent ${served} bytes for a ${length}-byte part. Retrying.`);
    }

    /* The part's own view of how long the whole file is. A total that no longer
       matches the size this leg was planned around means the file is being
       rewritten in Drive underneath the copy: the parts already uploaded belong
       to one version and the rest would belong to another, which completes into
       an object that is neither. Permanent, because a retry copies the same
       moving target — the employee has to import the new version. */
    const total = rangeTotal(response);
    if (total !== null && total !== size) {
      await response.body!.cancel().catch(() => {});
      throw permanent(
        "This file changed in Google Drive while it was being copied — import it again"
      );
    }

    const stream = knownLength(response.body!, length);
    let uploaded: R2UploadedPart;
    try {
      uploaded = await upload.uploadPart(partNumber, stream.readable);
    } catch (error) {
      await stream.settle(false);
      /* Resumed uploads only: an id R2 will not accept any more, which no number
         of retries can fix (see DeadResume). */
      if (resume && ctx.lastDelivery) {
        throw new DeadResume(
          `storage refused part ${partNumber} of the resumed upload (${errorName(error)})`
        );
      }
      throw retryable(`Couldn't write part ${partNumber} to storage (${errorName(error)})`);
    }
    await stream.settle(true);

    parts.push({ partNumber: uploaded.partNumber, etag: uploaded.etag });
    parts.sort((a, b) => a.partNumber - b.partNumber);
    have.add(partNumber);
    bytesDone += length;
    uploadedThisLeg += 1;

    /* After EVERY part, not at the end: this row is the resume record, and it
       is also what moves the byte bar in the progress panel while a single
       40 GB video copies. The answer is the only way a cancel reaches a running
       consumer. */
    const progress = await reportProgress(env, {
      itemId,
      uploadId: upload.uploadId,
      partSize,
      parts,
      bytesDone,
      size
    });
    if (progress.cancelled) return abandon(upload, `cancelled after part ${partNumber}`);
  }

  const landed = await finish(ctx, upload, parts, size, resume !== null);
  await reportDone(env, itemId, landed);
  return "done";
};

const abandon = async (upload: R2MultipartUpload, why: string): Promise<CopyOutcome> => {
  console.log(`[drive-import] aborting multipart upload: ${why}`);
  await upload.abort().catch(() => {});
  return "cancelled";
};

/**
 * Complete the upload, and report how many bytes the object actually holds.
 *
 * The recovery matters more than it looks. `done` is a network call made after
 * complete() has already succeeded, so a lost response means the queue delivers
 * this message again — and the next leg resumes a multipart upload that no
 * longer exists, because completing it consumed the id. So a failed complete()
 * asks R2 whether the object is already there: if it is, this is that second
 * delivery and the copy is finished, not broken.
 *
 * If it is NOT there and this was a resumed upload, the id or the etags we were
 * handed are no longer good (two consumers racing the same item is one way to
 * get there: both re-upload parts, both write progress, and the surviving record
 * holds a stale etag). That is a DeadResume, not a storage blip — the caller
 * starts the file again rather than burning six attempts on a record no
 * complete() will ever accept.
 */
const finish = async (
  ctx: CopyContext,
  upload: R2MultipartUpload,
  parts: R2UploadedPart[],
  size: number,
  resumed: boolean
): Promise<number> => {
  try {
    await upload.complete(parts);
    return size;
  } catch (error) {
    const landed = await ctx.env.MEDIA.head(ctx.claim.key).catch(() => null);
    if (landed) {
      console.log(`[drive-import] item ${ctx.itemId}: already complete in storage, registering it`);
      return landed.size;
    }
    if (resumed && ctx.lastDelivery) {
      throw new DeadResume(`storage refused to finish the resumed upload (${errorName(error)})`);
    }
    throw retryable(`Couldn't finish writing the file to storage (${errorName(error)})`);
  }
};
