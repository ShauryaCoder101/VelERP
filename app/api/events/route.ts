import { Prisma } from "@prisma/client";
import { prisma } from "../../../lib/db";
import { getRequestUser, requireMinLevel } from "../../../lib/rbac-server";
import { createNotification } from "../../../lib/notifications";
import { isUuid } from "../../../lib/client-id";

/* Only the columns the event lists actually render. The old `include` shipped every
   scalar of every linked vendor, artist and user on every event — megabytes of GSTINs,
   PAN numbers and e-mail addresses that nothing on the page reads. */
const eventSelect = {
  id: true,
  companyName: true,
  eventName: true,
  pocName: true,
  pocPhone: true,
  phase: true,
  fromDate: true,
  toDate: true,
  vendors: { select: { vendorId: true, vendor: { select: { id: true, companyName: true } } } },
  artists: { select: { artistId: true, artist: { select: { id: true, name: true } } } },
  teamMembers: { select: { userId: true, user: { select: { id: true, name: true, designation: true } } } }
} satisfies Prisma.EventSelect;

export async function GET(request: Request) {
  const { id: userId } = await getRequestUser(request);
  if (!userId) return new Response("Forbidden", { status: 403 });

  const events = await prisma.event.findMany({
    select: eventSelect,
    orderBy: [{ fromDate: "desc" }]
  });
  return Response.json(events);
}

export async function POST(request: Request) {
  const { role, id: userId, name: userName } = await getRequestUser(request);
  if (!requireMinLevel(role, 3)) {
    return new Response("Forbidden", { status: 403 });
  }

  const body = await request.json();

  /* The form mints this id once and resends it on every retry, so a double click or a
     retried request lands on the same row instead of creating a second event card. An id
     we do not recognise as a UUID is ignored and the column default applies. */
  const requestedId: string | undefined = isUuid(body.id) ? body.id : undefined;

  /* The picker already hides people who have left, but the client can be stale or
     bypassed entirely — this is the gate that actually decides. Deduplicated so a
     repeated id cannot fail the count check, and resolved in a single query rather
     than one per member. */
  /* EventTeamMember's primary key is (eventId, userId), so a duplicated id would make the
     nested create throw — the create below must use this deduplicated array, not the raw body. */
  const memberIds: string[] = Array.from(new Set((body.teamMemberIds ?? []) as string[]));
  /* Same composite primary keys on EventVendor and EventArtist. */
  const vendorIds: string[] = Array.from(new Set((body.vendorIds ?? []) as string[]));
  const artistIds: string[] = Array.from(new Set((body.artistIds ?? []) as string[]));

  if (memberIds.length) {
    /* One query resolves both gates; the rows are needed anyway to tell the two failures
       apart, so the caller gets a message naming the actual problem. */
    const members = await prisma.user.findMany({
      where: { id: { in: memberIds } },
      select: { status: true, role: true }
    });
    if (members.length !== memberIds.length || members.some((m) => m.status !== "ACTIVE")) {
      return new Response("Cannot add an inactive user to the event team", { status: 400 });
    }
    /* Photographers get at an event through a PhotographerEventAccess grant, never by
       joining its roster — a roster seat would hand them the whole internal event record. */
    if (members.some((m) => m.role === "PHOTOGRAPHER")) {
      return new Response("Cannot add a photographer to the event team", { status: 400 });
    }
  }

  const fields = {
    companyName: body.companyName,
    eventName: body.eventName,
    pocName: body.pocName,
    pocPhone: body.pocPhone,
    phase: body.phase,
    fromDate: new Date(body.fromDate),
    toDate: new Date(body.toDate)
  };

  let event;
  let created = true;
  let unchanged = true;
  try {
    event = await prisma.event.create({
      data: {
        ...(requestedId ? { id: requestedId } : {}),
        ...fields,
        createdBy: userId,
        vendors: vendorIds.length
          ? { create: vendorIds.map((vendorId: string) => ({ vendor: { connect: { id: vendorId } } })) }
          : undefined,
        artists: artistIds.length
          ? { create: artistIds.map((artistId: string) => ({ artist: { connect: { id: artistId } } })) }
          : undefined,
        teamMembers: memberIds.length
          ? { create: memberIds.map((id: string) => ({ user: { connect: { id } } })) }
          : undefined
      },
      select: eventSelect
    });
  } catch (err) {
    /* P2002 can also come off the nested join rows, so it only counts as a replay if an
       event with this id really exists. Two concurrent requests carrying the same id get
       one event and two successful responses: the loser's insert waits on the winner's
       lock, so by the time it fails the row is committed and readable. */
    const isUniqueViolation = err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
    const existing =
      isUniqueViolation && requestedId
        ? await prisma.event.findUnique({ where: { id: requestedId }, select: { ...eventSelect, createdBy: true } })
        : null;
    if (!existing) throw err;
    if (existing.createdBy !== userId) {
      return new Response("Someone else already created an event with this id. Reload the page and try again.", { status: 409 });
    }
    const { createdBy, ...replay } = existing;
    event = replay;
    created = false;
    const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));
    unchanged =
      (Object.keys(fields) as (keyof typeof fields)[]).every((key) => String(replay[key]) === String(fields[key])) &&
      sameIds(replay.vendors.map((v) => v.vendorId), vendorIds) &&
      sameIds(replay.artists.map((a) => a.artistId), artistIds) &&
      sameIds(replay.teamMembers.map((t) => t.userId), memberIds);
  }

  if (created) {
    /* The event exists at this point; a notification that fails to write is worth a log,
       not a 500 that sends the user back to click Save again. */
    try {
      await createNotification(userId, "event_added", "New Event Created", `${userName} created event "${event.eventName}" for ${event.companyName}`);
    } catch (err) {
      console.error("event_added notification failed", err);
    }
  }

  /* The body of a retry is never applied. If it differs from the stored event the caller
     has to be told its edits were not saved; an identical retry is just a success. */
  return Response.json(unchanged ? event : { ...event, replayed: true });
}
