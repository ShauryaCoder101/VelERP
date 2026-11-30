import crypto from "crypto";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { prisma } from "./db";
import { resolveForUrl } from "./storage";
import {
  ARTIFACT_CATEGORY_LABELS,
  artifactContentDisposition,
  isInlineImageType,
  isInlineViewableType,
  normalizeFileType,
  type ArtifactCategoryKey
} from "./event-artifacts";
import { ARTIFACT_KIND_LABELS, type ArtifactKindKey } from "./artifact-kinds";
import { MIN_TTL_DAYS, MAX_TTL_DAYS } from "./shareToken";

/* Client links for event artifacts: sharing a category, or one type folder
 * inside it, with people who have no account here.
 *
 * SERVER ONLY — prisma and storage credentials. The public page imports
 * lib/artifact-kinds.ts for its labels, never this.
 *
 * Deliberately NOT built like the media client link (lib/shareToken.ts). That
 * one is a stateless HMAC: the token carries the grant, so it works with no row
 * and cannot be withdrawn before it expires. Files are a different bet. A deck,
 * a layout or a customer-facing creative is the kind of thing that gets shared
 * with the wrong vendor and has to be pulled back the same afternoon, and the
 * comment at the top of shareToken.ts already names this as the point where a
 * table earns its keep. So the token here is an OPAQUE RANDOM STRING and the
 * ArtifactShare row is the grant: no row, no access; revokedAt set, no access.
 *
 * Authorisation is not in this module. Who may mint a link (employees) and who
 * may open one (anyone holding the token) are completely different questions,
 * and burying either behind a helper makes it easy to call without one. The
 * routes gate, then call these.
 *
 * One thing that is in here and must stay: nothing below can be asked for
 * Customer Data. A category of customer lists is the one set of artifacts that
 * exists to never leave the building, and the schema's CHECK constraint plus
 * shareableCategory() plus a re-check on every public read are three
 * independent answers to the same question. */

// ---------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------

/* Shared with the media links rather than re-picked, so staff do not have to
   learn that one kind of link lives for a different span than the other. */
export { MIN_TTL_DAYS, MAX_TTL_DAYS };

/** What staff get when they do not choose: a working week plus the weekend. */
export const DEFAULT_TTL_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Clamp a requested lifetime to the allowed window. Non-numbers take the default. */
export const clampShareDays = (value: unknown) => {
  const requested = Number(value);
  if (!Number.isFinite(requested)) return DEFAULT_TTL_DAYS;
  return Math.min(Math.max(Math.round(requested), MIN_TTL_DAYS), MAX_TTL_DAYS);
};

export const shareExpiryFrom = (days: number) => new Date(Date.now() + days * DAY_MS);

/**
 * May this category be shared with a client at all?
 *
 * Customer Data cannot, ever. It is guest lists, phone numbers and spends —
 * the one category whose whole purpose is that it stays internal — so it is
 * refused at mint time, refused by a CHECK constraint on the table, and refused
 * again when a link is opened. The third check is not redundant: a row written
 * before the constraint existed, or by a future code path, would otherwise be a
 * live link to customer data with nothing left to stop it.
 */
export const shareableCategory = (category: ArtifactCategoryKey) => category !== "CUSTOMER_DATA";

export const CUSTOMER_DATA_REFUSAL = "Customer Data can't be shared with clients";

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/**
 * 24 random bytes, base64url — 192 bits, 32 characters, safe in a path segment.
 *
 * Guessing is the only attack surface a bearer URL has, and this is far past
 * the point where that matters. Stored rather than derived so staff can copy a
 * link they already sent instead of minting a second one for the same files
 * (which would leave two links to withdraw instead of one).
 */
export const newArtifactShareToken = () => crypto.randomBytes(24).toString("base64url");

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/* Everything either the tracker or the event page shows. `creator.name` and
   nothing else about the creator: a client link row is read on staff screens,
   but the same shaping function must never be able to leak an employee onto the
   public page, so the select has no email, no role and no id. */
