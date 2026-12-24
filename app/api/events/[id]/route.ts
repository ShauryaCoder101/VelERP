import { NextRequest } from "next/server";
import { prisma } from "../../../../lib/db";
import type { Prisma } from "@prisma/client";
import { getRequestUser, requireMinLevel } from "../../../../lib/rbac-server";
import { createNotification } from "../../../../lib/notifications";
import { eventDeletedText } from "../../../../lib/claims";
import { eventTitle } from "../../../../lib/tasks";

/* Uploads are deliberately NOT here. One event can hold tens of thousands of
   them, and this payload is read on every open of the event page and by the
   accountant's event page, neither of which needs the file list to render —
   the gallery fetches it from GET /api/events/[id]/uploads instead. Nothing
   left in this include is a BigInt, so the response needs no conversion. */
const eventInclude = {
  vendors: { include: { vendor: true } },
  artists: { include: { artist: true } },
  teamMembers: { include: { user: { select: { id: true, name: true, designation: true, email: true } } } },
  claims: {
    include: {
      user: { select: { id: true, name: true, designation: true } },
      items: true,
      attachments: { where: { removedAt: null } }
    },
    orderBy: { createdAt: "desc" as const }
  },
  finances: {
    include: { vendor: { select: { id: true, companyName: true, work: true } } },
    orderBy: { createdAt: "asc" as const }
  },
  sanctions: {
    include: { user: { select: { id: true, name: true, designation: true } } },
    orderBy: { createdAt: "asc" as const }
  }
};

