/* The only credential between the ERP and this Worker — the same scheme in both
 * directions as lib/import-signing.ts on the ERP side:
 *
 *   x-import-timestamp: <unix seconds>
 *   x-import-signature: hex(HMAC-SHA256(IMPORT_SHARED_SECRET,
 *                                       `${timestamp}.${rawBody}`))
 *
 * The timestamp is INSIDE the signed string, not merely alongside it: signing
 * the body alone would make every request replayable for ever, and "replay the
 * enqueue call" means filling the queue with somebody else's item ids.
 *
 * Always over the RAW body bytes, never a re-serialised object — which is why
 * the outbound helper returns the string it signed and the inbound one is given
 * `await request.text()`.
 */

const SIGNATURE_HEADER = "x-import-signature";
const TIMESTAMP_HEADER = "x-import-timestamp";

/** Matches the ERP's window. Slack for a queued message, not for a replay. */
const MAX_SKEW_SECONDS = 300;

const ENCODER = new TextEncoder();

/* Importing a CryptoKey is the expensive half of an HMAC, and this Worker signs
   once per claim, once per 64 MiB part and once per finished file. Cached for
   the life of the isolate, keyed on the secret so a rotated secret cannot keep
   signing with the old one. */
let cachedKey: { secret: string; key: CryptoKey } | null = null;

const hmacKey = async (secret: string): Promise<CryptoKey> => {
  if (cachedKey && cachedKey.secret === secret) return cachedKey.key;
  const key = await crypto.subtle.importKey(
    "raw",
    ENCODER.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
  cachedKey = { secret, key };
  return key;
};

const toHex = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i]!.toString(16).padStart(2, "0");
  return out;
};

/** A 32-byte SHA-256 digest from its hex spelling, or null if it is not one. */
const fromHex = (value: string): Uint8Array | null => {
  if (!/^[0-9a-fA-F]{64}$/.test(value)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
};

/** The headers for an outbound call to the ERP. */
export const signHeaders = async (
  secret: string,
  rawBody: string
): Promise<Record<string, string>> => {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret),
    ENCODER.encode(`${timestamp}.${rawBody}`)
  );
  return {
    "content-type": "application/json",
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: toHex(signature)
  };
};

/**
 * Is this inbound /enqueue request really from the ERP?
 *
 * crypto.subtle.verify rather than a string comparison: it is constant-time, so
 * a caller cannot learn the expected digest a byte at a time by timing.
 */
export const verifySignature = async (
  secret: string,
  headers: Headers,
  rawBody: string
): Promise<boolean> => {
  const timestamp = headers.get(TIMESTAMP_HEADER);
  const signature = headers.get(SIGNATURE_HEADER);
  if (!timestamp || !signature) return false;

  /* Checked before the HMAC, and parsed strictly: " 123" and "1e9" are both
     Number-coercible and both sign differently from the string they arrived
     as, so a lenient parse here would be a signature that does not cover the
     timestamp it validated. */
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > MAX_SKEW_SECONDS) return false;

  const given = fromHex(signature);
  if (!given) return false;

  return crypto.subtle.verify(
    "HMAC",
    await hmacKey(secret),
    given,
    ENCODER.encode(`${timestamp}.${rawBody}`)
  );
};
