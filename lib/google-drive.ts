import crypto from "crypto";

/* Reading Google Drive as the importer service account.
 *
 * This module only ever LISTS. The bytes are copied by the Cloudflare Worker,
 * Drive straight to R2, because a 50 GB folder cannot travel through a Vercel
 * function (or through the laptop that pasted the link). What the ERP needs
 * from Drive is the inventory: what is in this folder, what is each file
 * called, how big is it, and what has to be exported rather than downloaded.
 *
 * Scope is drive.readonly and there is no refresh token to lose, because the
 * credential is a service-account key (GOOGLE_SERVICE_ACCOUNT_B64) and the
 * access token is minted on demand from a self-signed JWT. The service account
 * has no Drive of its own, so a folder is only visible to it if somebody shared
 * it — either with the account's address or as "Anyone with the link".
 *
 * Server-only: it reads a private key from the environment and signs with it.
 */

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

/* Drive ids are base64url-ish and have been 28, 33 and 44 characters over the
   years, so the length is bounded rather than pinned. Anchored per capture so a
   path segment that merely CONTAINS an id-shaped run cannot match. */
const ID = "[A-Za-z0-9_-]{8,128}";

/* Every shape of link staff actually paste. Order matters only in that the
   folder patterns are tried first: /drive/folders/<id> is unambiguous, whereas
   /open?id=<id> is not (Drive serves both folders and files from it), and the
   kind below is a HINT for the dialog's wording — listTree re-reads the item's
   real mimeType and does the right thing either way. */
const FOLDER_PATTERNS = [
  // https://drive.google.com/drive/folders/<id>  and  /drive/u/0/folders/<id>
  new RegExp(`/drive/(?:u/\\d+/)?folders/(${ID})`),
  // https://drive.google.com/folderview?id=<id>
  new RegExp(`/folderview\\?(?:[^#]*&)?id=(${ID})`)
];

const FILE_PATTERNS = [
  // https://drive.google.com/file/d/<id>/view
  new RegExp(`/file/d/(${ID})`),
  // https://docs.google.com/{document,spreadsheets,presentation,drawings}/d/<id>/edit
  new RegExp(`/(?:document|spreadsheets|presentation|drawings)/d/(${ID})`),
  // https://drive.google.com/open?id=<id>  and  /uc?id=<id>&export=download
  new RegExp(`[?&]id=(${ID})`)
];

export type ParsedDriveUrl = {
  id: string;
  /** Present only when the link carried one; see RESOURCE_KEY_HEADER below. */
  resourceKey?: string;
  /** A hint for the UI's wording. listTree does not trust it. */
  kind: "folder" | "file";
};

/**
 * The Drive id a pasted link points at, or null if it is not a Drive link.
 *
 * Deliberately regex over the whole string rather than a URL parse of a
 * hostname whitelist: what is pasted is routinely wrapped (a Gmail redirect, a
 * WhatsApp preview) and the id is the only part that matters — nothing is
 * FETCHED from the pasted URL, it is only mined for an id that is then used
 * against googleapis.com. A string that yields no id is rejected, which is the
 * check that matters.
 */
