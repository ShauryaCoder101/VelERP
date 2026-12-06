import { prisma } from "../../../../../lib/db";
import {
  contentTypeFor,
  makeDerivativesFromStorage,
  mediaProfile,
  registerCopy,
  settleImportStatus,
  shouldMakeDerivatives
} from "../../../../../lib/drive-imports";
import { logUploadFailure } from "../../../../../lib/upload-health";
import { itemIdFrom, requireWorker } from "../../_shared";
import { loadItem, parseBytes } from "../_item";

/* The copy landed — turn the object into a row.
 *
 * Until this callback runs, an imported file is an object in R2 that nothing in
 * the ERP knows about: invisible in the gallery, invisible to the ZIP builder,
 * and invisible to every deletion path, which all work from rows. So this is
 * the step that actually delivers the feature, and it is written to be
 * idempotent at every stage — the Worker is a queue consumer, so a response
 * lost on the wire means it reports the same file again, and a second gallery
 * row for one object is something no employee can untangle.
 *
 * Budgeted at the full minute because of the derivatives: reading a 50 MB
 * original back out of R2 and writing two JPEGs is the slowest thing any of
 * these callbacks does. */

export const maxDuration = 60;

export async function POST(request: Request) {
  const signed = await requireWorker(request);
  if (signed instanceof Response) return signed;

  const itemId = itemIdFrom(signed.body);
  if (!itemId) return Response.json({ error: "Invalid request" }, { status: 400 });

  const item = await loadItem(itemId);
  if (!item) return Response.json({ ok: true, skipped: true });

  /* Already registered. The reported row id goes back so the Worker can log the
     same thing it would have logged first time round. */
  if (item.status === "DONE") {
    return Response.json({ ok: true, resultId: item.resultId, alreadyDone: true });
  }
  if (item.status === "SKIPPED") return Response.json({ ok: true, skipped: true });

  /* The key is what was authorised at claim; without one, no copy was ever
     started and this callback cannot be describing a real object. */
  if (!item.key) return Response.json({ error: "Nothing was claimed for this item" }, { status: 409 });

  const profile = mediaProfile();
  if (!profile) return Response.json({ error: "Storage isn't configured" }, { status: 503 });

  /* The size the Worker actually wrote. Drive's figure is a claim made before
     the copy and an export has none at all, so the row records what landed. */
  const sizeBytes = parseBytes(signed.body.size) ?? item.size ?? null;

  /* Registered even when the import has since been CANCELLED.
   *
   * The object is already in the bucket — cancel stops work that has not
   * finished, it cannot un-copy a file that landed — and an unregistered object
   * is invisible to every deletion path in the ERP, so it would sit in R2
   * costing money for ever with nothing able to find it. Registering makes it a
   * normal file the employee can delete the normal way. The import itself stays
   * CANCELLED: settleImportStatus never revives one. */
  let resultId: string;
  try {
    resultId = await registerCopy({
      row: item.import,
      item: { ...item, key: item.key },
      sizeBytes,
      profile
    });
  } catch (error) {
    /* The worst failure in the flow: the bytes are in storage and no row claims
       them. Logged and reported as a 503 so the queue retries — the retry is
       idempotent on (eventId, fileUrl), so it recovers rather than duplicating. */
    logUploadFailure({
      route: "drive-imports/worker/done",
      action: "register",
      userId: item.import.createdById,
      eventId: item.import.eventId,
      key: item.key,
      error
    });
    return Response.json({ error: "Couldn't register the file. Please retry." }, { status: 503 });
  }

  await prisma.driveImportItem.update({
    where: { id: item.id },
    data: {
      status: item.import.status === "CANCELLED" ? "CANCELLED" : "DONE",
      resultId,
      // The byte bar should read the full file now, whatever the last part said.
      bytesDone: sizeBytes ?? item.bytesDone,
      error: null
    }
  });

  await settleImportStatus(item.importId);

  /* The gallery renders a 400px thumb and a 1600px preview and never the
     original. A browser upload makes them on the uploader's machine; an import
     has no browser, so they are made here — same edges, same quality, same
     keys, so an imported photo is indistinguishable from an uploaded one.
     AFTER the row and the status, and never fatal: a missing derivative costs a
     slower gallery tile for a PHOTO, which falls back to its original the way
     every HEIC the browser could not decode already does. A video has no
     derivative at all here — nothing on this side can decode one — and the
     galleries deliberately do not fall back for those (lib/drive-imports.ts
     DERIVABLE_TYPES). */
  const fileType = contentTypeFor(item);
  const derivatives =
    item.import.target === "MEDIA" && shouldMakeDerivatives(fileType, sizeBytes)
      ? await makeDerivativesFromStorage({
          profile,
          key: item.key,
          importId: item.importId,
          userId: item.import.createdById,
          eventId: item.import.eventId
        })
      : { thumb: false, preview: false };

  return Response.json({ ok: true, resultId, derivatives });
}
