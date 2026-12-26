import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../../lib/db";
import { getRequestUser, requireMinLevel } from "../../../../lib/rbac-server";

export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { role } = await getRequestUser(request);
  if (!requireMinLevel(role, 1)) {
    return new Response("Forbidden", { status: 403 });
  }

  const { id } = await context.params;
  await prisma.artist.delete({ where: { id } });
  return new Response(null, { status: 204 });
}

const TEXT_FIELDS = ["name", "phone", "category", "location", "socialLink", "currentEvent", "lastEvent"] as const;
/* These columns cannot be empty in the database, so a cleared box is saved as "" and not as null. */
const REQUIRED_COLUMNS = new Set<string>(["name", "phone", "category"]);

/* Whoever onboarded the artist, or the MD: the same rule as for vendors. */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { role, id: userId } = await getRequestUser(request);
  if (!requireMinLevel(role, 3)) {
    return new Response("Forbidden", { status: 403 });
  }

  const { id } = await context.params;
  const artist = await prisma.artist.findUnique({ where: { id }, select: { onboardedBy: true } });
  if (!artist) return new Response("This artist no longer exists", { status: 404 });

  if (artist.onboardedBy !== userId && !requireMinLevel(role, 1)) {
    return new Response("You can only edit artists you onboarded", { status: 403 });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return new Response("Nothing to save", { status: 400 });

  const data: Prisma.ArtistUpdateInput = {};
  for (const field of TEXT_FIELDS) {
    const value = body[field];
    if (value === undefined) continue;
    if (value !== null && typeof value !== "string") {
      return new Response("Some of these details could not be read", { status: 400 });
    }
    const text = (value ?? "").trim();
    (data as Record<string, string | null>)[field] = REQUIRED_COLUMNS.has(field) ? text : text || null;
  }
  if (data.name === "") return new Response("Please enter the artist's name", { status: 400 });
  if (body.status !== undefined) {
    if (body.status !== "ACTIVE" && body.status !== "INACTIVE") {
      return new Response("Please choose Active or Inactive", { status: 400 });
    }
    data.status = body.status;
  }

  const updated = await prisma.artist.update({
    where: { id },
    data,
    include: { onboardedByUser: { select: { id: true, name: true } } }
  });
  return Response.json(updated);
}
