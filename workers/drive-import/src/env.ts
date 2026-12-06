/* The Worker's bindings, and the one failure type the whole copy speaks in. */

export interface Env {
  /** The ERP's "media" bucket. Only keys returned by the ERP's claim callback. */
  MEDIA: R2Bucket;
  /** This Worker's own queue, for the enqueue endpoint and for self-re-enqueue. */
  IMPORT_QUEUE: Queue<ImportMessage>;
  /** e.g. https://velerp2.vercel.app — the ERP that owns the item rows. */
  ERP_BASE_URL: string;
  /** base64 of the importer service-account JSON key. */
  GOOGLE_SERVICE_ACCOUNT_B64: string;
  /** Shared with the ERP; signs both directions. */
  IMPORT_SHARED_SECRET: string;
}

/**
 * One file to copy.
 *
 * `leg` counts the invocations this file has already consumed. A 40 GB video
 * cannot be copied inside one 15-minute queue invocation, so the Worker stops
 * starting parts part-way through and sends itself a fresh message with the
 * next leg number. That is deliberately NOT `message.retry()`: a retry spends
 * one of the six the queue allows, and a file that needs thirty passes would
 * be dead-lettered on the seventh while copying perfectly well.
 */
export type ImportMessage = { itemId: string; leg?: number };

/**
 * Everything that can go wrong, with the one bit that decides what happens
 * next: retryable errors go back on the queue with backoff, permanent ones are
 * reported to the ERP as final so the file shows up under "Retry failed" with
 * a reason instead of being retried six times for nothing.
 */
export class CopyError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = "CopyError";
    this.retryable = retryable;
  }
}

export const retryable = (message: string) => new CopyError(message, true);
export const permanent = (message: string) => new CopyError(message, false);

/* An unknown throw — a TypeError in this code, an R2 binding error — is treated
   as retryable. Storage and network faults are overwhelmingly transient, and
   the queue's own ceiling turns a genuine bug into a final failure after six
   attempts rather than looping for ever. */
export const asCopyError = (error: unknown): CopyError => {
  if (error instanceof CopyError) return error;
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return retryable(detail.slice(0, 400) || "The copy failed");
};
