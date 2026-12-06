import { asCopyError, permanent, type Env, type ImportMessage } from "./env";
import { claimItem, reportFailure } from "./erp";
import { pauseDeadline, runCopy } from "./copy";
import { verifySignature } from "./signing";

/* velocity-drive-import — the half of the Google Drive import that moves bytes.
 *
 * Staff paste a Drive folder link into an event's Media section or an Event
 * Artifacts category. The ERP lists the folder, decides what is new, and tells
 * this Worker which item rows to copy. Each file then goes Google Drive -> R2
 * from here: nothing travels through the laptop that pasted the link, and the
 * copy keeps running with the tab closed. Typical folders are 50 GB with
 * multi-gigabyte videos in them, which is the only reason this Worker exists —
 * a Vercel function cannot hold one of those for long enough.
 *
 * Two entry points and nothing else:
 *
 *   POST /enqueue   HMAC-signed, from the ERP. Fans item ids out into messages.
 *   queue consumer  one file per message: claim it, copy it, report it.
 *
 * It holds an R2 binding over the bucket that holds every event's media, so the
 * rule it is built around is: it writes ONLY the key the ERP returns from
 * claim, and it never computes one.
 */

/* `max_retries = 6` in wrangler.toml, and Message.attempts counts from 1, so
   the seventh delivery is the last one before the dead-letter queue. The Worker
   reports that one to the ERP as `final` — otherwise a file would vanish into
   the DLQ with the panel still claiming it was pending. */
const MAX_DELIVERIES = 7;

/* A long file re-enqueues itself rather than spending a retry (see env.ts), so
   something has to bound the loop. 400 legs x ~10 minutes of copying is far
   more than any real file needs; reaching it means a bug, and a bug should fail
   the file loudly instead of billing for ever. */
const MAX_LEGS = 400;

/* The ERP batches at 100 ids, which is also sendBatch's ceiling. */
const ENQUEUE_MAX = 100;

const BODY_MAX_BYTES = 64 * 1024;

// ---------------------------------------------------------------------------
// POST /enqueue
// ---------------------------------------------------------------------------

const handleFetch = async (request: Request, env: Env): Promise<Response> => {
  const url = new URL(request.url);
  /* Nothing else is addressable. This Worker has an R2 binding and a Drive
     credential; every byte of its public surface is one route behind an HMAC. */
  if (request.method !== "POST" || url.pathname !== "/enqueue") {
    return new Response("Not found", { status: 404 });
  }

  if (!env.IMPORT_SHARED_SECRET || env.IMPORT_SHARED_SECRET.length < 16) {
    console.error("[drive-import] IMPORT_SHARED_SECRET isn't set");
    return Response.json({ error: "Not configured" }, { status: 503 });
  }

  const raw = await request.text().catch(() => null);
  if (raw === null || raw.length > BODY_MAX_BYTES) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  /* One answer for every authentication failure — a bad signature, a missing
     header, a stale timestamp. A caller learns nothing about which. */
  if (!(await verifySignature(env.IMPORT_SHARED_SECRET, request.headers, raw))) {
    console.error("[drive-import] enqueue rejected: signature");
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  let itemIds: string[];
  try {
    const body = JSON.parse(raw) as { itemIds?: unknown };
    if (!Array.isArray(body.itemIds)) throw new Error("itemIds");
    itemIds = body.itemIds.filter(
      (id): id is string => typeof id === "string" && id.length > 0 && id.length <= 64
    );
    if (!itemIds.length || itemIds.length !== body.itemIds.length) throw new Error("itemIds");
  } catch {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }

  for (let at = 0; at < itemIds.length; at += ENQUEUE_MAX) {
    const batch = itemIds.slice(at, at + ENQUEUE_MAX);
    await env.IMPORT_QUEUE.sendBatch(batch.map((itemId) => ({ body: { itemId, leg: 1 } })));
  }

  return Response.json({ ok: true, queued: itemIds.length });
};

// ---------------------------------------------------------------------------
// The queue consumer
// ---------------------------------------------------------------------------

/* Backoff between deliveries of the same message, in seconds. Drive's rate
   limits are per-user and clear in well under a minute; the long tail is for a
   bucket or an ERP that is actually down. */
const BACKOFF_SECONDS = [15, 30, 60, 120, 300, 600];

const backoffFor = (attempts: number) =>
  BACKOFF_SECONDS[Math.min(attempts, BACKOFF_SECONDS.length) - 1] ?? 600;

const handleMessage = async (message: Message<ImportMessage>, env: Env): Promise<void> => {
  const startedAt = Date.now();
  const body = message.body as Partial<ImportMessage> | null;
  const itemId = typeof body?.itemId === "string" && body.itemId ? body.itemId : null;

  /* Not retryable and not reportable: there is no item to report against. */
  if (!itemId) {
    console.error("[drive-import] dropping a message with no itemId");
    message.ack();
    return;
  }

  const leg =
    typeof body?.leg === "number" && Number.isSafeInteger(body.leg) && body.leg > 0 ? body.leg : 1;

  try {
    const claim = await claimItem(env, itemId);
    /* Cancelled, already finished, or an item whose event has been deleted.
       All three mean: stop, and drop the message rather than retrying. */
    if (claim.action === "skip") {
      message.ack();
      return;
    }

    const outcome = await runCopy({
      env,
      itemId,
      claim,
      deadline: pauseDeadline(startedAt),
      lastDelivery: message.attempts >= MAX_DELIVERIES
    });

    if (outcome === "paused") {
      if (leg >= MAX_LEGS) {
        throw permanent("This file needed too many passes to copy — import it on its own");
      }
      /* A fresh message, NOT message.retry(): a planned pause must not spend
         one of the six retries a genuine failure needs. The next leg resumes
         from the parts the ERP recorded. */
      await env.IMPORT_QUEUE.send({ itemId, leg: leg + 1 });
    }

    message.ack();
  } catch (error) {
    const failure = asCopyError(error);
    const final = !failure.retryable || message.attempts >= MAX_DELIVERIES;
    console.error(
      `[drive-import] item ${itemId} leg ${leg} attempt ${message.attempts} ${
        final ? "failed" : "will retry"
      }: ${failure.message}`
    );

    /* Reported best-effort. If the ERP cannot be reached the item stays COPYING
       and the ERP's daily cron re-queues anything that has not moved for 45
       minutes, so an unreachable ERP delays a file rather than losing it. */
    try {
      await reportFailure(env, itemId, failure.message, final);
    } catch (reportError) {
      console.error(
        `[drive-import] item ${itemId}: couldn't report the failure: ${
          reportError instanceof Error ? reportError.message : String(reportError)
        }`
      );
    }

    if (final) message.ack();
    else message.retry({ delaySeconds: backoffFor(message.attempts) });
  }
};

/* max_batch_size is 1, so this loop runs once — but it is written to be correct
   for more, and SEQUENTIALLY: two 64 MiB streams inside one invocation would
   share its memory and its wall clock. Concurrency belongs to
   max_concurrency, where the queue can schedule it across isolates. */
const handleQueue = async (batch: MessageBatch<ImportMessage>, env: Env): Promise<void> => {
  for (const message of batch.messages) {
    await handleMessage(message, env);
  }
};

export default {
  fetch: handleFetch,
  queue: handleQueue
} satisfies ExportedHandler<Env, ImportMessage>;
