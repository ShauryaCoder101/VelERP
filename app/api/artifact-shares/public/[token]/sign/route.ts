import { prisma } from "../../../../../../lib/db";
import {
  openShare,
  shareScopeWhere,
  shareSignSeconds,
  signArtifact,
  type SignMode
} from "../../../../../../lib/artifact-shares";

/* PUBLIC, same grant as ../route.ts: the token in the path is the whole
 * authorisation, so this has to check it exactly as strictly — and does, by
 * calling the same openShare(). A client can have this page open when staff
 * withdraw the link; the next click must stop working.
 *
 * This is the endpoint that actually hands out bytes, so the scoping is the
 * point. `ids` is a list from a stranger: it is bounded, de-duplicated, and then
 * used only INSIDE shareScopeWhere(share) — this event, this category, this type
 * folder, not deleted. An id from another event, another category, another type
 * folder or a deleted row misses the query and is simply absent from the answer,
 * which is what the ZIP builder already treats as "could not be included".
 *
 * Nothing is reported about an id that missed. Telling a caller that an id they
 * invented exists elsewhere would turn this into an oracle for the artifact
 * table. */

/* One batch of the in-browser ZIP builder's signing window (lib/zip-download.ts
   mints 50 at a time and re-signs as it goes), with room to spare for a client
   ticking a page of files by hand. The cap is what stops a single request
   turning into thousands of signatures. */
const MAX_IDS = 200;

const parseMode = (value: unknown): SignMode =>
  value === "view" ? "view" : value === "zip" ? "zip" : "download";

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;

  const opened = await openShare(token);
  if ("error" in opened) return Response.json({ error: opened.error }, { status: opened.status });
  const share = opened;

  const body = await request.json().catch(() => null);
  const ids = Array.isArray(body?.ids)
    ? [...new Set((body.ids as unknown[]).filter((v): v is string => typeof v === "string" && v.length > 0))].slice(
        0,
        MAX_IDS
      )
    : [];
  if (ids.length === 0) return Response.json({ urls: {} });

  const mode = parseMode(body?.mode);

  /* The scope gate. `id: { in: ids }` narrows WITHIN the share's own scope —
     the spread is second on purpose so no field of it can be overridden. */
  const rows = await prisma.eventArtifact.findMany({
    where: { id: { in: ids }, ...shareScopeWhere(share) },
    select: { id: true, fileUrl: true, fileName: true, fileType: true }
  });

  const expiresIn = shareSignSeconds(share.expiresAt);

  const signed = await Promise.all(
    rows.map(async (row) => {
      const url = await signArtifact(row, mode, expiresIn);
      return url ? ([row.id, url] as const) : null;
    })
  );

  const urls: Record<string, string> = {};
  for (const entry of signed) if (entry) urls[entry[0]] = entry[1];
  return Response.json({ urls });
}
