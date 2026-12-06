"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ArtifactCategoryKey } from "../../lib/event-artifacts";
import "./drive-import.css";

/* What a Drive import looks like while Cloudflare is copying it.
 *
 * Nothing here starts work — DriveImportDialog does that. This panel is the
 * only window onto a copy that is happening somewhere else entirely: the files
 * move Google Drive -> R2 inside a Worker, so the browser that started a 50 GB
 * folder can be closed, and this is what the next person to open the event sees
 * instead of silence.
 *
 * It polls, rather than holding a stream open, because the thing it is watching
 * is a queue consumer that reports in every 64 MiB part; five seconds is well
 * inside the rate at which the numbers actually change and costs one bounded
 * query (lib/drive-imports.ts loadImportSummaries is three reads whatever the
 * number of imports). Polling stops the moment nothing is running — an event
 * page left open for an afternoon is then not asking a question every five
 * seconds for ever.
 */

/** One row of GET /api/drive-imports, after JSON (the dates arrive as strings). */
export type ImportRow = {
  id: string;
  target: "MEDIA" | "ARTIFACTS";
  artifactCategory: ArtifactCategoryKey | null;
  mediaFolder: string | null;
  driveName: string;
  driveUrl: string;
  status: "QUEUED" | "RUNNING" | "DONE" | "FAILED" | "CANCELLED";
  fileCount: number;
  totalBytes: number;
  doneCount: number;
  doneBytes: number;
  failedCount: number;
  skippedCount: number;
  createdAt: string;
  finishedAt: string | null;
  error: string | null;
  createdBy: { name: string };
  failures: { itemId: string; name: string; relPath: string; error: string | null }[];
};

/** The server's own wording for "the Worker isn't deployed", so the dialog can
 *  recognise it rather than guessing from the status code alone. */
export const WORKER_OFF_MESSAGE = "Google Drive import isn't switched on yet";

/** Same ladder as EventMedia's, so two panels on one screen agree on a size. */
export const formatBytes = (n: number) => {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

export const messageFrom = async (res: Response, fallback: string) => {
  const said = await res.json().catch(() => null);
  return typeof said?.error === "string" && said.error ? said.error : fallback;
};

const POLL_MS = 5000;

const STATUS_LABEL: Record<ImportRow["status"], string> = {
  QUEUED: "Queued",
  RUNNING: "Copying",
  DONE: "Imported",
  FAILED: "Failed",
  CANCELLED: "Cancelled"
};

const isRunning = (row: ImportRow) => row.status === "QUEUED" || row.status === "RUNNING";

const fmtWhen = (iso: string) => {
  try {
    return new Date(iso).toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return iso;
  }
};

const pct = (part: number, whole: number) => {
  if (whole <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((part / whole) * 100)));
};

export type DriveImportProgressProps = {
  eventId: string;
  target: "MEDIA" | "ARTIFACTS";
  /** Required for ARTIFACTS: only this category's imports are shown. */
  artifactCategory?: ArtifactCategoryKey;
  /** Bumped by the parent after "Start import", to pick the new row up at once. */
  reloadToken?: number;
  /** Called when an import stops running, so the gallery/category can reload. */
  onFinished?: () => void;
  /** Extra classes on the panel — `di-panel-flush` when it is mounted inside a
   *  container that already has its own side padding. */
  className?: string;
};

