import { permanent, retryable, type Env } from "./env";

/* Reading Google Drive as the importer service account, with WebCrypto.
 *
 * The ERP mints its own token with node:crypto (lib/google-drive.ts) for
 * LISTING. This Worker mints its own for DOWNLOADING, because that is the whole
 * point of the Worker existing: a 50 GB folder cannot travel through a Vercel
 * function, so the bytes go Drive -> R2 from here and the token has to be
 * available here.
 *
 * Scope is drive.readonly and there is no refresh token to lose: the credential
 * is a service-account key and the access token is a self-signed JWT exchanged
 * for one. The service account owns no Drive of its own, so a folder is visible
 * to it only because somebody shared it.
 */

const SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";

const TOKEN_TIMEOUT_MS = 20_000;

/* A media read is a 64 MiB body, and the signal covers the BODY as well as the
 * response headers — which is what it is for: a Drive read that stalls at 30 MB
 * would otherwise hold the invocation until the 15-minute wall clock killed it,
 * taking the whole leg's progress with it.
 *
 * 180 s for 64 MiB is a floor of ~370 KB/s. Drive sustains far more; this is
 * the "something is wrong, try again" line, not a performance target. It is
 * also the arithmetic that keeps a leg inside 15 minutes: parts stop being
 * STARTED at 10.5 minutes (src/copy.ts), so the last one cannot run past
 * 10.5 + 3 = 13.5, leaving room for the final progress call. */
const MEDIA_TIMEOUT_MS = 180_000;

type ServiceAccount = { client_email: string; private_key: string; token_uri?: string };

/* Parsed once per isolate. `undefined` = not looked at yet, `null` = the env var
   is missing or malformed, which is a deployment mistake and not retryable. */
let account: ServiceAccount | null | undefined;
let signingKey: CryptoKey | null = null;
let token: { value: string; expiresAt: number } | null = null;

const ENCODER = new TextEncoder();

const base64Bytes = (raw: string): Uint8Array => {
  /* Accepts standard and URL-safe base64, with or without padding and with the
     line breaks a `base64` command or a dashboard text box leaves behind. */
  const normalised = raw.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalised + "=".repeat((4 - (normalised.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

const base64url = (bytes: Uint8Array | string): string => {
  const data = typeof bytes === "string" ? ENCODER.encode(bytes) : bytes;
  let binary = "";
  for (let i = 0; i < data.length; i += 1) binary += String.fromCharCode(data[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const serviceAccount = (env: Env): ServiceAccount | null => {
  if (account !== undefined) return account;
  const raw = env.GOOGLE_SERVICE_ACCOUNT_B64;
  if (!raw) return (account = null);
  try {
    const parsed = JSON.parse(new TextDecoder().decode(base64Bytes(raw))) as ServiceAccount;
    if (!parsed?.client_email || !parsed?.private_key) return (account = null);
    /* Secrets routinely arrive with the PEM's newlines escaped, and a PEM
       without real newlines does not parse — one of the two usual ways this
       credential "mysteriously stops working". */
    parsed.private_key = parsed.private_key.replace(/\\n/g, "\n");
    return (account = parsed);
  } catch {
    return (account = null);
  }
};

const importSigningKey = async (pem: string): Promise<CryptoKey> => {
  if (signingKey) return signingKey;
  const body = pem
    .replace(/-----BEGIN [A-Z ]+-----/, "")
    .replace(/-----END [A-Z ]+-----/, "")
    .replace(/\s+/g, "");
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "pkcs8",
      base64Bytes(body),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"]
    );
  } catch {
    throw permanent("The Drive importer's key is invalid — re-set GOOGLE_SERVICE_ACCOUNT_B64");
  }
  signingKey = key;
  return key;
};

/**
 * A Drive access token, cached for the life of the isolate.
 *
 * Minted tokens last an hour; the 5-minute margin means one is never used
 * across its own expiry, which is the failure that otherwise shows up as one
 * 401 in a hundred parts. A single long file's 640 parts therefore cost one
 * token request, not 640.
 */
export const accessToken = async (env: Env): Promise<string> => {
  const now = Date.now();
  if (token && token.expiresAt - 5 * 60_000 > now) return token.value;

  const sa = serviceAccount(env);
  if (!sa) throw permanent("The Drive importer isn't configured on the Worker");

  const tokenUri = sa.token_uri || DEFAULT_TOKEN_URI;
  const issued = Math.floor(now / 1000);
  const signingInput = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: SCOPE,
      aud: tokenUri,
      iat: issued,
      exp: issued + 3600
    })
  )}`;

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    await importSigningKey(sa.private_key),
    ENCODER.encode(signingInput)
  );
  const assertion = `${signingInput}.${base64url(new Uint8Array(signature))}`;

  let response: Response;
  try {
    response = await fetch(tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion
      }).toString(),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS)
    });
  } catch (error) {
    throw retryable(
      `Couldn't reach Google to sign in (${error instanceof Error ? error.name : "Error"})`
    );
  }

  if (!response.ok) {
    /* The error body can echo the assertion back, so only the short error code
       is logged — never the body, and never the key. */
    const code = await response
      .json()
      .then((body) => String((body as { error?: unknown })?.error ?? response.status))
      .catch(() => String(response.status));
    console.error(`[drive-import] token request failed: ${code}`);
    /* invalid_grant means the key or the clock is wrong, not that Google is
       busy — retrying it six times achieves nothing. */
    if (code === "invalid_grant" || code === "invalid_client") {
      throw permanent("Google rejected the importer's key — re-set GOOGLE_SERVICE_ACCOUNT_B64");
    }
    throw retryable("Couldn't sign in to Google Drive. Please try again.");
  }

  const body = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!body.access_token) throw retryable("Google Drive didn't return a token");

  token = {
    value: body.access_token,
    expiresAt: now + (typeof body.expires_in === "number" ? body.expires_in : 3600) * 1000
  };
  return token.value;
};

