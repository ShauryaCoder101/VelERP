"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import Wordmark from "../../components/Wordmark";
import { ARTIFACT_KINDS, type ArtifactKindKey } from "../../../lib/artifact-kinds";
import {
  canSaveZipToDisk,
  downloadOneByOne,
  pickZipFile,
  safeFileName,
  streamZipToDisk,
  type DownloadQueueItem,
  type ZipProgress
} from "../../../lib/zip-download";

/* The client-facing page for shared event files.
 *
 * The sibling of app/share/[token] — that one delivers an event's photos and
 * video, this one delivers its working files: a deck, a set of creatives, a
 * layout. Same frame, same masthead, same wording about expiry, because a
 * client who gets one link this week and the other next week should recognise
 * the second as the same company.
 *
 * Everything on this page comes from /api/artifact-shares/public/<token>, which
 * returns only what a stranger may see: no uploader names, no staff, no
 * Customer Data, nothing about the event beyond its name, company and dates.
 * The page never decides what is shareable — it renders what it was handed.
 *
 * The three states that matter are the ones nobody tests: a link that was
 * withdrawn, one that expired, and one that was mistyped. Each gets a sentence
 * that says what happened and what to do, because the person reading it cannot
 * sign in anywhere to find out more. */

type SharedFile = {
  id: string;
  name: string;
  kind: ArtifactKindKey;
  kindLabel: string;
  size: number | null;
  fileType: string;
  viewable: boolean;
  sourcePath: string | null;
  thumb: string | null;
};

type Payload = {
  event: { name: string; company: string; fromDate: string; toDate: string };
  scope: {
    category: string;
    categoryLabel: string;
    kind: ArtifactKindKey | null;
    kindLabel: string | null;
    label: string;
  };
  expiresAt: string;
  files: SharedFile[];
};

const fmtDate = (iso: string) => {
  try {
    return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
  } catch {
    return iso;
  }
};

const fmtExpiry = (iso: string) => {
  try {
    return new Date(iso).toLocaleString("en-IN", {
      day: "numeric",
      month: "long",
      hour: "numeric",
      minute: "2-digit",
      hour12: true
    });
  } catch {
    return "";
  }
};