export default function DriveImportProgress({
  eventId,
  target,
  artifactCategory,
  reloadToken = 0,
  onFinished,
  className
}: DriveImportProgressProps) {
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [error, setError] = useState("");
  /* A photographer session gets 403 from these routes. Nothing is rendered at
     all in that case — an error about an import panel they cannot use would be
     noise on a page that otherwise works for them. */
  const [forbidden, setForbidden] = useState(false);
  const [actingOn, setActingOn] = useState<string | null>(null);
  const [openFailures, setOpenFailures] = useState<Record<string, boolean>>({});

  /* Which imports were running at the last poll. The gallery is reloaded when
     one of them stops, not whenever a DONE row is present — otherwise every
     five seconds would reload the event for an import that finished last week. */
  const running = useRef<Set<string>>(new Set());
  /* Held in a ref so the polling effect does not restart each time the parent
     re-renders with a fresh closure. */
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/drive-imports?eventId=${encodeURIComponent(eventId)}`);
      if (res.status === 403) {
        setForbidden(true);
        return;
      }
      if (!res.ok) {
        setError(await messageFrom(res, "Could not load Drive imports."));
        return;
      }
      const data = await res.json();
      const all: ImportRow[] = Array.isArray(data.imports) ? data.imports : [];
      /* One panel per destination: the media panel must not show the import that
         is filling Customer Data, and a category tab shows only its own. */
      const mine = all.filter(
        (row) =>
          row.target === target &&
          (target === "MEDIA" || row.artifactCategory === artifactCategory)
      );
      setRows(mine);
      setError("");

      const stillRunning = new Set(mine.filter(isRunning).map((row) => row.id));
      let settled = false;
      for (const id of running.current) if (!stillRunning.has(id)) settled = true;
      running.current = stillRunning;
      if (settled) finishedRef.current?.();
    } catch {
      setError("Could not load Drive imports. Check your connection.");
    }
  }, [eventId, target, artifactCategory]);

  useEffect(() => {
    void load();
  }, [load, reloadToken]);

  /* Polling is keyed on whether anything is running, so a finished list settles
     to no requests at all. */
  const anyRunning = rows.some(isRunning);
  useEffect(() => {
    if (forbidden || !anyRunning) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [forbidden, anyRunning, load]);

  const act = async (id: string, what: "retry" | "cancel") => {
    setActingOn(id);
    setError("");
    try {
      const res = await fetch(`/api/drive-imports/${encodeURIComponent(id)}/${what}`, {
        method: "POST"
      });
      if (!res.ok) {
        setError(
          await messageFrom(
            res,
            what === "retry" ? "Could not retry those files." : "Could not cancel this import."
          )
        );
      } else {
        const data = await res.json().catch(() => null);
        /* The route answers 200 with a warning when the items are queued in the
           database but the Worker could not be reached — a delay, not a failure,
           and the daily cron picks them up. Said plainly rather than hidden. */
        if (typeof data?.warning === "string" && data.warning) setError(data.warning);
      }
      await load();
    } catch {
      setError("The server could not be reached. Try again.");
    } finally {
      setActingOn(null);
    }
  };

  if (forbidden || (rows.length === 0 && !error)) return null;

  return (
    <div className={className ? `di-panel ${className}` : "di-panel"}>
      <div className="di-panel-head">
        <span className="di-panel-title">Google Drive imports</span>
        {anyRunning && <span className="muted di-panel-note">Copying in the background</span>}
      </div>

      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}

      {rows.map((row) => {
        /* Files are "settled" rather than "done": a skipped file is accounted
           for and a failed one is not coming back without a retry, so counting
           only DONE would leave the bar short of 100% on a finished import. */
        const settled = row.doneCount + row.skippedCount + row.failedCount;
        const filePct = pct(settled, row.fileCount);
        const bytePct = row.totalBytes > 0 ? pct(row.doneBytes, row.totalBytes) : filePct;
        const where =
          row.target === "MEDIA"
            ? row.mediaFolder
              ? `Media · ${row.mediaFolder}`
              : "Media · event root"
            : "Artifacts";
        const busy = actingOn === row.id;
        const showing = openFailures[row.id] === true;
        /* A running import carrying an error is one whose enqueue never reached
           the importer: nothing failed, so there is no failure to list and no
           count to show, and without this the only control on offer was Cancel.
           The button re-queues what was never queued (the retry route picks
           those up as well as the FAILED ones). */
        const stalled = isRunning(row) && !!row.error;
        const canRetry = (row.failedCount > 0 || stalled) && row.status !== "CANCELLED";

        return (
          <div key={row.id} className={`di-row di-${row.status.toLowerCase()}`}>
            <div className="di-row-head">
              <span className="di-name" title={row.driveName}>
                {row.driveName}
              </span>
              <span className={`di-status di-status-${row.status.toLowerCase()}`}>
                {STATUS_LABEL[row.status]}
              </span>
            </div>

            <div className="di-meta">
              <span>{where}</span>
              <span>
                {row.fileCount} file{row.fileCount !== 1 ? "s" : ""} · {formatBytes(row.totalBytes)}
              </span>
              <span>{row.createdBy.name}</span>
              <span className="di-when">{fmtWhen(row.createdAt)}</span>
            </div>

            <div className="di-bars">
              <div className="di-bar-line">
                <span className="di-bar">
                  <span className="di-bar-fill" style={{ width: `${filePct}%` }} />
                </span>
                <span className="di-bar-label">
                  {row.doneCount} of {row.fileCount} copied
                  {row.skippedCount > 0 && ` · ${row.skippedCount} already here`}
                  {row.failedCount > 0 && ` · ${row.failedCount} failed`}
                </span>
              </div>
              <div className="di-bar-line">
                <span className="di-bar">
                  <span className="di-bar-fill di-bar-bytes" style={{ width: `${bytePct}%` }} />
                </span>
                <span className="di-bar-label">
                  {formatBytes(row.doneBytes)} of {formatBytes(row.totalBytes)}
                </span>
              </div>
            </div>

            {row.error && <p className="di-note">{row.error}</p>}

            {(row.failures.length > 0 || canRetry || isRunning(row)) && (
              <div className="di-row-actions">
                {row.failures.length > 0 && (
                  <button
                    className="link-button"
                    type="button"
                    onClick={() =>
                      setOpenFailures((prev) => ({ ...prev, [row.id]: !prev[row.id] }))
                    }
                  >
                    {showing ? "Hide failures" : `Show ${row.failures.length} failure${row.failures.length !== 1 ? "s" : ""}`}
                  </button>
                )}
                {canRetry && (
                  <button className="btn-outline di-btn" type="button" disabled={busy} onClick={() => void act(row.id, "retry")}>
                    {busy ? "Working…" : row.failedCount > 0 ? "Retry failed" : "Try again"}
                  </button>
                )}
                {isRunning(row) && (
                  <button className="btn-outline di-btn" type="button" disabled={busy} onClick={() => void act(row.id, "cancel")}>
                    {busy ? "Working…" : "Cancel"}
                  </button>
                )}
              </div>
            )}

            {showing && row.failures.length > 0 && (
              <ul className="di-failures">
                {row.failures.map((failure) => (
                  <li key={failure.itemId}>
                    <span className="di-failure-name">
                      {failure.relPath && <span className="di-failure-path">{failure.relPath}/</span>}
                      {failure.name}
                    </span>
                    <span className="di-failure-why">{failure.error ?? "Unknown error"}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