export const parseDriveUrl = (url: unknown): ParsedDriveUrl | null => {
  if (typeof url !== "string") return null;
  const text = url.trim();
  if (!text || text.length > 2048) return null;
  /* The host has to appear with a boundary on BOTH sides. Checking only what
     precedes it would admit "drive.google.com.evil.test"; checking only what
     follows would admit "evildrive.google.com". The leading class allows "/"
     (after the scheme, and inside a redirect's ?q=), "." (a sub-domain) and the
     start of the string (a link pasted without its scheme). */
  if (!/(?:^|[/.@])(?:drive|docs)\.google\.com(?=[/:?#]|$)/.test(text)) return null;

  /* Drive spells it "resourcekey" in links and "resourceKey" in the API. Both
     accepted; the value is base64url-ish and short. */
  const rk = text.match(/[?&]resource[kK]ey=([A-Za-z0-9_-]{1,128})/);
  const resourceKey = rk ? rk[1] : undefined;

  for (const pattern of FOLDER_PATTERNS) {
    const match = text.match(pattern);
    if (match) return { id: match[1], resourceKey, kind: "folder" };
  }
  for (const pattern of FILE_PATTERNS) {
    const match = text.match(pattern);
    if (match) return { id: match[1], resourceKey, kind: "file" };
  }
  return null;
};

/**
 * The canonical https link for a parsed id — what gets STORED, never the pasted
 * string.
 *
 * parseDriveUrl is a boundary-checked substring match over whatever was pasted,
 * because a link routinely arrives wrapped in a Gmail or WhatsApp redirect. It
 * says nothing about the scheme, so
 * `javascript:alert(1)//drive.google.com/drive/folders/<id>` yields a perfectly
 * good id — and the pasted string used to be persisted verbatim and handed to
 * every employee's browser by GET /api/drive-imports. Nothing renders it as an
 * href today, which is the only reason that was latent rather than stored XSS on
 * the dashboard. Storing the canonical form removes the question: the id and the
 * resource key are the only parts that ever mattered, and both round-trip
 * through parseDriveUrl, which is how the claim callback reads the key back.
 */
export const canonicalDriveUrl = (link: ParsedDriveUrl): string => {
  const base =
    link.kind === "folder"
      ? `https://drive.google.com/drive/folders/${link.id}`
      : `https://drive.google.com/file/d/${link.id}/view`;
  return link.resourceKey ? `${base}?resourcekey=${link.resourceKey}` : base;
};

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

/* Google-native documents hold no bytes to download: Drive renders them on
   request. These four have a sensible Office/raster equivalent, so they are
   exported; a Form, a Site or an Apps Script has none and is skipped outright
   rather than copied as a broken 0-byte file.

   The extension is appended to the stored name, because a "Budget" that arrives
   as an xlsx and is called "Budget" is a file nobody can open by double-click. */
const EXPORTS: Record<string, { mimeType: string; extension: string }> = {
  "application/vnd.google-apps.document": {
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    extension: ".docx"
  },
  "application/vnd.google-apps.spreadsheet": {
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    extension: ".xlsx"
  },
  "application/vnd.google-apps.presentation": {
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    extension: ".pptx"
  },
  "application/vnd.google-apps.drawing": { mimeType: "image/png", extension: ".png" }
};

export const FOLDER_MIME = "application/vnd.google-apps.folder";
const SHORTCUT_MIME = "application/vnd.google-apps.shortcut";

/** The export format for a Google-native file, or null for an ordinary one. */
export const driveExportFor = (mimeType: string) => EXPORTS[mimeType] ?? null;

/**
 * The name to store a Drive file under: its own name, plus the export extension
 * when it is a Google-native document that does not already carry it.
 *
 * One function, called by the preview, the dedupe and the claim, because the
 * three have to agree: a name that differs by an extension between the dedupe
 * and the key builder means every Google Doc is re-imported on every run.
 */
export const driveFileName = (name: string, exportMimeType: string | null | undefined) => {
  const base = (name || "file").trim() || "file";
  if (!exportMimeType) return base;
  const format = Object.values(EXPORTS).find((e) => e.mimeType === exportMimeType);
  if (!format) return base;
  return base.toLowerCase().endsWith(format.extension) ? base : `${base}${format.extension}`;
};

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------

const SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";

/* Thrown for every Drive-side problem, carrying a message that is already fit
   to show an employee. The HTTP status is kept so the routes can tell "you need
   to share the folder" (the employee can fix it) from "Google is having a bad
   minute" (they should try again). */
export class DriveError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "DriveError";
    this.status = status;
  }
}

type ServiceAccount = { client_email: string; private_key: string; token_uri?: string };

let account: ServiceAccount | null | undefined;

const serviceAccount = (): ServiceAccount | null => {
  if (account !== undefined) return account;
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_B64;
  if (!raw) return (account = null);
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as ServiceAccount;
    if (!parsed?.client_email || !parsed?.private_key) return (account = null);
    /* Env vars routinely arrive with the newlines escaped (a .env file, a
       dashboard field that strips them), and a PEM without real newlines does
       not parse — one of the two most common ways this credential "mysteriously
       stops working". */
    parsed.private_key = parsed.private_key.replace(/\\n/g, "\n");
    return (account = parsed);
  } catch {
    return (account = null);
  }
};