// ---------------------------------------------------------------------------
// Reading bytes
// ---------------------------------------------------------------------------

/* A resource key is the second half of the credential for an item shared by
 * link before Drive's 2021 security update: the id alone gets a 404. It travels
 * as `<itemId>/<resourceKey>` pairs in this header.
 *
 * The key belongs to the item the link pointed at — the FOLDER for a folder
 * import, the file itself for a single file — and children inherit their access
 * from it, which is why the ERP sends that same pair for the whole walk
 * (lib/google-drive.ts). So the pair here is built from `driveId`, the pasted
 * item's id as the claim reports it, and falls back to the file's own id only
 * when an older Worker/ERP pair leaves it out. */
const RESOURCE_KEY_HEADER = "X-Goog-Drive-Resource-Keys";

export type DriveTarget = {
  driveFileId: string;
  /** The id the resource key belongs to; null means "use the file's own". */
  driveId: string | null;
  resourceKey: string | null;
};

const headersFor = async (env: Env, target: DriveTarget): Promise<Record<string, string>> => {
  const headers: Record<string, string> = { authorization: `Bearer ${await accessToken(env)}` };
  if (target.resourceKey) {
    headers[RESOURCE_KEY_HEADER] = `${target.driveId ?? target.driveFileId}/${target.resourceKey}`;
  }
  return headers;
};

/* Drive's own reasons for a 403, split by what the employee can do about it.
   A rate limit is the queue's problem and clears on its own; a permission
   problem needs somebody to share the folder, and retrying it six times just
   delays telling them so. */
const RETRYABLE_REASONS = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "sharingRateLimitExceeded",
  "dailyLimitExceeded",
  "quotaExceeded",
  "backendError",
  "internalError"
]);

const reasonFrom = (detail: string): string => {
  try {
    const body = JSON.parse(detail) as {
      error?: { errors?: { reason?: unknown }[]; status?: unknown; message?: unknown };
    };
    const reason = body.error?.errors?.[0]?.reason;
    if (typeof reason === "string") return reason;
    return typeof body.error?.status === "string" ? body.error.status : "";
  } catch {
    return "";
  }
};