export const shareSelect = {
  id: true,
  token: true,
  eventId: true,
  category: true,
  kind: true,
  expiresAt: true,
  revokedAt: true,
  viewCount: true,
  lastViewedAt: true,
  createdAt: true,
  creator: { select: { name: true } }
} as const;

export type ShareRecord = {
  id: string;
  token: string;
  eventId: string;
  category: ArtifactCategoryKey;
  kind: ArtifactKindKey | null;
  expiresAt: Date;
  revokedAt: Date | null;
  viewCount: number;
  lastViewedAt: Date | null;
  createdAt: Date;
  creator: { name: string };
};

export type ShareRow = {
  id: string;
  token: string;
  eventId: string;
  category: ArtifactCategoryKey;
  categoryLabel: string;
  kind: ArtifactKindKey | null;
  kindLabel: string | null;
  fileCount: number;
  expiresAt: Date;
  viewCount: number;
  lastViewedAt: Date | null;
  createdAt: Date;
  creator: { name: string };
};

/** The scope a link covers, in words, for a heading or a tracker cell. */
export const scopeLabel = (category: ArtifactCategoryKey, kind: ArtifactKindKey | null) =>
  kind ? `${ARTIFACT_CATEGORY_LABELS[category]} / ${ARTIFACT_KIND_LABELS[kind]}` : ARTIFACT_CATEGORY_LABELS[category];

export const toShareRow = (share: ShareRecord, fileCount: number): ShareRow => ({
  id: share.id,
  token: share.token,
  eventId: share.eventId,
  category: share.category,
  categoryLabel: ARTIFACT_CATEGORY_LABELS[share.category],
  kind: share.kind,
  /* Null, not "All types": the label is rendered in several places and each one
     words a whole-category link differently. */
  kindLabel: share.kind ? ARTIFACT_KIND_LABELS[share.kind] : null,
  fileCount,
  expiresAt: share.expiresAt,
  viewCount: share.viewCount,
  lastViewedAt: share.lastViewedAt,
  createdAt: share.createdAt,
  creator: { name: share.creator.name }
});

// ---------------------------------------------------------------------------
// The files a link covers
// ---------------------------------------------------------------------------

/**
 * The one place that turns a share into a set of artifacts.
 *
 * Every read of a shared file — the listing, the thumbnails, the signing
 * endpoint — goes through this `where`, so there is exactly one definition of
 * "in scope" to get right: this event, this category, this type folder if the
 * link names one, and not deleted. An artifact id from another event, another
 * category or another type folder simply misses the query rather than being
 * checked for and rejected somewhere.
 */
export const shareScopeWhere = (share: { eventId: string; category: ArtifactCategoryKey; kind: ArtifactKindKey | null }) => ({
  eventId: share.eventId,
  category: share.category,
  ...(share.kind ? { kind: share.kind } : {}),
  deletedAt: null
});

/* "How many files does this link cover" for a page of links, in one query.
   One count per row would be a thousand queries on the cross-event tracker, so
   the counts are grouped once over the events involved and then read off. */
/* Kind is part of the key, and a whole-category link is keyed under this
   sentinel instead. The alternative — summing every matching key per row —
   is O(rows x groups), which on a thousand-link tracker spanning a thousand
   events is tens of millions of string comparisons to answer "how many files".
   The totals are accumulated once, while the groups are being read. */
const ALL_KINDS = "*";

const countKey = (eventId: string, category: string, kind: string) => `${eventId}|${category}|${kind}`;

export type ShareFileCounts = Map<string, number>;

