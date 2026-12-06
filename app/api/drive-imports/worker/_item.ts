import type { DriveImport, DriveImportItem } from "@prisma/client";
import { prisma } from "../../../../lib/db";

/* Loading and validating what the four Worker callbacks have in common.
 *
 * Not a route — a plain module beside them. Next only treats route.ts as an
 * endpoint.
 */

export type LoadedItem = DriveImportItem & { import: DriveImport };

export const loadItem = async (itemId: string): Promise<LoadedItem | null> =>
  prisma.driveImportItem.findUnique({ where: { id: itemId }, include: { import: true } });

/**
 * Is this item still something the Worker should be working on?
 *
 * "No" covers two different situations and they both answer the same way: an
 * employee cancelled the import, or the item has already settled (a callback
 * lost on the wire means the queue delivers the same message again). In both
 * cases the Worker must stop and drop the message rather than retry — which is
 * why claim answers { action: "skip" } instead of an error.
 *
 * FAILED counts as settled. The only legitimate way a FAILED item is copied
 * again is "Retry failed", which sets it back to PENDING before it enqueues
 * anything — so a claim arriving for an item that is still FAILED is a late or
 * duplicate message, and serving it would flip a file the panel has reported as
 * failed back to COPYING, bump its attempts and drop it off the failures list
 * under an import the employee considers finished.
 *
 * A settled IMPORT is the same answer for the same reason. It can only be DONE
 * or FAILED when nothing of its own is PENDING or COPYING, so any message still
 * in flight for it is a duplicate.
 */
export const isStopped = (item: LoadedItem) =>
  item.import.status === "CANCELLED" ||
  item.import.status === "DONE" ||
  item.import.status === "FAILED" ||
  item.status === "CANCELLED" ||
  item.status === "DONE" ||
  item.status === "SKIPPED" ||
  item.status === "FAILED";

/* R2 allows 10,000 parts, and the Worker uses uniform 64 MiB ones, so this
   bound is physics rather than policy — but it is also what stops a forged (or
   confused) progress callback from writing a megabyte of JSON onto the row that
   every poll of the panel then reads. */
const MAX_PARTS = 10_000;

export type UploadPart = { partNumber: number; etag: string };

/**
 * The completed-parts list, or null if it is not one.
 *
 * Normalised rather than stored as sent: the array is handed straight back to
 * the Worker at the next claim and from there to R2's completeMultipartUpload,
 * so a part with a missing number or a 40 KB etag is a failure at the very end
 * of a 40 GB copy. Sorted by part number because R2 requires them in order.
 */
export const parseParts = (value: unknown): UploadPart[] | null => {
  if (!Array.isArray(value)) return null;
  if (value.length > MAX_PARTS) return null;

  const parts: UploadPart[] = [];
  const seen = new Set<number>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return null;
    const partNumber = (entry as { partNumber?: unknown }).partNumber;
    const etag = (entry as { etag?: unknown }).etag;
    if (!Number.isSafeInteger(partNumber)) return null;
    const n = partNumber as number;
    if (n < 1 || n > MAX_PARTS) return null;
    // A duplicate part number would make completeMultipartUpload reject the lot.
    if (seen.has(n)) return null;
    if (typeof etag !== "string" || !etag || etag.length > 200) return null;
    seen.add(n);
    parts.push({ partNumber: n, etag });
  }

  parts.sort((a, b) => a.partNumber - b.partNumber);
  return parts;
};

/* A non-negative byte count from the body, or null.
 *
 * Typed before it is coerced, because Number(null) is 0 and Number("") is 0:
 * an explicit `"size": null` would otherwise pass as a real zero and register a
 * 12 GB video with sizeBytes 0 — which, since the size is half the dedupe
 * signature, would re-copy the whole file the next time the folder is pasted. */
export const parseBytes = (value: unknown): bigint | null => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return null;
  return BigInt(value);
};

/** A bounded string for a column that is only ever displayed. */
export const parseText = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.length > 0 ? value.slice(0, max) : null;
