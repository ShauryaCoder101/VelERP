"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  uploadFile,
  MULTIPART_THRESHOLD,
  isCancellation,
  waitUnlessCancelled
} from "../../lib/upload-client";
import {
  ARTIFACT_CATEGORY_LIST,
  isInlineImageType,
  isInlineViewableType,
  type ArtifactCategoryKey
} from "../../lib/event-artifacts";
import {
  ARTIFACT_KIND_LABELS,
  ARTIFACT_KIND_LIST,
  kindForFile,
  type ArtifactKindKey
} from "../../lib/artifact-kinds";
import { readDataTransfer, readFileInput, markAsDirectoryInput, type DroppedFile } from "../../lib/file-drop";
import TypedConfirmDialog from "./TypedConfirmDialog";
import DriveImportDialog from "./DriveImportDialog";
import DriveImportProgress from "./DriveImportProgress";
import "./event-artifacts.css";

/* The working documents of an event — decks, flows, creatives, layouts, customer
 * data — as opposed to its media. Every employee sees and uploads; deletion is
 * confined to your own files, with the Managing Director able to delete anything.
 *
 * The server decides all of that: `canDelete` arrives per artifact and the
 * DELETE re-checks it, so this component never reasons about roles. It also
 * never touches the media endpoints — artifacts live in their own table under
 * their own key prefix (lib/event-artifacts.ts), which is what keeps a pitch
 * deck out of a client's gallery.
 *
 * Two things sit on top of that list, and both exist so nobody has to file
 * anything by hand:
 *
 *   The SORTER. A whole folder can be dropped on a category and every file in it
 *   is classified by type (lib/artifact-kinds.ts) into a type folder inside that
 *   category. The classification shown here is a PREVIEW: the stored kind is
 *   computed again on the server from the values it stores, because a link can be
 *   scoped to a type folder and a kind chosen by the uploader would let a file be
 *   filed out of the folder that link covers.
 *
 *   CLIENT LINKS. A link shares one category, or one type folder inside it, and
 *   Customer Data is never shareable — that refusal is enforced by the API and by
 *   a CHECK on the table; what this file does is not offer the button.
 */

type Artifact = {
  id: string;
  category: ArtifactCategoryKey;
  /** The type folder the server filed this under. */
  kind: ArtifactKindKey;
  /** The folder it sat in inside a dropped folder, or null for a loose file. */
  sourcePath: string | null;
  fileName: string;
  fileType: string;
  size: number | null;
  uploadedBy: { id: string; name: string };
  createdAt: string;
  canDelete: boolean;
};

type Category = { key: ArtifactCategoryKey; label: string };
type Kind = { key: ArtifactKindKey; label: string };

/** What a client link covers: a whole category, or one type folder in it. */
type ShareScope = { category: ArtifactCategoryKey; kind: ArtifactKindKey | null };

/* One open link, exactly as /api/artifact-shares returns it. The labels and the
   file count come from the server so this component never has to recompute what
   a link covers — the link's scope is a fact about the row, not about whatever
   category tab happens to be open here. */
type ShareRow = {
  id: string;
  token: string;
  eventId: string;
  category: ArtifactCategoryKey;
  categoryLabel: string;
  kind: ArtifactKindKey | null;
  kindLabel: string | null;
  fileCount: number;
  expiresAt: string;
  viewCount: number;
  lastViewedAt: string | null;
  createdAt: string;
  creator: { name: string };
};

type ItemStatus = "queued" | "uploading" | "done" | "error";

/* The bytes are in storage and only the row is missing, so what is left to do is
   ONE POST. Held on the item so pressing Upload again re-runs that POST with
   this exact body instead of starting the file over — see the comment on
   registerArtifact. */
type Pending = { fileUrl: string; fileType: string };

type Item = {
  id: string;
  file: File;
  /* Pinned when the file is picked, not read off the active tab at upload time:
     switching tabs mid-batch must not file the rest under another category. */
  category: ArtifactCategoryKey;
  /** Where the sorter will put it. A preview — the server decides the stored
   *  kind from the name and type it stores. */
  kind: ArtifactKindKey;
  /** Its folder inside the dropped folder, kept so the client page can show the
   *  files in the shape they were delivered in. Null for a loose file. */
  sourcePath: string | null;
  status: ItemStatus;
  pct: number;
  error?: string;
  /** Set only when the upload landed and the registration did not. */
  pending?: Pending;
};

/* ONE file in flight at a time, and the overall bar is why.
 *
 * The sorter turns this uploader from "a few decks" into "someone dropped a
 * 300-file delivery folder", and in that batch what the employee needs to know
 * is how far the BATCH is — a number that only means anything if the files
 * finish in order rather than three at a time. It also keeps a folder drop from
 * opening three multipart sessions and three presign calls at once against an
 * event that may be being uploaded to from another desk. Per-file progress is
 * unchanged; the batch is simply not raced. */
const UPLOAD_CONCURRENCY = 1;

/* Registration gets retries of its OWN, before the file-level ones, for the
   reason lib/media-upload.ts spells out at length: by this point the bytes are
   already in storage, so answering a failure by starting the file again uploads
   a 2 GB deck a second time under a second key and leaves the first object with
   no row — and nothing in this system can ever reclaim it (there is no
   ListObjectsV2 anywhere, UploadCharge rows are a photographer-quota mechanism
   employees never get, and the multipart janitor only aborts OPEN sessions).
   Retrying just the POST costs one request and cannot double-register: the route
   is idempotent on (eventId, fileUrl) and hands back the row it already has.

   Four goes, matching registerUpload's REGISTER_ATTEMPTS, because this endpoint
   answers 503 whenever the HEAD on storage fails for any reason other than a
   404 — which is every artifact while R2 is returning NotEntitled. */
const REGISTER_ATTEMPTS = 4;
const REGISTER_BACKOFF_MS = [1_000, 4_000, 10_000];

