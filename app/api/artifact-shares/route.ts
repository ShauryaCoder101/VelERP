import { Prisma } from "@prisma/client";
import { prisma } from "../../../lib/db";
import { getRequestUser } from "../../../lib/rbac-server";
import { parseArtifactCategory } from "../../../lib/event-artifacts";
import { parseArtifactKind } from "../../../lib/artifact-kinds";
import {
  artifactFileCounts,
  clampShareDays,
  countForShare,
  CUSTOMER_DATA_REFUSAL,
  newArtifactShareToken,
  shareableCategory,
  shareExpiryFrom,
  shareScopeWhere,
  shareSelect,
  toShareRow,
  type ShareRecord
} from "../../../lib/artifact-shares";

/* Client links for an event's artifacts: list, create, withdraw.
 *
 * EMPLOYEES ONLY, all three verbs. getRequestUser is what shuts the door:
 * it returns the anonymous shape for a photographer session (lib/rbac-server.ts)
 * and there is no session at all behind a client link. That is a deliberate
 * difference from the media client links in /api/share, which a photographer
 * granted the event may create — a photographer has no business on an event's
 * decks, layouts or customer lists in the first place, and the artifact list
 * route already refuses them, so there is nothing here for them to share.
 *
 * No cap on links per event, same reasoning as the media ones: a wedding's
 * creatives go to the couple, both families and the venue separately, each with
 * its own link so one can be withdrawn without killing the others.
 *
 * Customer Data is refused here, by a CHECK constraint on the table, and again
 * when a link is opened. See lib/artifact-shares.ts. */

const forbidden = () => Response.json({ error: "Forbidden" }, { status: 403 });

/** A tracker of every open link is a page, not a scroll — bound it. */
const ALL_LINKS_LIMIT = 1000;

/* Open means: not withdrawn, and not past its expiry.
   A FUNCTION, not a constant. Evaluated once at module load it would freeze the
   cutoff at the moment the server process booted, and a warm serverless
   instance lives for hours — so the tracker would quietly keep listing links
   that expired since boot, which is the one thing it exists to be right about. */
const openLinks = () => ({ revokedAt: null, expiresAt: { gt: new Date() } });

export async function GET(request: Request) {
  const { id: userId, status } = await getRequestUser(request);
  if (!userId || status !== "ACTIVE") return forbidden();

  const params = new URL(request.url).searchParams;

  /* The cross-event tracker. Every open artifact link in the business, which is
     the view /client-links renders alongside the media ones. */
  /* `=== "1"`, not a truthiness test on the raw string: "0" and "false" are both
     truthy strings, so `?all=0&eventId=…` would have quietly answered with every
     open link in the business instead of the one event asked for. */
  if (params.get("all") === "1") {
    const shares = await prisma.artifactShare.findMany({
      where: openLinks(),
      select: { ...shareSelect, event: { select: { id: true, eventName: true, companyName: true } } },
      orderBy: { createdAt: "desc" },
      take: ALL_LINKS_LIMIT
    });

    const counts = await artifactFileCounts(shares.map((s) => s.eventId));
    return Response.json({
      shares: shares.map((s) => ({
        ...toShareRow(s, countForShare(counts, s)),
        event: s.event
      }))
    });
  }

  const eventId = params.get("eventId");
  if (!eventId) return Response.json({ error: "Missing eventId" }, { status: 400 });

  const shares = await prisma.artifactShare.findMany({
    where: { eventId, ...openLinks() },
    select: shareSelect,
    orderBy: { createdAt: "desc" }
  });

  const counts = await artifactFileCounts([eventId]);
  return Response.json({
    shares: shares.map((s) => toShareRow(s, countForShare(counts, s)))
  });
}

export async function POST(request: Request) {
  const { id: userId, status } = await getRequestUser(request);
  if (!userId || status !== "ACTIVE") return forbidden();

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }

  const eventId = typeof body.eventId === "string" ? body.eventId : "";
  if (!eventId) return Response.json({ error: "Missing eventId" }, { status: 400 });

  const category = parseArtifactCategory(body.category);
  if (!category) return Response.json({ error: "Pick what to share" }, { status: 400 });
  if (!shareableCategory(category)) {
    return Response.json({ error: CUSTOMER_DATA_REFUSAL }, { status: 400 });
  }

  /* Null means the whole category. An unrecognised kind is also null rather
     than an error: "share Creatives" and "share Creatives / Images" are the two
     real intents, and a typo'd kind should widen to the category the caller
     definitely named rather than fail the request. parseArtifactKind is what
     keeps a junk string out of the enum column. */
  const kind = parseArtifactKind(body.kind);

  const days = clampShareDays(body.days);
  const token = newArtifactShareToken();

  let share: ShareRecord;
  try {
    share = await prisma.artifactShare.create({
      data: { eventId, category, kind, token, createdById: userId, expiresAt: shareExpiryFrom(days) },
      select: shareSelect
    });
  } catch (error) {
    /* The event id did not name an event — the only way the foreign key fails
       for a caller that did everything right. Its own answer, because a 500
       would read like a broken server rather than a stale page. */
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      return Response.json({ error: "Event not found" }, { status: 404 });
    }
    /* Anything else — including the table's CHECK constraint refusing Customer
       Data — is a bug, not bad input: shareableCategory() above is what callers
       are supposed to hit, so a constraint violation reaching here means a code
       path got past it and should be loud rather than reported as a 400. */
    throw error;
  }

  /* Counted after the row exists so the staff list can say "12 files" without a
     second round trip — and so a link minted over an empty folder says 0 rather
     than looking like it is carrying something. */
  const fileCount = await prisma.eventArtifact.count({ where: shareScopeWhere(share) });

  return Response.json({ share: toShareRow(share, fileCount) }, { status: 201 });
}

/* Withdrawing sets revokedAt rather than deleting the row, so what was shared
   with whom survives the decision to stop sharing it. The UI calls it "Delete";
   the record stays, and the public page can say "withdrawn" instead of 404.
   Any employee, the same rule as the media client links — a link one person
   sent can be the link somebody else has to pull back this afternoon. */
export async function DELETE(request: Request) {
  const { id: userId, status } = await getRequestUser(request);
  if (!userId || status !== "ACTIVE") return forbidden();

  const id = new URL(request.url).searchParams.get("id");
  if (!id) return Response.json({ error: "Missing id" }, { status: 400 });

  /* updateMany, and scoped to revokedAt null: two people withdrawing the same
     link must not have the second one overwrite who stopped it first. */
  await prisma.artifactShare.updateMany({
    where: { id, revokedAt: null },
    data: { revokedAt: new Date(), revokedById: userId }
  });

  return Response.json({ ok: true });
}