/** Is the importer configured at all? Asked before anything is written. */
export const isDriveConfigured = () => serviceAccount() !== null;

/** The importer's address, for the "share it with …" message. */
export const importerEmail = () => serviceAccount()?.client_email ?? "the importer service account";

const base64url = (value: Buffer | string) =>
  (Buffer.isBuffer(value) ? value : Buffer.from(value)).toString("base64url");

/* Cached for the life of the isolate. Minted tokens last an hour and nothing
   here needs more than a few seconds of it, so the 5-minute margin means a
   token is never used across its own expiry — the failure that would otherwise
   show up as one 401 in a hundred listings. */
let cached: { token: string; expiresAt: number } | null = null;

export const getAccessToken = async (): Promise<string> => {
  const now = Date.now();
  if (cached && cached.expiresAt - 5 * 60_000 > now) return cached.token;

  const sa = serviceAccount();
  if (!sa) throw new DriveError("Google Drive import isn't configured on the server", 503);

  const tokenUri = sa.token_uri || DEFAULT_TOKEN_URI;
  const issued = Math.floor(now / 1000);
  const claims = {
    iss: sa.client_email,
    scope: SCOPE,
    aud: tokenUri,
    iat: issued,
    exp: issued + 3600
  };
  const signingInput = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64url(
    JSON.stringify(claims)
  )}`;

  let assertion: string;
  try {
    const signature = crypto.createSign("RSA-SHA256").update(signingInput).sign(sa.private_key);
    assertion = `${signingInput}.${base64url(signature)}`;
  } catch {
    /* A malformed PEM. Its own message, because it is a deployment mistake and
       not something retrying will fix. */
    throw new DriveError("The Drive importer's key is invalid — re-set GOOGLE_SERVICE_ACCOUNT_B64", 503);
  }

  const response = await driveFetch(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    }).toString()
  });

  if (!response.ok) {
    /* The body can contain the assertion back; only the error code is logged. */
    const code = await response
      .json()
      .then((b: any) => String(b?.error ?? response.status))
      .catch(() => String(response.status));
    console.error(`[drive] token request failed: ${code}`);
    throw new DriveError("Couldn't sign in to Google Drive. Please try again.", 502);
  }

  const body = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!body.access_token) throw new DriveError("Google Drive didn't return a token", 502);

  cached = {
    token: body.access_token,
    expiresAt: now + (typeof body.expires_in === "number" ? body.expires_in : 3600) * 1000
  };
  return cached.token;
};

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

const FETCH_TIMEOUT_MS = 20_000;

/* Every call out of here goes through one place so the timeout cannot be
   forgotten on one of them: a Drive call that hangs would otherwise burn the
   whole 60-second function budget and return nothing at all. */
const driveFetch = async (url: string, init: RequestInit): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
  } catch (error) {
    if ((error as Error)?.name === "AbortError") {
      throw new DriveError("Google Drive took too long to answer. Please try again.", 504);
    }
    throw new DriveError("Couldn't reach Google Drive. Please try again.", 502);
  } finally {
    clearTimeout(timer);
  }
};

/* A resource key is the second half of the credential for a file shared by link
   before Drive's 2021 security update: the id alone gets a 404. It travels in a
   header rather than a query parameter, one `<fileId>/<resourceKey>` pair per
   file — and the pair for the ROOT is what the whole walk is sent with, because
   that is the only key a pasted link carries and children inherit their access
   from it. */
const RESOURCE_KEY_HEADER = "X-Goog-Drive-Resource-Keys";

const authHeaders = async (root: { id: string; resourceKey?: string }) => {
  const headers: Record<string, string> = { authorization: `Bearer ${await getAccessToken()}` };
  if (root.resourceKey) headers[RESOURCE_KEY_HEADER] = `${root.id}/${root.resourceKey}`;
  return headers;
};

/* supportsAllDrives / includeItemsFromAllDrives on every call: without them a
   folder on a Shared Drive is invisible to the API even when the importer can
   see it in the UI, which is most of Velocity's folders. */
const SHARED_DRIVE_PARAMS = { supportsAllDrives: "true", includeItemsFromAllDrives: "true" };

/** One plain, employee-facing message per Drive failure mode. */
const driveFailure = async (response: Response, what: string): Promise<DriveError> => {
  const detail = await response
    .json()
    .then((b: any) => String(b?.error?.message ?? ""))
    .catch(() => "");
  console.error(`[drive] ${what} failed: ${response.status} ${detail.slice(0, 200)}`);

  if (response.status === 401) {
    /* The cached token is the likely culprit, so it is dropped: the retry mints
       a fresh one instead of replaying the same bad header. */
    cached = null;
    return new DriveError("Couldn't sign in to Google Drive. Please try again.", 502);
  }
  if (response.status === 403 || response.status === 404) {
    return new DriveError(
      `This folder isn't shared with the importer — set it to "Anyone with the link" or share it with ${importerEmail()}`,
      404
    );
  }
  if (response.status === 429 || response.status >= 500) {
    return new DriveError("Google Drive is busy right now. Please try again in a minute.", 503);
  }
  return new DriveError("Google Drive refused that request.", 502);
};