/* Statuses worth asking again: no answer at all, a timeout, a throttle, or any
   5xx. Everything else is a decision about this request that will be made
   identically next time. By STATUS, never by matching the server's prose. */
const retryableRegisterStatus = (status: number) =>
  status === 0 || status === 408 || status === 429 || status >= 500;

/**
 * The outstanding registration a failed upload left behind, or null when the
 * bytes themselves are no good and the file has to be sent again.
 *
 * 422 is the route saying storage does not have the object (a HEAD 404) and 409
 * that the row was deleted under us — in both cases there is nothing in storage
 * to record, so the pending registration is dropped and a retry re-uploads.
 */
class RegisterFailed extends Error {
  readonly pending: Pending | null;

  constructor(message: string, pending: Pending | null) {
    super(message);
    this.name = "RegisterFailed";
    this.pending = pending;
  }
}

/* A thumbnail costs one signed-URL round trip per file, so it is only worth it
   where the picture IS the content. Decks and spreadsheets get their type chip. */
const THUMBNAIL_CATEGORIES: readonly ArtifactCategoryKey[] = ["CREATIVES", "LAYOUTS", "OTHER"];

/** The expiry windows a client link may be created with. Same ladder as the
 *  media links, so there is one habit rather than two. */
const SHARE_DAYS = [2, 5, 7, 14, 21, 30] as const;

const formatBytes = (n: number | null) => {
  if (n === null) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

const fmtDate = (iso: string) => {
  try {
    return new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  } catch {
    return iso;
  }
};

const daysUntil = (iso: string) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000));

const contentTypeOf = (file: File) => file.type || "application/octet-stream";

/* Which types get a View button and which get a thumbnail is the SERVER's
   allow-list (lib/event-artifacts.ts), not a second opinion formed here: the
   URL endpoint signs `inline` for those types and an attachment for everything
   else, so asking the same question keeps the button from opening a tab that
   immediately saves a file — and keeps an <img> from pointing at a URL that was
   signed as a download. */

/* The chip on the left of each row. Taken from the file name rather than the
   MIME type: "application/vnd.openxmlformats-…presentationml.presentation" says
   nothing at a glance, "PPTX" does. */
const extensionOf = (fileName: string) => {
  const dot = fileName.lastIndexOf(".");
  const ext = dot > 0 && dot < fileName.length - 1 ? fileName.slice(dot + 1) : "";
  return (ext || "file").slice(0, 4).toUpperCase();
};

/* The server's message is the useful one ("You can only delete files you
   uploaded"), so every failure path reads it before falling back. */
const messageFrom = async (res: Response, fallback: string) => {
  const said = await res.json().catch(() => null);
  return typeof said?.error === "string" && said.error ? said.error : fallback;
};

/* "Already here" is (category, name, size) and nothing cleverer.
 *
 * A dropped folder is routinely dropped twice — the courier re-sends it, someone
 * else has already done it, a batch half-failed — and re-uploading 40 GB to
 * produce 300 second copies is the expensive mistake. Name and size together are
 * what the employee can actually see and judge; a content hash would mean
 * reading every byte in the browser before the upload starts. Rows with no
 * recorded size never match, because an unknown size is not evidence of
 * sameness. NUL as the separator so a file called "a\u0000b" cannot forge the
 * key of another. */
const sameFileKey = (category: ArtifactCategoryKey, fileName: string, size: number) =>
  `${category}\u0000${fileName}\u0000${size}`;

/**
 * Records a file whose bytes are already in storage, with retries of its own.
 *
 * Also the whole of "retry" for an item that failed HERE: called again with the
 * same body, it re-runs the one step that did not finish. Safe to call twice —
 * registration is idempotent on (eventId, fileUrl).
 */