const driveFailure = async (response: Response, what: string) => {
  const detail = (await response.text().catch(() => "")).slice(0, 500);
  const reason = reasonFrom(detail);
  console.error(`[drive-import] ${what} failed: ${response.status} ${reason}`);

  if (response.status === 401) {
    /* The cached token is the likely culprit, so it is dropped: the retry mints
       a fresh one instead of replaying the same bad header. */
    token = null;
    return retryable("Google Drive rejected the importer's token. Retrying.");
  }
  if (response.status === 429 || response.status >= 500) {
    return retryable("Google Drive is busy right now. Retrying shortly.");
  }
  if (response.status === 403) {
    if (RETRYABLE_REASONS.has(reason)) {
      return retryable("Google Drive is rate-limiting the importer. Retrying shortly.");
    }
    if (reason === "cannotDownloadAbusiveFile") {
      return permanent("Google Drive has flagged this file and won't let the importer download it");
    }
    return permanent(
      "Google Drive won't let the importer read this file — re-share the folder with the importer"
    );
  }
  if (response.status === 404) {
    return permanent("This file is no longer in Google Drive, or the importer can't see it");
  }
  if (response.status === 416) {
    /* We asked for a range past the end: Drive's size and the real file no
       longer agree, which means the file changed after it was listed. */
    return permanent("This file changed in Google Drive after it was listed — import it again");
  }
  return permanent(`Google Drive refused that request (${response.status})`);
};

const mediaUrl = (driveFileId: string) => {
  const params = new URLSearchParams({ alt: "media", supportsAllDrives: "true" });
  return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?${params}`;
};

/**
 * The file's bytes, optionally one range of them.
 *
 * `range` is what makes a 40 GB video possible: each 64 MiB part is its own
 * request, so a part that fails costs one part rather than the file, and a leg
 * that runs out of wall time leaves the parts it finished in R2.
 */
export const readMedia = async (
  env: Env,
  target: DriveTarget,
  range?: { offset: number; length: number }
): Promise<Response> => {
  const headers = await headersFor(env, target);
  if (range) headers.range = `bytes=${range.offset}-${range.offset + range.length - 1}`;

  let response: Response;
  try {
    response = await fetch(mediaUrl(target.driveFileId), {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS)
    });
  } catch (error) {
    throw retryable(
      `Google Drive stopped sending this file (${error instanceof Error ? error.name : "Error"})`
    );
  }

  if (!response.ok) throw await driveFailure(response, `files.get ${target.driveFileId}`);
  if (!response.body) throw retryable("Google Drive sent an empty response");
  return response;
};

/**
 * A Google-native document, rendered to Office/PNG.
 *
 * There are no bytes to range over — Drive renders the export on request and
 * reports no length — so the caller buffers it. Drive caps files.export at
 * 10 MB, which is why buffering is safe here and nowhere else.
 */
export const readExport = async (
  env: Env,
  target: DriveTarget,
  exportMimeType: string
): Promise<Response> => {
  const params = new URLSearchParams({ mimeType: exportMimeType });
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
    target.driveFileId
  )}/export?${params}`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: await headersFor(env, target),
      signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS)
    });
  } catch (error) {
    throw retryable(
      `Google Drive stopped exporting this file (${error instanceof Error ? error.name : "Error"})`
    );
  }

  if (!response.ok) {
    /* Drive answers 403 exportSizeLimitExceeded for a document too big to
       render. Nothing retries into success, and the employee needs to be told
       to download it by hand. */
    if (response.status === 403) {
      const detail = (await response.text().catch(() => "")).slice(0, 500);
      if (reasonFrom(detail) === "exportSizeLimitExceeded") {
        throw permanent("This Google file is too large for Drive to export (over 10 MB)");
      }
      console.error(`[drive-import] files.export ${target.driveFileId} failed: 403`);
      throw permanent(
        "Google Drive won't let the importer read this file — re-share the folder with the importer"
      );
    }
    throw await driveFailure(response, `files.export ${target.driveFileId}`);
  }
  if (!response.body) throw retryable("Google Drive sent an empty export");
  return response;
};
