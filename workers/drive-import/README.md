# velocity-drive-import

The Cloudflare Worker half of the Google Drive import.

Staff paste a Google Drive folder (or file) link into an event's **Media**
section or an **Event Artifacts** category. The ERP lists the folder, works out
what the event already has, and creates one `DriveImportItem` row per file to
copy. This Worker then copies each file **Google Drive → R2 directly**: nothing
travels through the laptop that pasted the link, and the copy keeps running with
the tab closed. Typical folders are 50 GB with multi-gigabyte videos in them,
which is the only reason the Worker exists — a Vercel function cannot hold one
of those for long enough.

## What it does

Two entry points and nothing else.

**`POST /enqueue`** — called by the ERP, HMAC-signed. Body `{ itemIds: [...] }`
(the ERP batches at 100). Each id becomes one queue message. Any other path or
method is a 404.

**The `drive-import` queue consumer** — one file per message:

1. `POST /api/drive-imports/worker/claim` → the ERP answers `skip` (cancelled,
   already finished, event deleted) or `copy` with the file, its size, **the
   destination R2 key** and any multipart resume state.
2. Copy the bytes:
   - **Google Docs / Sheets / Slides / Drawings** have no bytes to download —
     Drive renders them on request and reports no length — so they are exported
     to docx/xlsx/pptx/png and buffered. Drive caps `files.export` at 10 MB,
     which is why buffering is safe here and nowhere else.
   - **Files up to 100 MB** stream straight into one `MEDIA.put()`.
   - **Everything larger** goes through R2 multipart: uniform 64 MiB parts
     fetched from Drive with `Range`, each one uploaded and then recorded on the
     ERP row. New parts stop being started at 10.5 minutes of wall time and the
     Worker sends itself a fresh message, so the next invocation resumes from the
     parts already in R2 instead of starting a 40 GB video again.
3. `POST .../progress` after every part — this is both the resume record and
   what moves the byte bar in the progress panel. Its answer is also the only
   way a **cancel** reaches a running consumer: the Worker aborts the multipart
   upload and drops the message.
4. `POST .../done` → the ERP registers the object as an `Upload` (media, plus
   the thumb/preview derivatives) or an `EventArtifact` (artifacts).
5. On failure, `POST .../fail`. Not-final puts the item back to PENDING and the
   queue retries with backoff; the last of the 7 deliveries is reported as
   `final`, so the file appears under **Retry failed** in the panel with its
   reason rather than vanishing into the dead-letter queue.

### The one rule it is built around

The Worker holds an R2 binding over `velocity-event-media`, the bucket that
holds every event's media. **It writes only the key the ERP returns from
`claim`, and it never computes one.** The ERP mints that key with a millisecond
and a nonce, so it names an object that does not yet exist — a compromised or
buggy Worker can therefore overwrite nothing. There is no other R2 access in
the code.

### Authentication

Both directions use the same HMAC scheme as `lib/import-signing.ts`:

```
x-import-timestamp: <unix seconds>
x-import-signature: hex(HMAC-SHA256(IMPORT_SHARED_SECRET, `${timestamp}.${rawBody}`))
```

The timestamp is inside the signed string (±300 s accepted), and the signature
always covers the raw body bytes. `/enqueue` answers one identical 403 for every
authentication failure.

## One-time setup

Run from this folder (`workers/drive-import`).

```sh
npm install
npx wrangler login

# The queue and its dead-letter queue (both names are in wrangler.toml).
npx wrangler queues create drive-import
npx wrangler queues create drive-import-dlq

# Secrets. Neither is ever written to a file in the repo.
#   GOOGLE_SERVICE_ACCOUNT_B64 — base64 of the importer service-account JSON key
#     (erp-drive-importer@velocity-erp-516307.iam.gserviceaccount.com, scope
#     drive.readonly). The SAME value as the ERP's.
#   IMPORT_SHARED_SECRET — any random string of 32+ characters. Must be
#     byte-for-byte the same as the ERP's, or every callback is a 403.
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_B64
npx wrangler secret put IMPORT_SHARED_SECRET

npx wrangler deploy
```

`wrangler deploy` prints the Worker's URL. Put it in the ERP's environment
(Vercel → Settings → Environment Variables, Production **and** Preview if
preview deployments should import):

| ERP variable | Value |
| --- | --- |
| `IMPORT_WORKER_URL` | the deployed Worker URL, e.g. `https://velocity-drive-import.<account>.workers.dev` |
| `IMPORT_SHARED_SECRET` | the same secret as above |
| `GOOGLE_SERVICE_ACCOUNT_B64` | the same key as above (the ERP uses it to *list* folders) |

Until `IMPORT_WORKER_URL` is set the ERP answers 503 *"Google Drive import isn't
switched on yet"* and writes nothing, so the order of these two deploys does not
matter.

Finally, the folders staff paste have to be visible to the importer: set them to
**Anyone with the link** or share them with
`erp-drive-importer@velocity-erp-516307.iam.gserviceaccount.com`. Shared Drives
work (`supportsAllDrives` is set on every call).

## Logs

```sh
npx wrangler tail                        # live
npx wrangler tail --format pretty         # easier to read
npx wrangler tail --status error          # failures only
```

Every line is prefixed `[drive-import]` and carries the item id, the leg and the
attempt number. Tokens, signatures and secrets are never logged.

The Cloudflare dashboard also shows the queue's backlog and the dead-letter
queue, which is where a message ends up if even the `fail` callback could not be
delivered. The ERP's daily cron re-queues any item left in `COPYING` for more
than 45 minutes, so an ERP that was unreachable delays files rather than losing
them.

## Changing the code

```sh
npm run typecheck   # tsc --noEmit, against @cloudflare/workers-types
npm run dry-run     # wrangler deploy --dry-run: proves it bundles
```

The root `tsconfig.json` excludes `workers/`: this folder is a separate build
with the Workers runtime's globals (`R2Bucket`, `Queue`, `FixedLengthStream`)
rather than the DOM's, and the Next app never imports it.

### Things that are easy to get wrong

- **Part size is per-file, not global.** A resumed copy uses the `partSize` the
  ERP recorded, never this Worker's current `PART_SIZE`. R2 requires every part
  but the last to be the same length, so changing the constant must not strand
  files that are already half copied.
- **The upload id is recorded before the first part.** An isolate that dies
  mid-part with no upload id on the row leaves a multipart upload nothing can
  resume and nothing can abort.
- **A planned pause is not a retry.** It sends a fresh message (`leg + 1`,
  capped at 400) instead of `message.retry()`, which would spend one of the six
  retries a real failure needs.
- **`complete()` is idempotent-ish by hand.** `done` is a network call made
  after the upload has already completed, so a lost response means the message
  is delivered again against an upload id that no longer exists. A failed
  `complete()` therefore asks R2 whether the object is already there.
- **Drive 403s are split by reason.** `rateLimitExceeded` and friends are
  retried with backoff; a permission 403 and any 404 are reported as final, so
  an unshared folder tells somebody within seconds instead of after six
  attempts.

### Known limitation: resource keys inside folders

A pre-2021 link-shared item needs its resource key as well as its id
(`X-Goog-Drive-Resource-Keys: <id>/<key>`). The ERP recovers the key from the
pasted URL, so the pair is exact when an employee pasted a single **file** link,
and a best effort when they pasted a resource-keyed **folder** — the correct
pair would then be the folder's id and key, and the `claim` answer does not
carry the folder's id. Drive ignores a pair it does not recognise, so the cost
is a per-file 404 with a visible reason on a rare kind of link. Fixing it
properly means adding `driveId` to the ERP's `claim` response and pairing that
with the resource key here.