type DriveItem = {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
};

export type DriveTreeFile = {
  driveFileId: string;
  name: string;
  /** Folder path inside the pasted folder, "" at the top level. */
  relPath: string;
  mimeType: string;
  /** Set for Google-native documents, which are exported rather than downloaded. */
  exportMimeType: string | null;
  /** Bytes, or null for an export (Drive cannot size one in advance). */
  size: number | null;
};

/* The ceiling exists because the listing is held in memory, inserted as one row
   per file, and enqueued one queue message per file. 20,000 files is far beyond
   any real shoot folder; past it the employee is told to paste the sub-folders
   instead, which is a workable instruction, whereas a function that times out
   after four minutes is not. */
export const MAX_TREE_FILES = 20_000;

/* A separate, smaller ceiling on folders: a tree that is all folders and no
   files costs one API call each and would otherwise sit under the file cap for
   ever. */
const MAX_TREE_FOLDERS = 5_000;

const PAGE_SIZE = 1000;

const metadata = async (
  id: string,
  root: { id: string; resourceKey?: string }
): Promise<DriveItem> => {
  const params = new URLSearchParams({
    fields: "id,name,mimeType,size,trashed",
    ...SHARED_DRIVE_PARAMS
  });
  const response = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?${params}`,
    { method: "GET", headers: await authHeaders(root) }
  );
  if (!response.ok) throw await driveFailure(response, `files.get ${id}`);
  const item = (await response.json()) as DriveItem & { trashed?: boolean };
  if (item.trashed) throw new DriveError("That Drive item is in the trash.", 404);
  return item;
};

/**
 * Everything under a Drive folder, flattened, with each file's path inside it.
 *
 * Breadth-first with an explicit queue rather than recursion, so the folder
 * ceiling is enforceable and a 40-deep tree cannot blow the stack.
 *
 * SHORTCUTS ARE SKIPPED, not resolved. Resolving them is the tempting choice —
 * staff do leave shortcuts in delivery folders — but a shortcut can point at an
 * ancestor of the folder being walked, which turns the walk into an infinite
 * one, and at a file already in the tree, which would copy the same 8 GB video
 * to two keys and charge for both. Neither is worth the convenience, and the
 * failure mode of skipping is visible and harmless: a file the employee can see
 * in Drive does not arrive, and pasting its real folder imports it.
 *
 * A single file (the link pointed at a file, not a folder) comes back as a
 * one-file tree, which is what lets one code path serve both.
 */
export const listTree = async (
  id: string,
  resourceKey?: string
): Promise<{ name: string; kind: "folder" | "file"; files: DriveTreeFile[] }> => {
  const root = { id, resourceKey };
  const headers = await authHeaders(root);
  const rootItem = await metadata(id, root);

  if (rootItem.mimeType !== FOLDER_MIME) {
    const file = asTreeFile(rootItem, "");
    if (!file) {
      throw new DriveError(
        "That Google file can't be imported — only Docs, Sheets, Slides, Drawings and ordinary files can.",
        400
      );
    }
    return { name: rootItem.name, kind: "file", files: [file] };
  }

  const files: DriveTreeFile[] = [];
  /* Visited ids, not a depth counter: Drive lets one folder sit in two parents,
     so the same sub-tree can legitimately be reached twice and must be listed
     once. (Shortcut cycles are already excluded by skipping shortcuts; this
     covers the ordinary multi-parent case.) */
  const seen = new Set<string>([id]);
  const queue: { id: string; path: string }[] = [{ id, path: "" }];
  let foldersWalked = 0;

  while (queue.length) {
    const folder = queue.shift()!;
    foldersWalked += 1;
    if (foldersWalked > MAX_TREE_FOLDERS) {
      throw new DriveError(
        `That folder has more than ${MAX_TREE_FOLDERS.toLocaleString("en-IN")} sub-folders. Please import its sub-folders one at a time.`,
        400
      );
    }

    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q: `'${folder.id.replace(/'/g, "\\'")}' in parents and trashed = false`,
        fields: "nextPageToken,files(id,name,mimeType,size)",
        pageSize: String(PAGE_SIZE),
        /* Folders first, so a folder's own files keep a stable order between two
           listings of the same tree — which is what makes the preview's figures
           and the created import's figures comparable. */
        orderBy: "folder,name",
        ...SHARED_DRIVE_PARAMS
      });
      if (pageToken) params.set("pageToken", pageToken);

      const response = await driveFetch(`https://www.googleapis.com/drive/v3/files?${params}`, {
        method: "GET",
        headers
      });
      if (!response.ok) throw await driveFailure(response, "files.list");

      const page = (await response.json()) as { files?: DriveItem[]; nextPageToken?: string };
      for (const item of page.files ?? []) {
        if (item.mimeType === SHORTCUT_MIME) continue;
        if (item.mimeType === FOLDER_MIME) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          queue.push({ id: item.id, path: folder.path ? `${folder.path}/${item.name}` : item.name });
          continue;
        }
        const file = asTreeFile(item, folder.path);
        // null = a Google-native type with nothing to export (a Form, a Site).
        if (!file) continue;
        files.push(file);
        if (files.length > MAX_TREE_FILES) {
          throw new DriveError(
            `That folder holds more than ${MAX_TREE_FILES.toLocaleString("en-IN")} files. Please import its sub-folders one at a time.`,
            400
          );
        }
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
  }

  return { name: rootItem.name, kind: "folder", files };
};

const asTreeFile = (item: DriveItem, relPath: string): DriveTreeFile | null => {
  const exported = driveExportFor(item.mimeType);
  /* A google-apps type with no export format has no bytes anywhere — copying it
     would produce a 0-byte object with a plausible name, which is worse than
     not copying it. */
  if (!exported && item.mimeType.startsWith("application/vnd.google-apps.")) return null;

  /* Drive sends size as a decimal string and omits it for anything it renders.
     Parsed defensively: a non-numeric or out-of-range value becomes "unknown",
     which the Worker handles (it buffers the file) rather than trusting. */
  const size = exported ? null : safeSize(item.size);

  return {
    driveFileId: item.id,
    name: driveFileName(item.name, exported?.mimeType ?? null),
    relPath,
    mimeType: item.mimeType,
    exportMimeType: exported?.mimeType ?? null,
    size
  };
};

const safeSize = (value: string | undefined): number | null => {
  if (typeof value !== "string" || !/^\d{1,19}$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};
