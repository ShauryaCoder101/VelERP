import crypto from "crypto";

/* The only credential between the ERP and the Drive-import Worker.
 *
 * The four callbacks under /api/drive-imports/worker are reachable from the
 * internet and have no session behind them — the caller is a Cloudflare Worker,
 * not a browser — and between them they hand out destination object keys, mark
 * files as registered and create Upload rows. So the signature is not a
 * formality: it is the whole authorisation for those routes, and the same
 * scheme in the other direction is what stops a stranger filling the queue.
 *
 * Shape, both directions:
 *
 *   x-import-timestamp: <unix seconds>
 *   x-import-signature: hex(HMAC-SHA256(IMPORT_SHARED_SECRET,
 *                                       `${timestamp}.${rawBody}`))
 *
 * The timestamp is INSIDE the signed string rather than merely alongside it.
 * Signing the body alone would make every request replayable for ever — and
 * "replay the claim callback" means handing out a fresh destination key for a
 * file, which the ±300 s window reduces to a nuisance.
 *
 * Signed over the RAW body, never over a re-serialised object: JSON.stringify
 * of a parsed body reorders nothing today but is not guaranteed to produce the
 * same bytes, and a signature that only usually verifies is worse than none.
 * Every verifying route therefore reads request.text() and parses afterwards.
 *
 * Server-only: it reads a secret from the environment.
 */

const SIGNATURE_HEADER = "x-import-signature";
const TIMESTAMP_HEADER = "x-import-timestamp";

/** How far apart the two clocks may be. Vercel and Cloudflare are both NTP-synced;
 *  this is slack for a queued message sitting a few minutes before delivery. */
const MAX_SKEW_SECONDS = 300;

/** Null when the feature is not configured, so callers can answer 503 rather
 *  than signing with an empty secret — which would verify against itself and
 *  make the signature decorative. */
const secret = (): string | null => {
  const value = process.env.IMPORT_SHARED_SECRET;
  return value && value.length >= 16 ? value : null;
};

export const isImportSigningConfigured = () => secret() !== null;

const digest = (key: string, timestamp: string, rawBody: string) =>
  crypto.createHmac("sha256", key).update(`${timestamp}.${rawBody}`).digest("hex");

/**
 * The headers to send with an outbound call to the Worker, or null when there
 * is no secret to sign with.
 */
export const signImportRequest = (rawBody: string): Record<string, string> | null => {
  const key = secret();
  if (!key) return null;
  const timestamp = String(Math.floor(Date.now() / 1000));
  return {
    "content-type": "application/json",
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: digest(key, timestamp, rawBody)
  };
};

/* timingSafeEqual THROWS on a length mismatch rather than returning false, so
   the lengths are compared first — the same guard lib/upload-links.ts and
   lib/uploadReservation.ts use. Comparing hex strings as bytes is fine: both
   sides are the fixed 64 characters a SHA-256 digest produces, and a forged
   header of a different length is rejected by the length check, which leaks
   only its own length. */
const equal = (given: string, want: string) => {
  const a = Buffer.from(given);
  const b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

export type ImportAuthFailure = "unconfigured" | "missing" | "stale" | "bad-signature";

/**
 * Verify an inbound Worker callback. Returns null when it is good, or which
 * check failed — the caller turns every failure into the SAME 403 so nothing is
 * learned from which one it was, and logs the reason server-side.
 */
export const verifyImportRequest = (
  headers: Headers,
  rawBody: string,
  now: Date = new Date()
): ImportAuthFailure | null => {
  const key = secret();
  if (!key) return "unconfigured";

  const timestamp = headers.get(TIMESTAMP_HEADER);
  const signature = headers.get(SIGNATURE_HEADER);
  if (!timestamp || !signature) return "missing";

  /* Checked before the HMAC so a nonsense timestamp cannot be used to probe
     timing, and parsed strictly: "1e9" and " 123" are Number-coercible and
     would both sign differently from the string they came in as. */
  if (!/^\d{1,12}$/.test(timestamp)) return "stale";
  const skew = Math.abs(Math.floor(now.getTime() / 1000) - Number(timestamp));
  if (skew > MAX_SKEW_SECONDS) return "stale";

  return equal(signature, digest(key, timestamp, rawBody)) ? null : "bad-signature";
};