const countdown = (iso: string) => {
  const left = new Date(iso).getTime() - Date.now();
  if (left <= 0) return "expired";
  const days = Math.floor(left / 86_400_000);
  if (days >= 1) return `${days} day${days !== 1 ? "s" : ""} remaining`;
  const hrs = Math.floor(left / 3_600_000);
  if (hrs >= 1) return `${hrs} hour${hrs !== 1 ? "s" : ""} remaining`;
  return `${Math.max(1, Math.floor(left / 60_000))} minutes remaining`;
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const fmtBytes = (n: number | null) => {
  if (n === null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
};

/* A rejection is JSON {error}; an infrastructure failure is plain text. Fall
   back to a sentence of our own rather than rendering "undefined" at a client. */
const readError = async (res: Response, fallback: string) => {
  const text = await res.text().catch(() => "");
  if (!text) return fallback;
  try {
    const body = JSON.parse(text);
    return typeof body?.error === "string" ? body.error : fallback;
  } catch {
    return fallback;
  }
};

/* A type folder's name inside the ZIP.
 *
 * The labels read best with a slash ("Excel / CSV", "PPT / Keynote") and a
 * slash is a path separator, so using them verbatim would nest "CSV" inside
 * "Excel" in the archive. Local to this page because the labels are correct for
 * every other use — only an archive path cares. */
const zipFolderFor = (label: string) => label.replace(/\s*\/\s*/g, " & ");

/* One request covers this many files. Matches the cap the signing endpoint
   enforces, so a batch is never silently trimmed. */
const SIGN_BATCH = 200;

export default function SharedFilesPage() {
  const { token } = useParams<{ token: string }>();

  const [data, setData] = useState<Payload | null>(null);
  const [fatal, setFatal] = useState("");
  const [loading, setLoading] = useState(true);

  /* The outcome of one action, not the state of the page: shown above the files
     and cleared by the next attempt, so a client never loses the list over it.
     `ok` separates "your ZIP is saved" from "that file could not be opened" —
     the same banner in two registers, since a success styled as a failure is
     its own small panic. */
  const [notice, setNotice] = useState<{ text: string; ok?: boolean } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [zipReady, setZipReady] = useState(false);
  const [zip, setZip] = useState<ZipProgress | null>(null);
  const [queue, setQueue] = useState<{ done: number; total: number } | null>(null);

  /* Re-rendered every minute so the countdown in the notice stays true on a tab
     left open all afternoon. */
  const [, setTick] = useState(0);

  /* Checked after mount: the server has no showSaveFilePicker, and deciding
     during render would hydrate a different button than it painted. */
  useEffect(() => setZipReady(canSaveZipToDisk()), []);

  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/artifact-shares/public/${encodeURIComponent(String(token))}`);
        if (!res.ok) {
          const message = await readError(res, "This link is no longer available.");
          if (!cancelled) setFatal(message);
          return;
        }
        const body = (await res.json()) as Payload;
        if (!cancelled) setData(body);
      } catch {
        if (!cancelled) setFatal("Could not reach the server. Check your connection and try again.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    document.title = data ? `${data.event.name} — Velocity` : "Shared files — Velocity";
  }, [data]);

  /* Signing is the one privileged thing this page does, and the token is the
     whole authorisation — so it goes back to the same endpoint that served the
     list, which re-checks the link on every call. */
  const signIds = useCallback(
    async (ids: string[], signal: AbortSignal, mode: "download" | "view" | "zip") => {
      const res = await fetch(`/api/artifact-shares/public/${encodeURIComponent(String(token))}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids, mode }),
        signal
      });
      if (!res.ok) throw new Error(await readError(res, "The files could not be opened. Please try again."));
      const body = await res.json();
      return (body.urls ?? {}) as Record<string, string>;
    },
    [token]
  );

  /* The ZIP builder's own signer: plain signed GETs, because it reads the bodies
     with fetch() and writes the names into the archive itself. */
  const signForZip = useCallback(
    (ids: string[], signal: AbortSignal) => signIds(ids, signal, "zip"),
    [signIds]
  );

  const files = data?.files ?? [];

  /* Grouped by type folder when the link covers a whole category — which is the
     shape the employee filed them in. A link scoped to one type folder is
     already one group, so it renders flat under its own heading. */
  const groups = useMemo(() => {
    if (!data) return [] as { key: string; label: string; files: SharedFile[] }[];
    if (data.scope.kind) {
      return files.length ? [{ key: data.scope.kind, label: data.scope.kindLabel ?? "Files", files }] : [];
    }
    return ARTIFACT_KINDS.map((kind) => ({
      key: kind,
      label: files.find((f) => f.kind === kind)?.kindLabel ?? kind,
      files: files.filter((f) => f.kind === kind)
    })).filter((group) => group.files.length > 0);
  }, [data, files]);

  /* Path inside the archive: type folder (only when the link spans the
     category, otherwise it would be one pointless wrapper), then the folder the
     file was dropped from, then the name. */
  const zipPath = useCallback(
    (file: SharedFile) => {
      const parts: string[] = [];
      if (data && !data.scope.kind) parts.push(zipFolderFor(file.kindLabel));
      if (file.sourcePath) parts.push(file.sourcePath);
      parts.push(file.name);
      return parts.join("/");
    },
    [data]
  );

  const openOne = async (file: SharedFile, mode: "download" | "view") => {
    setNotice(null);
    setBusyId(file.id);
    try {
      const urls = await signIds([file.id], new AbortController().signal, mode);
      const url = urls[file.id];
      if (!url) {
        setNotice({ text: "That file is no longer available. Please ask your Velocity contact." });
        return;
      }
      /* Both in a new tab. A download URL carries Content-Disposition:
         attachment, so that tab saves the file and closes itself rather than
         navigating this page away. */
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (err) {
      setNotice({ text: err instanceof Error && err.message ? err.message : "Could not open that file." });
    } finally {
      setBusyId(null);
    }
  };

  /* Not async, and the picker is the first thing it does: showSaveFilePicker
     needs the click's user activation and the first await would spend it. */
  const startZip = () => {
    if (!data || zip || files.length === 0) return;
    const label = `${safeFileName(data.event.name)} — ${safeFileName(data.scope.label)}`;
    void runZip(pickZipFile(`${label}.zip`), label);
  };

  const runZip = async (picked: Promise<FileSystemFileHandle>, label: string) => {
    let handle: FileSystemFileHandle;
    try {
      handle = await picked;
    } catch {
      // The save dialog was dismissed. Nothing to report.
      return;
    }

    const controller = new AbortController();
    setNotice(null);
    setZip({ filesDone: 0, filesTotal: files.length, skipped: 0, bytesWritten: 0, totalBytes: null, current: "" });

    try {
      const outcome = await streamZipToDisk({
        handle,
        entries: files.map((f) => ({ key: f.id, path: zipPath(f), size: f.size })),
        sign: signForZip,
        signal: controller.signal,
        onProgress: setZip
      });

      const saved = `${label} saved — ${outcome.filesWritten} file${outcome.filesWritten !== 1 ? "s" : ""}, ${fmtBytes(outcome.bytesWritten)}.`;
      setNotice(
        outcome.cancelled
          ? { text: "Stopped. The part-written ZIP on your computer is incomplete — delete it and start again." }
          : outcome.skipped.length > 0
            ? {
                text: `${saved} ${outcome.skipped.length} could not be included; _NOT_INCLUDED.txt inside the ZIP lists them.`
              }
            : { text: saved, ok: true }
      );
    } catch (err) {
      const why = err instanceof Error && err.message ? ` ${err.message}.` : "";
      setNotice({ text: `The ZIP could not be finished.${why} Start it again, or download the files one at a time.` });
    } finally {
      setZip(null);
    }
  };

  /* Safari, Firefox and every phone have no showSaveFilePicker, so there is no
     single-archive path for them at all — the files are saved one after another
     instead. Same fallback the client gallery uses (lib/zip-download.ts). */
  const runQueue = async () => {
    if (!data || queue || files.length === 0) return;
    setNotice(null);
    const controller = new AbortController();
    setQueue({ done: 0, total: files.length });

    try {
      const items: DownloadQueueItem[] = [];
      for (let i = 0; i < files.length; i += SIGN_BATCH) {
        const batch = files.slice(i, i + SIGN_BATCH);
        const urls = await signIds(
          batch.map((f) => f.id),
          controller.signal,
          "download"
        );
        for (const f of batch) if (urls[f.id]) items.push({ url: urls[f.id], name: f.name });
      }

      if (items.length === 0) {
        setNotice({ text: "These files could not be opened. Please ask your Velocity contact." });
        return;
      }

      await downloadOneByOne({
        items,
        signal: controller.signal,
        onProgress: (p) => setQueue({ done: p.done, total: p.total })
      });

      setNotice(
        items.length < files.length
          ? {
              text: `${items.length} of ${files.length} files were saved. Please ask your Velocity contact about the rest.`
            }
          : { text: `${plural(items.length, "file")} sent to your downloads.`, ok: true }
      );
    } catch (err) {
      setNotice({ text: err instanceof Error && err.message ? err.message : "The downloads could not be started." });
    } finally {
      setQueue(null);
    }
  };

  if (loading) {
    return (
      <div className="share-page">
        <div className="share-state">
          <Wordmark />
          <p className="muted">Opening files…</p>
        </div>
      </div>
    );
  }

  if (fatal || !data) {
    return (
      <div className="share-page">
        <div className="share-state">
          <Wordmark />
          <h1>Link unavailable</h1>
          <p className="muted">{fatal || "This link is no longer available."}</p>
          <p className="muted">
            File links are open for a set period and can be withdrawn. Please ask your Velocity contact for a fresh
            link.
          </p>
        </div>
      </div>
    );
  }

  const expired = new Date(data.expiresAt).getTime() <= Date.now();
  const sameDay = fmtDate(data.event.fromDate) === fmtDate(data.event.toDate);
  const busyDownloading = zip !== null || queue !== null;

  return (
    <div className="share-page">
      <header className="share-masthead">
        <Wordmark />
        <span className="share-masthead-label">Shared files</span>
      </header>

      <main className="share-main">
        <div className="share-head">
          <span className="share-eyebrow">{data.event.company}</span>
          <h1>{data.event.name}</h1>
          <p className="share-dates">
            {sameDay
              ? fmtDate(data.event.fromDate)
              : `${fmtDate(data.event.fromDate)} — ${fmtDate(data.event.toDate)}`}
          </p>
        </div>

        <div className={`share-notice${expired ? " share-notice-expired" : ""}`}>
          <span>
            Shared with you: <strong>{data.scope.label}</strong>
          </span>
          <span className="share-notice-sub">
            {expired
              ? "This link has expired. Please ask your Velocity contact for a fresh one."
              : `${files.length} file${files.length !== 1 ? "s" : ""} · available until ${fmtExpiry(data.expiresAt)} · ${countdown(data.expiresAt)}`}
          </span>
        </div>

        {notice ? (
          <div className={notice.ok ? "af-note" : "af-error"} role="status">
            {notice.text}
          </div>
        ) : null}

        {files.length === 0 ? (
          <div className="empty-state">
            <p>Nothing has been shared here yet. Please ask your Velocity contact.</p>
          </div>
        ) : (
          <>
            <div className="af-toolbar">
              {zipReady ? (
                <button className="btn-primary" type="button" onClick={startZip} disabled={busyDownloading}>
                  {zip
                    ? `Saving ZIP… ${zip.filesDone}/${zip.filesTotal}`
                    : `Download all as ZIP (${files.length})`}
                </button>
              ) : (
                <button className="btn-primary" type="button" onClick={runQueue} disabled={busyDownloading}>
                  {queue ? `Downloading… ${queue.done}/${queue.total}` : `Download all (${files.length})`}
                </button>
              )}
              <span className="af-toolbar-note">
                {zipReady
                  ? "One archive, written straight to your computer."
                  : "Your browser saves these one at a time — keep this tab open until it finishes."}
              </span>
            </div>

            {groups.map((group) => (
              <section className="af-group" key={group.key}>
                <div className="af-group-head">
                  <h2>{group.label}</h2>
                  <span className="af-group-count">
                    {group.files.length} file{group.files.length !== 1 ? "s" : ""}
                  </span>
                </div>

                <div className="af-grid">
                  {group.files.map((file) => (
                    <figure className="af-card" key={file.id}>
                      <div className="af-frame">
                        {file.thumb ? (
                          <img src={file.thumb} alt={file.name} loading="lazy" decoding="async" />
                        ) : (
                          <span className="af-type">{file.kindLabel}</span>
                        )}
                      </div>
                      <figcaption className="af-body">
                        <span className="af-name">{file.name}</span>
                        {file.sourcePath ? <span className="af-path">{file.sourcePath}</span> : null}
                        {file.size !== null ? <span className="af-meta">{fmtBytes(file.size)}</span> : null}
                        <div className="af-actions">
                          <button
                            className="btn-outline hover-text"
                            type="button"
                            onClick={() => openOne(file, "download")}
                            disabled={busyId === file.id}
                          >
                            {busyId === file.id ? "Opening…" : "Download"}
                          </button>
                          {/* Only for the types the signer will actually serve
                              inline — it answers the same question again. */}
                          {file.viewable ? (
                            <button
                              className="btn-outline hover-text"
                              type="button"
                              onClick={() => openOne(file, "view")}
                              disabled={busyId === file.id}
                            >
                              View
                            </button>
                          ) : null}
                        </div>
                      </figcaption>
                    </figure>
                  ))}
                </div>
              </section>
            ))}
          </>
        )}
      </main>

      <footer className="share-foot">
        <span>Velocity Brand Server Pvt. Ltd.</span>
        <span>contact@velocityindia.net · +91 93197 13708</span>
      </footer>
    </div>
  );
}