export const artifactFileCounts = async (eventIds: string[]): Promise<ShareFileCounts> => {
  const ids = [...new Set(eventIds)];
  const counts: ShareFileCounts = new Map();
  if (ids.length === 0) return counts;

  const groups = await prisma.eventArtifact.groupBy({
    by: ["eventId", "category", "kind"],
    where: { eventId: { in: ids }, deletedAt: null },
    _count: { _all: true }
  });

  for (const group of groups) {
    const n = group._count._all;
    counts.set(countKey(group.eventId, group.category, group.kind), n);
    const total = countKey(group.eventId, group.category, ALL_KINDS);
    counts.set(total, (counts.get(total) ?? 0) + n);
  }
  return counts;
};

/** The count for one share: its type folder, or every type folder in the category. */
export const countForShare = (
  counts: ShareFileCounts,
  share: { eventId: string; category: ArtifactCategoryKey; kind: ArtifactKindKey | null }
) => counts.get(countKey(share.eventId, share.category, share.kind ?? ALL_KINDS)) ?? 0;

// ---------------------------------------------------------------------------
// Opening a link
// ---------------------------------------------------------------------------

/* Why a link will not open. The wording is what the client reads, so it says
   what happened without implying anything about what is behind the link. */
export type ShareRefusal = { status: 404 | 410; error: string };

export const SHARE_NOT_FOUND: ShareRefusal = { status: 404, error: "This link is not valid." };
export const SHARE_WITHDRAWN: ShareRefusal = { status: 410, error: "This link has been withdrawn." };
export const SHARE_EXPIRED: ShareRefusal = { status: 410, error: "This link has expired." };
export const SHARE_UNAVAILABLE: ShareRefusal = { status: 410, error: "This link is no longer available." };

/* Only what a public response is allowed to know about a share. No creator, no
   view counts, no ids of ours beyond the event the files hang off. */
export type PublicShare = {
  id: string;
  eventId: string;
  category: ArtifactCategoryKey;
  kind: ArtifactKindKey | null;
  expiresAt: Date;
};

/**
 * Resolve a token from a public request, or say why not.
 *
 * Called by EVERY public endpoint, on every call — a link that is withdrawn
 * while a client has the page open must stop working at the next click, which
 * only holds if the state is re-read rather than carried in the page.
 *
 * Unlike the media share route this is not fault-tolerant about a missing
 * table: there, the token verified on its own and a missing row only cost
 * tracking. Here the row IS the grant, so a lookup that cannot be made has to
 * refuse. A share that names Customer Data is refused as unavailable rather
 * than explained, because explaining it would confirm the category exists.
 */
export const openShare = async (token: unknown): Promise<PublicShare | ShareRefusal> => {
  if (typeof token !== "string" || !token || token.length > 64) return SHARE_NOT_FOUND;

  const share = await prisma.artifactShare.findUnique({
    where: { token },
    select: { id: true, eventId: true, category: true, kind: true, expiresAt: true, revokedAt: true }
  });
  if (!share) return SHARE_NOT_FOUND;
  if (share.revokedAt) return SHARE_WITHDRAWN;
  if (share.expiresAt.getTime() <= Date.now()) return SHARE_EXPIRED;
  if (!shareableCategory(share.category)) return SHARE_UNAVAILABLE;

  return {
    id: share.id,
    eventId: share.eventId,
    category: share.category,
    kind: share.kind,
    expiresAt: share.expiresAt
  };
};

/** Count the open, best effort. A failed counter must never cost a client their files. */
export const recordShareView = (id: string) => {
  prisma.artifactShare
    .update({ where: { id }, data: { viewCount: { increment: 1 }, lastViewedAt: new Date() } })
    .catch(() => {});
};

// ---------------------------------------------------------------------------
// Signing
// ---------------------------------------------------------------------------

/* An hour, which is the span the in-browser ZIP builder was written against
   (lib/zip-download.ts re-signs anything approaching 45 minutes old). Long
   enough for a client to work through a folder of decks, short enough that a
   URL pasted into a chat group stops working the same afternoon. */
const SIGN_SECONDS = 60 * 60;

