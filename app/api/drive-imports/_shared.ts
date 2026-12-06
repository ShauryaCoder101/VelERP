import type { DriveImportTarget } from "@prisma/client";
import { prisma } from "../../../lib/db";
import { getRequestUser } from "../../../lib/rbac-server";
import { verifyImportRequest } from "../../../lib/import-signing";
import { parseArtifactCategory, type ArtifactCategoryKey } from "../../../lib/event-artifacts";
import { normalizeFolderPath } from "../../../lib/upload-links";

/* The two doors into the Drive-import routes, and the body shape they share.
 *
 * Not a route itself — a plain module beside them, the way
 * app/api/upload-links/_folders.ts sits beside its routes. Next only treats
 * route.ts as an endpoint.
 */

// ---------------------------------------------------------------------------
// Door 1: an employee
// ---------------------------------------------------------------------------

export type Employee = { id: string; name: string };

/**
 * Employees only, every one of them.
 *
 * getRequestUser returns the anonymous shape for a photographer session (see
 * lib/rbac-server.ts), and contributors, clients and share-link holders have no
 * session at all — so this one call shuts out everybody who is not staff, for
 * both destinations. Importing into Customer Data is internal by the same
 * reasoning the artifact routes use: artifacts are never reachable through
 * anything that reads media.
 */
export const requireEmployee = async (request: Request): Promise<Employee | Response> => {
  const { id, name, status } = await getRequestUser(request);
  if (!id || status !== "ACTIVE") return Response.json({ error: "Forbidden" }, { status: 403 });
  return { id, name };
};

// ---------------------------------------------------------------------------
// Door 2: the Worker
// ---------------------------------------------------------------------------

export type SignedBody = { raw: string; body: Record<string, unknown> };

/**
 * An HMAC-signed callback from the Worker. No session, no cookie — the
 * signature is the entire authorisation (lib/import-signing.ts).
 *
 * The body is read as TEXT first and parsed afterwards, because the signature
 * covers the exact bytes sent: verifying a re-serialised object would be a
 * signature that only usually matches.
 *
 * Every failure is the same 403. Which check failed is logged, not returned —
 * an unauthenticated caller learns nothing about the secret, the clock skew or
 * whether the item exists.
 */
export const requireWorker = async (request: Request): Promise<SignedBody | Response> => {
  const raw = await request.text().catch(() => null);
  if (raw === null) return Response.json({ error: "Forbidden" }, { status: 403 });

  const failure = verifyImportRequest(request.headers, raw);
  if (failure) {
    console.error(`[drive-import] worker callback rejected: ${failure}`);
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return Response.json({ error: "Invalid request" }, { status: 400 });
    }
    return { raw, body: body as Record<string, unknown> };
  } catch {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }
};

/** The one id every callback carries. */
export const itemIdFrom = (body: Record<string, unknown>): string | null => {
  const value = body.itemId;
  return typeof value === "string" && value.length > 0 && value.length <= 64 ? value : null;
};

// ---------------------------------------------------------------------------
// The request body the preview and the create share
// ---------------------------------------------------------------------------

export type ImportRequest = {
  eventId: string;
  url: string;
  target: DriveImportTarget;
  artifactCategory: ArtifactCategoryKey | null;
  /** Null means "not stated" — the caller then defaults it to the Drive folder's
   *  name, which is only knowable after the listing. "" is the event root and is
   *  a real answer, so the two cannot be collapsed. */
  mediaFolder: string | null;
};

/* The dialog's folder field is free text, so it goes through the same
   segment-by-segment sanitiser a key is built from — otherwise the folder the
   employee sees and the folder the key carries would differ, and the dedupe
   would never match a second run. Depth is bounded for the same reason the
   folder endpoints bound it. */
const MAX_FOLDER_DEPTH = 8;

export const parseImportRequest = async (
  request: Request
): Promise<ImportRequest | Response> => {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }

  const eventId = typeof body.eventId === "string" ? body.eventId : "";
  if (!eventId) return Response.json({ error: "Missing eventId" }, { status: 400 });

  const url = typeof body.url === "string" ? body.url : "";
  if (!url) return Response.json({ error: "Paste a Google Drive link" }, { status: 400 });

  const target: DriveImportTarget | null =
    body.target === "MEDIA" || body.target === "ARTIFACTS" ? body.target : null;
  if (!target) return Response.json({ error: "Pick where the files should go" }, { status: 400 });

  const artifactCategory = parseArtifactCategory(body.artifactCategory);
  if (target === "ARTIFACTS" && !artifactCategory) {
    return Response.json({ error: "Pick a category for these files" }, { status: 400 });
  }

  let mediaFolder: string | null = null;
  if (target === "MEDIA" && typeof body.mediaFolder === "string") {
    mediaFolder = normalizeFolderPath(body.mediaFolder.slice(0, 1000));
    if (mediaFolder.split("/").filter(Boolean).length > MAX_FOLDER_DEPTH) {
      return Response.json({ error: "Folders can't be nested that deep" }, { status: 400 });
    }
  }

  /* The event is checked here rather than in each route: every one of them
     writes rows keyed to it, and a missing event is a 404 the employee can act
     on rather than a foreign-key 500 after the listing has already been paid
     for. */
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true } });
  if (!event) return Response.json({ error: "Event not found" }, { status: 404 });

  return {
    eventId,
    url,
    target,
    // Null for MEDIA, so the column says which destination this import is for.
    artifactCategory: target === "ARTIFACTS" ? artifactCategory : null,
    mediaFolder: target === "MEDIA" ? mediaFolder : null
  };
};
