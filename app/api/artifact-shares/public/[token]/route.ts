import { prisma } from "../../../../../lib/db";
import { ARTIFACT_CATEGORY_LABELS, isInlineViewableType } from "../../../../../lib/event-artifacts";
import { ARTIFACT_KIND_LABELS } from "../../../../../lib/artifact-kinds";
import {
  openShare,
  recordShareView,
  scopeLabel,
  shareScopeWhere,
  shareSignSeconds,
  signArtifactThumb,
  SHARE_UNAVAILABLE,
  type PublicShare
} from "../../../../../lib/artifact-shares";

/* PUBLIC — no session, no cookie, nothing but the token in the path. Anyone who
 * has the URL can call this, including anyone the client forwarded it to, so
 * every line below is written on the assumption that the caller is a stranger.
 *
 * What that means in practice:
 *   - openShare() re-reads the row on every call, so a link withdrawn a second
 *     ago stops working now rather than when the client reloads;
 *   - the file query is scoped by the SHARE's event, category and type folder
 *     (shareScopeWhere), never by anything the caller sent;
 *   - the response carries no staff data at all. No uploader names, no ids
 *     beyond the artifacts' own, no event internals past the name, company and
 *     dates a client already has on their invoice;
 *   - Customer Data is refused, for the third time in three layers.
 *
 * Deliberately no listing cap. An employee has to upload every file this can
 * return, so the size of the answer is bounded by the work staff did rather
 * than by anything a caller controls, and silently omitting a client's files
 * from their own delivery page would be worse than a large response. */

/* Never cached by anything, explicitly. Route handlers are dynamic by default
   in Next 16, but this response embeds short-lived signed URLs and is the only
   place a revocation takes effect — a cached copy would be a link that keeps
   working after it was withdrawn. Too important to leave to a default. */
export const dynamic = "force-dynamic";

const FILE_SELECT = {
  id: true,
  fileName: true,
  fileType: true,
  sizeBytes: true,
  kind: true,
  sourcePath: true,
  fileUrl: true,
  createdAt: true
} as const;

export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;

  const opened = await openShare(token);
  if ("error" in opened) return Response.json({ error: opened.error }, { status: opened.status });
  const share: PublicShare = opened;

  /* Cascade on ArtifactShare.eventId means this row exists whenever the share
     does — but the artifacts could all have been deleted, which is a legitimate
     empty page rather than an error. */
  const event = await prisma.event.findUnique({
    where: { id: share.eventId },
    select: { eventName: true, companyName: true, fromDate: true, toDate: true }
  });
  if (!event) return Response.json({ error: SHARE_UNAVAILABLE.error }, { status: SHARE_UNAVAILABLE.status });

  const rows = await prisma.eventArtifact.findMany({
    where: shareScopeWhere(share),
    select: FILE_SELECT,
    /* The order the client reads them in: type folder, then the folder they were
       dropped from, then oldest first within it — the shape the employee's own
       folder had. */
    orderBy: [{ kind: "asc" }, { sourcePath: "asc" }, { createdAt: "asc" }]
  });

  const expiresIn = shareSignSeconds(share.expiresAt);

  const files = await Promise.all(
    rows.map(async (row) => ({
      id: row.id,
      name: row.fileName,
      kind: row.kind,
      kindLabel: ARTIFACT_KIND_LABELS[row.kind],
      size: row.sizeBytes === null ? null : Number(row.sizeBytes),
      fileType: row.fileType,
      /* Whether the page may offer a View button. The signing endpoint asks the
         same question again — this is the hint, that is the control. */
      viewable: isInlineViewableType(row.fileType),
      sourcePath: row.sourcePath,
      /* Images only, inline, and the original object: artifacts have no
         generated derivatives. Null for everything else, which is what makes
         the page show a type badge instead of a broken frame. */
      thumb: await signArtifactThumb(row, expiresIn)
    }))
  );

  // After the work succeeded, and never allowed to fail the response.
  recordShareView(share.id);

  return Response.json({
    event: {
      name: event.eventName,
      company: event.companyName,
      fromDate: event.fromDate,
      toDate: event.toDate
    },
    scope: {
      category: share.category,
      categoryLabel: ARTIFACT_CATEGORY_LABELS[share.category],
      kind: share.kind,
      kindLabel: share.kind ? ARTIFACT_KIND_LABELS[share.kind] : null,
      label: scopeLabel(share.category, share.kind)
    },
    expiresAt: share.expiresAt,
    files
  });
}