/**
 * How long a signed URL may live: an hour, but never past the link itself.
 *
 * A URL that outlived its link would be a grant nobody can withdraw — the whole
 * reason these links are rows rather than HMACs. The floor of a minute is for
 * the last seconds of a link's life, where a zero or negative expiry would make
 * storage reject a URL we just minted.
 */
export const shareSignSeconds = (expiresAt: Date) => {
  const remaining = Math.floor((expiresAt.getTime() - Date.now()) / 1000);
  return Math.max(60, Math.min(SIGN_SECONDS, remaining));
};

export type SignMode = "download" | "view" | "zip";

/**
 * A signed GET for one shared artifact.
 *
 * download  attachment, under the name the uploader gave it. A cross-origin
 *           `<a download>` is ignored by browsers, so the disposition has to be
 *           signed into the URL.
 * view      inline, and ONLY for the types isInlineViewableType allows. An HTML
 *           or SVG file served inline would be script executing on the host that
 *           holds every event's files, and fileType is only ever the uploading
 *           browser's claim. Anything else asked for inline is handed over as an
 *           attachment instead of refused — the file is fine to give out, it
 *           just must not be RENDERED on the storage origin.
 * zip       an attachment too. lib/zip-download.ts reads the body with fetch()
 *           and writes the entry name itself, so the disposition is inert for
 *           the one consumer this mode was written for — which is exactly why
 *           it costs nothing to send it. Omitting it was a hole: `mode` is
 *           chosen by the CALLER of the fully anonymous sign endpoint, so
 *           asking for zip was a way to get a URL that pins Content-Type from
 *           the row with no disposition to stop the browser rendering it. A
 *           shared text/html brief or an SVG (ARTIFACT_KINDS files SVG under
 *           IMAGES, so it sits in an ordinary shared type folder) would then
 *           execute as a document on the origin that holds every event's files
 *           — the one thing the view allow-list exists to prevent.
 *
 * Content-Type is pinned from the row rather than taken from the object, for
 * the same reason the employee route pins it: an object stored as
 * application/octet-stream would download even in view mode.
 *
 * Returns null when the URL does not resolve to one of our buckets. No archive
 * handling, unlike the media signer: scripts/archive-event-media.sh moves only
 * the `uploads/` prefix, so an artifact is always hot.
 */
export const signArtifact = async (
  artifact: { fileUrl: string; fileName: string; fileType: string },
  mode: SignMode,
  expiresIn: number
): Promise<string | null> => {
  let resolved: ReturnType<typeof resolveForUrl> = null;
  try {
    resolved = resolveForUrl(artifact.fileUrl);
  } catch {
    /* resolveForUrl decodes the key and throws on a malformed %-escape. Stored
       keys cannot contain one, but one bad row must not fail a whole batch. */
    resolved = null;
  }
  if (!resolved) return null;

  /* The only way to get `inline`, in any mode. Every other URL this function
     mints carries an explicit attachment disposition — there is no mode that
     leaves the browser to decide from Content-Type alone. */
  const inline = mode === "view" && isInlineViewableType(artifact.fileType);

  try {
    return await getSignedUrl(
      resolved.profile.client,
      new GetObjectCommand({
        Bucket: resolved.profile.bucket,
        Key: resolved.key,
        ResponseContentType: normalizeFileType(artifact.fileType),
        ResponseContentDisposition: artifactContentDisposition(inline ? "inline" : "attachment", artifact.fileName)
      }),
      { expiresIn }
    );
  } catch {
    return null;
  }
};

/**
 * A signed inline URL to show a shared image in an `<img>`, or null.
 *
 * Artifacts have no generated derivatives (unlike Upload, which has thumb and
 * preview keys), so this is the original object. Only the inert raster types —
 * isInlineImageType excludes SVG precisely because it carries script — and only
 * inline, which is what makes it render rather than download.
 */
export const signArtifactThumb = async (
  artifact: { fileUrl: string; fileName: string; fileType: string },
  expiresIn: number
) => (isInlineImageType(artifact.fileType) ? signArtifact(artifact, "view", expiresIn) : null);