const { claims: _claims, ...eventWithoutClaims } = eventInclude;

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  /* This payload carries expense-claim amounts and vendor finance — employees only. */
  const { id: userId } = await getRequestUser(request);
  if (!userId) return new Response("Forbidden", { status: 403 });

  const { id } = await context.params;
  /* The accountant's event page asks for the claims separately, with their history. */
  const withClaims = request.nextUrl.searchParams.get("claims") !== "0";
  const event = await prisma.event.findUnique({
    where: { id },
    include: withClaims ? eventInclude : eventWithoutClaims
  });
  if (!event) return new Response("Not found", { status: 404 });
  return Response.json(event);
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { role, id: userId } = await getRequestUser(request);
  if (!requireMinLevel(role, 3)) {
    return new Response("Forbidden", { status: 403 });
  }

  const { id } = await context.params;
  const event = await prisma.event.findUnique({ where: { id } });
  if (!event) return new Response("Not found", { status: 404 });

  const isMD = requireMinLevel(role, 1) && !requireMinLevel(role, 0);
  const isOwner = event.createdBy === userId;
  if (!isMD && !isOwner) {
    return new Response("You can only delete events you created", { status: 403 });
  }

  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.eventVendor.deleteMany({ where: { eventId: id } });
    await tx.eventArtist.deleteMany({ where: { eventId: id } });
    await tx.eventTeamMember.deleteMany({ where: { eventId: id } });
    await tx.upload.deleteMany({ where: { eventId: id } });
    /* MediaShare.eventId is ON DELETE RESTRICT, so any event that ever had a
       client share link failed the event.delete below with P2003 (surfacing as a
       500) — the one child table the transaction never cleared. The share is a
       link to this event's media and is meaningless once the event is gone.
       PhotographerEventAccess needs nothing: its FK cascades. */
    await tx.mediaShare.deleteMany({ where: { eventId: id } });
    /* Money that was spent does not go away with the event. The claims stay, under the name
       written on each expense when it was filed. */
    const claims = await tx.expenseClaim.findMany({ where: { eventId: id }, select: { id: true } });
    await tx.expenseClaimUpdate.createMany({
      data: claims.map((claim) => ({
        claimId: claim.id,
        byId: userId,
        change: eventDeletedText(event.eventName)
      }))
    });
    await tx.expenseClaim.updateMany({ where: { eventId: id }, data: { eventId: null } });
    await tx.eventVendorFinance.deleteMany({ where: { eventId: id } });
    await tx.eventSanction.deleteMany({ where: { eventId: id } });
    /* The tasks outlive the event, so they keep its name instead of turning Internal. */
    await tx.task.updateMany({ where: { eventId: id }, data: { eventId: null, eventLabel: eventTitle(event) } });
    await tx.event.delete({ where: { id } });
  });

  return Response.json({ ok: true });
}

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { role, id: userId, name: userName } = await getRequestUser(request);
  if (!requireMinLevel(role, 3)) {
    return new Response("Forbidden", { status: 403 });
  }

  const body = await request.json();
  const { id: eventId } = await context.params;

  /* PATCH replaces the roster wholesale, and it is the edit modal's actual write path,
     so the gate POST applies has to hold here too. Only ids being ADDED are checked:
     a stored roster may legitimately still name someone who has since left — we keep
     historic rosters intact — and re-saving one unchanged must not start failing.
     Deduplicated so a repeated id cannot fail the count check, and resolved in a
     single query rather than one per member. */
  /* EventTeamMember's primary key is (eventId, userId), so a duplicated id would make
     createMany throw — the write below must use this deduplicated array, not the raw body. */
  const teamMemberIds: string[] | null = Array.isArray(body.teamMemberIds)
    ? Array.from(new Set(body.teamMemberIds as string[]))
    : null;

  if (teamMemberIds) {
    const current = await prisma.eventTeamMember.findMany({
      where: { eventId },
      select: { userId: true }
    });
    const currentIds = new Set(current.map((m: { userId: string }) => m.userId));
    const addedIds = teamMemberIds.filter((memberId) => !currentIds.has(memberId));
    if (addedIds.length) {
      /* One query resolves both gates; the rows are needed anyway to tell the two failures
         apart, so the caller gets a message naming the actual problem. */
      const added = await prisma.user.findMany({
        where: { id: { in: addedIds } },
        select: { status: true, role: true }
      });
      if (added.length !== addedIds.length || added.some((m) => m.status !== "ACTIVE")) {
        return new Response("Cannot add an inactive user to the event team", { status: 400 });
      }
      /* Photographers get at an event through a PhotographerEventAccess grant, never by
         joining its roster — a roster seat would hand them the whole internal event record. */
      if (added.some((m) => m.role === "PHOTOGRAPHER")) {
        return new Response("Cannot add a photographer to the event team", { status: 400 });
      }
    }
  }

  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const updateData: Record<string, unknown> = {};
    if (body.companyName !== undefined) updateData.companyName = body.companyName;
    if (body.eventName !== undefined) updateData.eventName = body.eventName;
    if (body.pocName !== undefined) updateData.pocName = body.pocName;
    if (body.pocPhone !== undefined) updateData.pocPhone = body.pocPhone;
    if (body.phase !== undefined) updateData.phase = body.phase;
    if (body.fromDate) updateData.fromDate = new Date(body.fromDate);
    if (body.toDate) updateData.toDate = new Date(body.toDate);

    if (Object.keys(updateData).length > 0) {
      await tx.event.update({ where: { id: eventId }, data: updateData });
    }

    if (Array.isArray(body.vendorIds)) {
      await tx.eventVendor.deleteMany({ where: { eventId } });
      if (body.vendorIds.length) {
        await tx.eventVendor.createMany({
          data: body.vendorIds.map((vendorId: string) => ({ eventId, vendorId }))
        });
      }
    }

    if (Array.isArray(body.artistIds)) {
      await tx.eventArtist.deleteMany({ where: { eventId } });
      if (body.artistIds.length) {
        await tx.eventArtist.createMany({
          data: body.artistIds.map((artistId: string) => ({ eventId, artistId }))
        });
      }
    }

    if (teamMemberIds) {
      await tx.eventTeamMember.deleteMany({ where: { eventId } });
      if (teamMemberIds.length) {
        await tx.eventTeamMember.createMany({
          data: teamMemberIds.map((userId: string) => ({ eventId, userId }))
        });
      }
    }
  });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: eventInclude
  });

  if (body.phase === "FINISHED" && event) {
    await createNotification(userId, "event_closed", "Event Closed", `${userName} closed event "${event.eventName}" for ${event.companyName}`);
  }

  return Response.json(event);
}