const registerArtifact = async (
  eventId: string,
  body: {
    category: ArtifactCategoryKey;
    fileUrl: string;
    fileName: string;
    fileType: string;
    /* The dropped folder's path. Sent, never the kind: the type folder is the
       server's to decide (see the file header). */
    sourcePath: string | null;
  }
): Promise<Artifact> => {
  const pending: Pending = { fileUrl: body.fileUrl, fileType: body.fileType };

  for (let attempt = 1; ; attempt += 1) {
    let status = 0;
    let message = "Uploaded, but could not be recorded";
    try {
      const res = await fetch(`/api/events/${eventId}/artifacts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (res.ok) return (await res.json()) as Artifact;
      status = res.status;
      message = await messageFrom(res, message);
    } catch {
      /* fetch rejects, with a bare per-browser TypeError, when the request never
         reached Velocity at all. Status 0 so it is classified by number like
         everything else rather than by prose. */
      status = 0;
    }

    /* 422 (storage does not have the object) and 409 (the row was deleted) are
       the only answers that mean the bytes are no good; everything else leaves
       the registration retryable on its own. */
    const bytesUsable = status !== 422 && status !== 409;

    if (attempt >= REGISTER_ATTEMPTS || !retryableRegisterStatus(status)) {
      throw new RegisterFailed(message, bytesUsable ? pending : null);
    }
    await waitUnlessCancelled(REGISTER_BACKOFF_MS[Math.min(attempt, REGISTER_BACKOFF_MS.length) - 1]);
  }
};

export default function EventArtifacts({ eventId }: { eventId: string }) {
  const [categories, setCategories] = useState<Category[]>(ARTIFACT_CATEGORY_LIST);
  const [kinds, setKinds] = useState<Kind[]>(ARTIFACT_KIND_LIST);
  const [active, setActive] = useState<ArtifactCategoryKey>(ARTIFACT_CATEGORY_LIST[0].key);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  /* The employee's override of the duplicate skip, cleared after every run so a
     deliberate "yes, again" never silently applies to the next folder. */
  const [reupload, setReupload] = useState(false);
  /* How far the BATCH is, in files. Null when nothing is running. */
  const [run, setRun] = useState<{ total: number; finished: number } | null>(null);

  /* Type folders are collapsible, and open is the default: a category usually
     holds two or three of them, and collapsing by default would hide the files
     the panel exists to show. Keyed by category AND kind so collapsing Images
     under Creatives does not collapse Images under Layouts. */
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [opening, setOpening] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Artifact | null>(null);
  const [deleteError, setDeleteError] = useState("");
  /* Bumped when a Drive import is started, so the progress panel picks the new
     row up immediately instead of on its next five-second poll. */
  const [driveImportKey, setDriveImportKey] = useState(0);
  const [deleting, setDeleting] = useState(false);

  /* ---- client links ---- */
  const [shareScope, setShareScope] = useState<ShareScope | null>(null);
  const [shares, setShares] = useState<ShareRow[]>([]);
  const [shareDays, setShareDays] = useState<number>(7);
  const [shareLink, setShareLink] = useState("");
  const [shareExpires, setShareExpires] = useState<string | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareError, setShareError] = useState("");
  const [copied, setCopied] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState("");

  const fileRef = useRef<HTMLInputElement>(null);
  /* Written from a ref callback, so it is explicitly nullable — the folder input
     needs an attribute set on the element itself (see markAsDirectoryInput). */
  const folderRef = useRef<HTMLInputElement | null>(null);
  /* Which thumbnails have already been asked for, successfully or not. In a ref
     rather than state so a failed signature does not re-request on every
     render — the effect reads it without depending on it. */
  const thumbAsked = useRef<Set<string>>(new Set());
  /* Requests still outstanding, so a re-render (or a tab switch and back) does
     not ask for the same signature twice before the first answer lands. */
  const thumbInFlight = useRef<Set<string>>(new Set());

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/events/${eventId}/artifacts`);
      if (!res.ok) {
        setLoadError(await messageFrom(res, "Could not load event artifacts."));
        return;
      }
      const data = await res.json();
      if (Array.isArray(data.categories) && data.categories.length > 0) setCategories(data.categories);
      /* The type folders and their ORDER come from the server too, so the
         listing cannot drift from the enum the rows hold. */
      if (Array.isArray(data.kinds) && data.kinds.length > 0) setKinds(data.kinds);
      setArtifacts(Array.isArray(data.artifacts) ? data.artifacts : []);
      setLoadError("");
    } catch {
      setLoadError("Could not load event artifacts. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    void load();
  }, [load]);

  const inCategory = artifacts.filter((a) => a.category === active);
  /* EVERY queued file, not just the active tab's. handleUpload sends them all —
     each one under the category it was dropped on — so filtering this list by
     tab hid files that were still going to be uploaded and took the Upload
     button away with them: queue three decks under PPT, switch to Creatives, and
     both the queue and the button vanished while the files sat in state. Each
     row names its own category instead. */
  const queued = items;
  const countOf = (key: ArtifactCategoryKey) => artifacts.filter((a) => a.category === key).length;
  const labelOf = (key: ArtifactCategoryKey) => categories.find((c) => c.key === key)?.label ?? key;
  const kindLabelOf = (key: ArtifactKindKey) =>
    kinds.find((k) => k.key === key)?.label ?? ARTIFACT_KIND_LABELS[key] ?? key;

  /* Customer Data is never shareable. The API refuses it and the table has a
     CHECK constraint, so this is only about not offering a button that would be
     refused — but it is the difference between a quiet explanation and an error. */
  const shareable = active !== "CUSTOMER_DATA";

  /* ---- the type folders ----
     In the server's order, and only the ones that have something in them: a
     category with four PPTs should show one folder, not ten empty ones. */
  const groups = useMemo(
    () =>
      kinds
        .map((k) => {
          const files = inCategory.filter((a) => a.kind === k.key);
          return {
            ...k,
            files,
            bytes: files.reduce((sum, a) => sum + (a.size ?? 0), 0)
          };
        })
        .filter((g) => g.files.length > 0),
    [kinds, inCategory]
  );

  const categoryBytes = inCategory.reduce((sum, a) => sum + (a.size ?? 0), 0);

  /* ---- "already here" ----
     Rebuilt whenever the list changes, so a file that was just uploaded counts
     as present for the next drop in the same sitting. */
  const existingKeys = useMemo(
    () =>
      new Set(
        artifacts
          .filter((a) => a.size !== null)
          .map((a) => sameFileKey(a.category, a.fileName, a.size as number))
      ),
    [artifacts]
  );

  const isDuplicate = useCallback(
    (item: Item) => existingKeys.has(sameFileKey(item.category, item.file.name, item.file.size)),
    [existingKeys]
  );

  /**
   * A duplicate that may actually be DROPPED from the list.
   *
   * `item.pending` means the bytes are already in R2 and only the POST is
   * outstanding, and nothing in this system can ever reclaim an object with no
   * row (see REGISTER_ATTEMPTS above). Skipping such an item as a duplicate
   * would delete the only record of what is still owed, so it is never skipped:
   * it goes through the run and costs the one POST it was always going to cost.
   * Registration is idempotent on (eventId, fileUrl), so a genuinely duplicate
   * pending item cannot double-register either.
   */
  const isSkippableDuplicate = useCallback(
    (item: Item) => !item.pending && isDuplicate(item),
    [isDuplicate]
  );

  /* What the "already here will be skipped" notice counts — the same predicate
     the run uses, so the number and the behaviour cannot disagree. */
  const duplicates = items.filter(
    (i) => (i.status === "queued" || i.status === "error") && isSkippableDuplicate(i)
  );

  /* Thumbnails for the category on screen, one request each.
     `thumbAsked` is marked when a request SETTLES, not when it is started, and
     nothing discards a response that arrives after the tab changed: marking up
     front and dropping late results meant switching tabs mid-load left those
     rows showing their extension chip for the rest of the session, because the
     id was already recorded as asked. A URL that arrives for a tab nobody is
     looking at costs one key in state and paints correctly on the way back. */
  useEffect(() => {
    if (!THUMBNAIL_CATEGORIES.includes(active)) return;
    const wanted = artifacts.filter(
      (a) =>
        a.category === active &&
        isInlineImageType(a.fileType) &&
        !thumbAsked.current.has(a.id) &&
        !thumbInFlight.current.has(a.id)
    );
    if (wanted.length === 0) return;
    for (const a of wanted) thumbInFlight.current.add(a.id);
    void Promise.all(
      wanted.map(async (a) => {
        try {
          const res = await fetch(`/api/events/${eventId}/artifacts/${a.id}/url?mode=view`);
          if (res.ok) {
            const { url } = await res.json();
            if (typeof url === "string") setThumbs((prev) => ({ ...prev, [a.id]: url }));
          }
          thumbAsked.current.add(a.id);
        } catch {
          /* The row falls back to its type chip. Left unmarked so a connection
             that comes back is allowed to try again. */
        } finally {
          thumbInFlight.current.delete(a.id);
        }
      })
    );
  }, [active, artifacts, eventId]);

  /* ---- picking files ----
     Files or a whole folder, from a drag, the file picker or the folder picker —
     all three arrive here as DroppedFile, which is a file plus the folder it sat
     in (lib/file-drop.ts). */
  const addFiles = (dropped: DroppedFile[]) => {
    if (dropped.length === 0) return;
    setNotice("");
    setItems((prev) => [
      ...prev,
      ...dropped.map(({ file, path }, i) => ({
        id: `${Date.now()}-${prev.length + i}-${file.name}`,
        file,
        category: active,
        /* The preview of where the sorter will file it. Computed here only so
           the employee can see the answer before the upload; the stored kind is
           the server's, from the name and type it stores. */
        kind: kindForFile(file.name, file.type),
        sourcePath: path || null,
        status: "queued" as ItemStatus,
        pct: 0
      }))
    ]);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (busy) return;
    /* Started synchronously, and not awaited here: webkitGetAsEntry is only
       valid while the DataTransfer is live, so the walk has to begin inside the
       handler (readDataTransfer collects the entries before its first await). */
    void readDataTransfer(e.dataTransfer).then(addFiles);
  };

  const patch = (id: string, next: Partial<Item>) =>
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...next } : i)));

  const removeItem = (id: string) => setItems((prev) => prev.filter((i) => i.id !== id));

  /* ---- the upload run ----
     Failures stay in the list as "error" so pressing Upload again retries only
     those — the same contract EventMedia's uploader has. */
  const handleUpload = async () => {
    const waiting = items.filter((i) => i.status === "queued" || i.status === "error");
    /* The skip is applied HERE rather than when the files are picked, so the
       employee can see what will be skipped, tick the override, and press
       Upload without re-dropping the folder. */
    const skipped = reupload ? [] : waiting.filter(isSkippableDuplicate);
    const pending = reupload ? waiting : waiting.filter((i) => !isSkippableDuplicate(i));

    if (pending.length === 0) {
      setNotice(
        skipped.length > 0
          ? `All ${skipped.length} file${skipped.length !== 1 ? "s are" : " is"} already here. Tick “Upload them again anyway” to send ${skipped.length !== 1 ? "them" : "it"}.`
          : "Add files first."
      );
      return;
    }

    if (skipped.length > 0) {
      const gone = new Set(skipped.map((i) => i.id));
      setItems((prev) => prev.filter((i) => !gone.has(i.id)));
    }

    setBusy(true);
    setNotice("");
    setRun({ total: pending.length, finished: 0 });

    const queue = [...pending];
    let failures = 0;
    const landed: Artifact[] = [];

    const worker = async () => {
      for (;;) {
        const item = queue.shift();
        if (!item) return;
        /* A retry of a landed-but-unregistered file starts at 100: its bytes are
           already in storage and the bar must not appear to go backwards. */
        patch(item.id, { status: "uploading", pct: item.pending ? 100 : 0, error: undefined });
        try {
          /* The ONE step that is left when a previous attempt uploaded the file
             and could not record it. Skipping back to presign here would mint a
             new key, re-send every byte, and abandon the object already in
             storage with no row and nothing to reclaim it. */
          let landedUrl = item.pending?.fileUrl;
          const fileType = item.pending?.fileType ?? contentTypeOf(item.file);

          if (!landedUrl) {
            const presignRes = await fetch(`/api/events/${eventId}/artifacts/presign`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                category: item.category,
                fileName: item.file.name,
                fileType,
                fileSize: item.file.size
              })
            });
            if (!presignRes.ok) throw new Error(await messageFrom(presignRes, "Could not get an upload link"));
            const { uploadUrl, fileUrl: slotUrl, reservation } = await presignRes.json();

            /* Under 16MB this is the single signed PUT; above it uploadFile goes
               to /api/uploads/multipart, and `reservation` is what makes the
               parts land on the key presign already minted rather than a fresh
               one. relativePath is empty because artifact keys carry their
               category instead of a folder — the dropped folder survives as
               sourcePath on the row, not in the key. */
            landedUrl = await uploadFile(
              item.file,
              {
                eventId,
                relativePath: "",
                purpose: "media",
                presignedUrl: uploadUrl,
                fileUrl: slotUrl,
                reservation
              },
              /* Guarded because a 0-byte file (an empty template, an empty CSV
                 export — both of which presign now accepts) makes the progress
                 arithmetic 0/0, and "NaN%" in the row is a worse answer than
                 nothing. */
              (pct) => patch(item.id, { pct: Number.isFinite(pct) ? pct : 0 })
            );
          }

          landed.push(
            await registerArtifact(eventId, {
              category: item.category,
              fileUrl: landedUrl,
              fileName: item.file.name,
              fileType,
              sourcePath: item.sourcePath
            })
          );

          patch(item.id, { status: "done", pct: 100, pending: undefined });
        } catch (err) {
          failures += 1;
          /* A registration that failed for good carries what is still owed, so
             the row keeps it and the next Upload press is one POST. Anything
             else clears it: the bytes are not in storage (or are no longer
             usable) and the file has to be sent again. */
          const owed = err instanceof RegisterFailed ? err.pending : null;
          const said =
            err instanceof Error && err.message ? err.message : "Upload failed";
          patch(item.id, {
            status: "error",
            pending: owed ?? undefined,
            error: isCancellation(err)
              ? "Cancelled"
              : owed
                ? `${said} — press Upload to save it; the file won't be sent again.`
                : said
          });
        } finally {
          /* One failure does not stop the batch, and the overall bar counts
             settled files rather than successful ones — otherwise it would stall
             on a file nobody is waiting for any more. */
          setRun((prev) => (prev ? { ...prev, finished: prev.finished + 1 } : prev));
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, queue.length) }, worker));

    /* Registered rows are merged straight in — newest first, as the list is
       ordered — so the panel updates without a second round trip. Keyed by id so
       a retry that found an existing row (registration is idempotent) does not
       double up. */
    if (landed.length > 0) {
      setArtifacts((prev) => {
        const seen = new Set(landed.map((a) => a.id));
        return [...landed, ...prev.filter((a) => !seen.has(a.id))];
      });
    }

    setBusy(false);
    setRun(null);
    setReupload(false);
    const ok = pending.length - failures;
    const skippedNote =
      skipped.length > 0 ? ` ${skipped.length} already here ${skipped.length !== 1 ? "were" : "was"} skipped.` : "";
    setNotice(
      (failures === 0
        ? `${ok} file${ok !== 1 ? "s" : ""} uploaded.`
        : `${ok} uploaded, ${failures} failed. Press Upload again to retry the failures.`) + skippedNote
    );
    // Successes are cleared so the list is only ever what still needs doing.
    setItems((prev) => prev.filter((i) => i.status !== "done"));
  };

  /* ---- opening a file ----
     Buckets are private, so every read is a signed URL minted on demand. */
  const open = async (artifact: Artifact, mode: "view" | "download") => {
    setOpening(artifact.id);
    try {
      const res = await fetch(`/api/events/${eventId}/artifacts/${artifact.id}/url?mode=${mode}`);
      if (!res.ok) {
        setNotice(await messageFrom(res, "Could not open that file."));
        return;
      }
      const { url } = await res.json();
      /* Both in a new tab. The download URL carries
         Content-Disposition: attachment, so that tab saves the file and closes
         itself rather than navigating away from the event. */
      window.open(url, "_blank", "noopener,noreferrer");
    } catch {
      setNotice("Could not open that file. Check your connection and try again.");
    } finally {
      setOpening(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError("");
    try {
      /* The typed word travels in the body and is checked again server side —
         this endpoint is reachable without the dialog, so the dialog is the
         humane half of that check and never the check itself. */
      const res = await fetch(`/api/events/${eventId}/artifacts/${deleteTarget.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "CONFIRM" })
      });
      if (!res.ok) {
        setDeleteError(await messageFrom(res, "Could not delete that file."));
        return;
      }
      setArtifacts((prev) => prev.filter((a) => a.id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch {
      setDeleteError("Could not delete that file. Check your connection and try again.");
    } finally {
      setDeleting(false);
    }
  };

  /* ---- client links ---- */
  const scopeLabel = (scope: ShareScope) =>
    scope.kind ? `${labelOf(scope.category)} / ${kindLabelOf(scope.kind)}` : labelOf(scope.category);

  const rowScopeLabel = (row: ShareRow) =>
    row.kindLabel ? `${row.categoryLabel} / ${row.kindLabel}` : row.categoryLabel;

  const loadShares = useCallback(async () => {
    try {
      const res = await fetch(`/api/artifact-shares?eventId=${encodeURIComponent(eventId)}`);
      if (!res.ok) {
        /* Said out loud rather than swallowed: an empty list and a list that
           could not be read look identical, and the second one must not read as
           "there are no links". Creating one still works. */
        setShareError(await messageFrom(res, "Could not load the existing links."));
        return;
      }
      const data = await res.json();
      setShares(Array.isArray(data.shares) ? data.shares : []);
    } catch {
      setShareError("Could not load the existing links. Check your connection and try again.");
    }
  }, [eventId]);

  const openShare = (scope: ShareScope) => {
    setShareScope(scope);
    setShareLink("");
    setShareExpires(null);
    setShareError("");
    setShareDays(7);
    setCopied(false);
    setCopiedId(null);
    setRevokeId(null);
    setRevokeError("");
    void loadShares();
  };

  const closeShare = () => {
    if (shareBusy || revokeBusy) return;
    setShareScope(null);
  };

  const createShare = async () => {
    if (!shareScope) return;
    setShareBusy(true);
    setShareError("");
    setCopied(false);
    try {
      const res = await fetch("/api/artifact-shares", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId,
          category: shareScope.category,
          kind: shareScope.kind,
          days: shareDays
        })
      });
      if (!res.ok) {
        setShareError(await messageFrom(res, "Could not create that link."));
        return;
      }
      const { share } = (await res.json()) as { share: ShareRow };
      setShareLink(`${window.location.origin}/files/${share.token}`);
      setShareExpires(share.expiresAt);
      /* Prepended rather than reloaded: the list is newest-first and the server
         has just handed us the row it created. */
      setShares((prev) => [share, ...prev.filter((s) => s.id !== share.id)]);
    } catch {
      setShareError("Could not create that link. Check your connection and try again.");
    } finally {
      setShareBusy(false);
    }
  };

  /* "Delete" in the UI; the row is soft-revoked server side so the record of
     what was shared with whom survives the link stopping working. */
  const revokeShare = async (id: string) => {
    setRevokeBusy(true);
    setRevokeError("");
    try {
      const res = await fetch(`/api/artifact-shares?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) {
        setRevokeError(await messageFrom(res, "Could not delete that link."));
        return;
      }
      setShares((prev) => prev.filter((s) => s.id !== id));
      setRevokeId(null);
    } catch {
      setRevokeError("Could not delete that link. Check your connection and try again.");
    } finally {
      setRevokeBusy(false);
    }
  };

  const copyText = async (text: string, mark: () => void) => {
    try {
      await navigator.clipboard.writeText(text);
      mark();
    } catch {
      /* The field is read-only and selectable, which is the fallback. */
      setShareError("Could not reach the clipboard — select the link and copy it.");
    }
  };

  const activeLabel = labelOf(active);

  /* The in-flight file's own progress, folded into the batch bar so it moves
     during a single large file rather than only between files. */
  const uploadingPct = items.find((i) => i.status === "uploading")?.pct ?? 0;
  const overallPct = run
    ? Math.min(100, Math.round(((run.finished + uploadingPct / 100) / run.total) * 100))
    : 0;

  return (
    <section className="panel" style={{ marginTop: 16 }}>
      <div className="panel-header claims-header">
        <div>
          <h2>Event Artifacts</h2>
          <p className="muted">
            Decks, flows, creatives, layouts and customer data for this event. Drop a whole folder and every file
            is filed by type. Everyone on the team can see and upload; you can delete your own files.
          </p>
        </div>
      </div>

      <div className="panel-body">
        <div className="ea-tabs" role="tablist" aria-label="Artifact categories">
          {categories.map((c) => (
            <button
              key={c.key}
              type="button"
              role="tab"
              aria-selected={c.key === active}
              className={`ea-tab${c.key === active ? " ea-tab-active" : ""}`}
              onClick={() => setActive(c.key)}
            >
              {c.label}
              <span className="ea-tab-count">{countOf(c.key)}</span>
            </button>
          ))}
        </div>

        {loadError && (
          <p className="auth-error" role="alert">
            {loadError}
          </p>
        )}

        {/* The category header: what is in it, and the one action that applies to
            the whole of it. Customer Data gets the explanation instead of the
            button — see `shareable`. */}
        <div className="ea-scope">
          <span className="ea-scope-label">
            {activeLabel}
            <span className="ea-scope-meta">
              {inCategory.length} file{inCategory.length !== 1 ? "s" : ""}
              {categoryBytes > 0 ? ` · ${formatBytes(categoryBytes)}` : ""}
            </span>
          </span>
          {/* The button is not disabled on an empty category: the link covers
              whatever the category holds when the client opens it, so minting
              one before tonight's drop is a real way to work — and the dialog is
              also where this event's other open links are listed. */}
          {/* Two actions now, so they share one right-aligned group rather than
              each claiming `margin-left: auto` and drifting apart. Importing is
              internal, so it is offered on Customer Data too — the category that
              cannot be shared is still a category files arrive in. */}
          <div className="ea-scope-action di-scope-actions">
            <DriveImportDialog
              eventId={eventId}
              target="ARTIFACTS"
              artifactCategory={active}
              categoryLabel={activeLabel}
              onStarted={() => setDriveImportKey((n) => n + 1)}
            />
            {shareable ? (
              <button
                className="btn-outline"
                type="button"
                onClick={() => openShare({ category: active, kind: null })}
              >
                Client link
              </button>
            ) : (
              <span className="muted ea-scope-note">Customer Data can&rsquo;t be shared with clients</span>
            )}
          </div>
        </div>

        {/* Per category, and keyed on it: switching tabs shows that category's
            imports, not the last one's. onFinished reloads the list so files
            that have just landed appear in their type folder. */}
        <DriveImportProgress
          key={active}
          eventId={eventId}
          target="ARTIFACTS"
          artifactCategory={active}
          reloadToken={driveImportKey}
          onFinished={load}
          className="di-panel-flush"
        />

        <div
          className={`dropzone ea-dropzone${dragging ? " dropzone-active" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            if (!busy) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <strong>Drop files or a whole folder here to add them to {activeLabel}</strong>
          <span className="muted">
            Every file is filed by type — PPTs, AI files, images, videos, Excel — into a type folder inside{" "}
            {activeLabel}. The folder a file came from is kept as a label. Large files upload in parts, so a
            dropped connection retries that part rather than starting over.
          </span>
          <div className="claims-actions" style={{ justifyContent: "center", marginTop: 4 }}>
            <button className="btn-outline" type="button" disabled={busy} onClick={() => fileRef.current?.click()}>
              Select files
            </button>
            <button className="btn-outline" type="button" disabled={busy} onClick={() => folderRef.current?.click()}>
              Select a folder
            </button>
          </div>
        </div>

        <input
          ref={fileRef}
          type="file"
          multiple
          style={{ display: "none" }}
          onChange={(e) => {
            addFiles(readFileInput(e.target.files));
            e.target.value = "";
          }}
        />
        {/* webkitdirectory is set through a ref because it is absent from the
            React typings (lib/file-drop.ts markAsDirectoryInput). */}
        <input
          ref={(el) => {
            folderRef.current = el;
            markAsDirectoryInput(el);
          }}
          type="file"
          multiple
          style={{ display: "none" }}
          onChange={(e) => {
            addFiles(readFileInput(e.target.files));
            e.target.value = "";
          }}
        />

        {queued.length > 0 && (
          <>
          {duplicates.length > 0 && (
            <div className="ea-dupes">
              <span>
                {duplicates.length} file{duplicates.length !== 1 ? "s" : ""} already here will be skipped.
              </span>
              <label className="checkbox-option ea-dupes-override">
                <input
                  type="checkbox"
                  checked={reupload}
                  disabled={busy}
                  onChange={(e) => setReupload(e.target.checked)}
                />
                Upload them again anyway
              </label>
            </div>
          )}

          {run && (
            <div className="ea-overall">
              <div className="ea-overall-head">
                <span>
                  Uploading {Math.min(run.finished + 1, run.total)} of {run.total}
                </span>
                <span>{overallPct}%</span>
              </div>
              <span className="ea-overall-bar">
                <span style={{ width: `${overallPct}%` }} />
              </span>
            </div>
          )}

          <div className="uploader-list">
            <div className="uploader-list-head">
              <span>
                {queued.length} file{queued.length !== 1 ? "s" : ""} to upload
              </span>
              <span>{formatBytes(queued.reduce((s, i) => s + i.file.size, 0))}</span>
            </div>
            {queued.map((item) => {
              const skipping = !reupload && (item.status === "queued" || item.status === "error") && isSkippableDuplicate(item);
              return (
              <div key={item.id} className={`uploader-row uploader-${item.status}${skipping ? " ea-row-skip" : ""}`}>
                {/* The chip rides inside the name cell on purpose: .uploader-row
                    is a four-column grid shared with the other uploaders, and a
                    fifth child would shift every one of their rows. It names
                    both halves of the destination — the category the file was
                    dropped on, and the type folder the sorter will put it in. */}
                <span
                  className="uploader-name"
                  title={`${item.sourcePath ? `${item.sourcePath}/` : ""}${item.file.name} → ${labelOf(item.category)} / ${kindLabelOf(item.kind)}`}
                >
                  <span className="ea-queue-cat">
                    {labelOf(item.category)} › {kindLabelOf(item.kind)}
                  </span>
                  {item.file.name}
                  {item.sourcePath && <span className="ea-queue-path"> {item.sourcePath}</span>}
                </span>
                <span className="uploader-size">
                  {formatBytes(item.file.size)}
                  {item.file.size > MULTIPART_THRESHOLD && <span className="uploader-parts"> · in parts</span>}
                </span>
                {/* titled because a failure's full sentence is wider than the
                    cell: .uploader-error .uploader-state ellipsises at 190px. */}
                <span className="uploader-state" title={item.error ?? undefined}>
                  {item.status === "queued" && (skipping ? "Already here" : "Queued")}
                  {item.status === "uploading" && `${item.pct}%`}
                  {item.status === "done" && "Uploaded"}
                  {item.status === "error" && (item.error ?? "Failed")}
                </span>
                {item.status === "uploading" ? (
                  <span className="uploader-bar">
                    <span style={{ width: `${item.pct}%` }} />
                  </span>
                ) : (
                  <button
                    className="row-remove"
                    type="button"
                    aria-label={`Remove ${item.file.name}`}
                    disabled={busy}
                    onClick={() => removeItem(item.id)}
                  >
                    ×
                  </button>
                )}
              </div>
              );
            })}
          </div>
          {/* Outside the list: it scrolls past 260px, and the button that starts
              the batch must not scroll away with it. */}
          <div className="ea-queue-actions">
            <button className="btn-primary" type="button" onClick={handleUpload} disabled={busy}>
              {busy ? "Uploading…" : "Upload"}
            </button>
          </div>
          </>
        )}

        {notice && <p className="muted ea-notice">{notice}</p>}

        {loading ? (
          <p className="muted">Loading artifacts…</p>
        ) : groups.length === 0 ? (
          <div className="empty-state">No {activeLabel.toLowerCase()} files yet.</div>
        ) : (
          groups.map((group) => {
            const key = `${active}:${group.key}`;
            const shut = collapsed[key] === true;
            return (
              <div className="ea-group" key={key}>
                <div className="ea-group-head">
                  <button
                    className="ea-group-toggle"
                    type="button"
                    aria-expanded={!shut}
                    onClick={() => setCollapsed((prev) => ({ ...prev, [key]: !shut }))}
                  >
                    <span className="ea-caret" aria-hidden="true">
                      {shut ? "▸" : "▾"}
                    </span>
                    <span className="ea-group-name">{group.label}</span>
                    <span className="ea-group-meta">
                      {group.files.length} file{group.files.length !== 1 ? "s" : ""}
                      {group.bytes > 0 ? ` · ${formatBytes(group.bytes)}` : ""}
                    </span>
                  </button>
                  {shareable && (
                    <button
                      className="edit-btn"
                      type="button"
                      onClick={() => openShare({ category: active, kind: group.key })}
                    >
                      Client link
                    </button>
                  )}
                </div>

                {!shut && (
                  <ul className="ea-list">
                    {group.files.map((a) => {
                      const thumb = thumbs[a.id];
                      return (
                        <li key={a.id} className="ea-row">
                          <span className="ea-icon" aria-hidden="true">
                            {thumb ? (
                              /* A signed URL lives ten minutes, so one held across a long
                                 sitting eventually 403s. Dropping it here — from the map
                                 and from `thumbAsked` — is what lets the effect mint a
                                 fresh one instead of leaving a broken image. */
                              <img
                                src={thumb}
                                alt=""
                                loading="lazy"
                                onError={() => {
                                  thumbAsked.current.delete(a.id);
                                  setThumbs((prev) => {
                                    const next = { ...prev };
                                    delete next[a.id];
                                    return next;
                                  });
                                }}
                              />
                            ) : (
                              <span className="ea-ext">{extensionOf(a.fileName)}</span>
                            )}
                          </span>
                          <span className="ea-main">
                            <span className="ea-name" title={a.fileName}>
                              {a.fileName}
                            </span>
                            <span className="ea-meta">
                              {formatBytes(a.size)} · {a.uploadedBy.name} · {fmtDate(a.createdAt)}
                            </span>
                            {/* The folder it was delivered in. Quiet, because the
                                type folder above is where it actually lives — this
                                is only how to recognise it in the delivery. */}
                            {a.sourcePath && (
                              <span className="ea-source" title={a.sourcePath}>
                                from {a.sourcePath}
                              </span>
                            )}
                          </span>
                          <span className="ea-actions">
                            {isInlineViewableType(a.fileType) && (
                              <button
                                className="edit-btn"
                                type="button"
                                disabled={opening === a.id}
                                onClick={() => open(a, "view")}
                              >
                                View
                              </button>
                            )}
                            <button
                              className="edit-btn"
                              type="button"
                              disabled={opening === a.id}
                              onClick={() => open(a, "download")}
                            >
                              Download
                            </button>
                            {a.canDelete && (
                              <button
                                className="edit-btn ea-delete"
                                type="button"
                                onClick={() => {
                                  setDeleteError("");
                                  setDeleteTarget(a);
                                }}
                              >
                                Delete
                              </button>
                            )}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Deletion removes the object from storage as well as hiding the row, and
          there is no undo, so the word has to be typed — the same dialog, and the
          same word, as deleting an event's photos and videos. The server asks for
          it too; this is the humane half of that check. */}
      <TypedConfirmDialog
        open={deleteTarget !== null}
        title="Delete file"
        body={
          <>
            <p>
              Delete <strong>{deleteTarget?.fileName}</strong>? This removes the file for everyone, and any client
              link covering it stops showing it.
            </p>
            <p className="muted">It cannot be undone.</p>
          </>
        }
        confirmLabel="Delete file"
        busy={deleting}
        error={deleteError}
        onConfirm={confirmDelete}
        onCancel={() => {
          if (!deleting) setDeleteTarget(null);
        }}
      />

      {/* ---------------- Client link dialog ---------------- */}
      {shareScope && (
        <div className="modal-overlay" role="dialog" aria-modal="true" onClick={closeShare}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="claims-header">
              <h3>Client link</h3>
              <button className="link-button" type="button" onClick={closeShare} disabled={shareBusy || revokeBusy}>
                Close
              </button>
            </div>

            <p className="muted">
              Anyone with the link can view and download these files. No sign-in, and nothing else about the event
              — no staff names, no other category — is shown.
            </p>

            <label className="auth-label">What this link shares</label>
            <p className="ea-share-scope">{scopeLabel(shareScope)}</p>

            <label className="auth-label" htmlFor="ea-share-days">
              Expires after
            </label>
            <select
              id="ea-share-days"
              className="input select"
              value={shareDays}
              onChange={(e) => {
                setShareDays(Number(e.target.value));
                /* The link already on screen was minted for the old window, so
                   it must not sit under a changed expiry. */
                setShareLink("");
                setShareExpires(null);
              }}
              disabled={shareBusy}
            >
              {SHARE_DAYS.map((d) => (
                <option key={d} value={d}>
                  {d} days{d === 2 ? " (minimum)" : d === 30 ? " (maximum)" : ""}
                </option>
              ))}
            </select>
            <span className="cell-meta">Pick the shortest window the client actually needs.</span>

            {shareError && (
              <p className="auth-error" role="alert">
                {shareError}
              </p>
            )}

            {shareLink && (
              <>
                <label className="auth-label" htmlFor="ea-share-link">
                  Link
                </label>
                <input
                  id="ea-share-link"
                  className="input share-link-field"
                  readOnly
                  value={shareLink}
                  onFocus={(e) => e.currentTarget.select()}
                />
                {shareExpires && (
                  <span className="cell-meta">
                    Stops working{" "}
                    {new Date(shareExpires).toLocaleString("en-IN", {
                      day: "numeric",
                      month: "short",
                      hour: "numeric",
                      minute: "2-digit",
                      hour12: true
                    })}
                    . You can delete it earlier from the list below.
                  </span>
                )}
              </>
            )}

            <div className="modal-actions">
              {shareLink && (
                <button className="btn-outline" type="button" onClick={() => copyText(shareLink, () => setCopied(true))}>
                  {copied ? "Copied" : "Copy link"}
                </button>
              )}
              <button className="btn-primary" type="button" onClick={createShare} disabled={shareBusy}>
                {shareBusy ? "Creating…" : shareLink ? "Create another link" : "Create link"}
              </button>
            </div>

            {/* Every open link for this event, whatever it covers — so the
                reflex is to reuse one rather than mint a third for the same
                folder, and so withdrawing one is where they are listed. */}
            {shares.length > 0 && (
              <div className="share-list">
                <div className="share-list-head">Open links for this event</div>
                {shares.map((s) => {
                  const left = daysUntil(s.expiresAt);
                  const confirming = revokeId === s.id;
                  return (
                    <div key={s.id} className="share-row">
                      <div className="share-row-main">
                        <strong>{rowScopeLabel(s)}</strong>
                        <span className="muted">
                          {s.fileCount} file{s.fileCount !== 1 ? "s" : ""} · {s.creator.name} · expires in {left} day
                          {left !== 1 ? "s" : ""} ·{" "}
                          {s.viewCount === 0 ? "not opened yet" : `opened ${s.viewCount}×`}
                        </span>
                        {confirming && revokeError && (
                          <span className="auth-error" role="alert">
                            {revokeError}
                          </span>
                        )}
                      </div>
                      <div className="share-row-actions">
                        {confirming ? (
                          /* Confirmed in place rather than in a second modal
                             over this one: the row being withdrawn is the row
                             under the cursor, which a stacked dialog would
                             cover. */
                          <>
                            <button
                              className="edit-btn"
                              type="button"
                              disabled={revokeBusy}
                              onClick={() => {
                                setRevokeId(null);
                                setRevokeError("");
                              }}
                            >
                              Cancel
                            </button>
                            <button
                              className="edit-btn ea-delete"
                              type="button"
                              disabled={revokeBusy}
                              onClick={() => void revokeShare(s.id)}
                            >
                              {revokeBusy ? "Deleting…" : "Confirm"}
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              className="edit-btn"
                              type="button"
                              onClick={() =>
                                copyText(`${window.location.origin}/files/${s.token}`, () => {
                                  setCopiedId(s.id);
                                  setTimeout(() => setCopiedId(null), 2500);
                                })
                              }
                            >
                              {copiedId === s.id ? "Copied" : "Copy"}
                            </button>
                            <button
                              className="edit-btn"
                              type="button"
                              disabled={revokeBusy}
                              onClick={() => {
                                setRevokeError("");
                                setRevokeId(s.id);
                              }}
                            >
                              Delete
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
