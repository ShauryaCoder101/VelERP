"use client";

import { useId, useState } from "react";
import type { ArtifactCategoryKey } from "../../lib/event-artifacts";
import {
  formatBytes,
  messageFrom,
  WORKER_OFF_MESSAGE,
  type ImportRow
} from "./DriveImportProgress";
import "./drive-import.css";

/* "Import from Google Drive" — paste a link, see what is in it, start the copy.
 *
 * The dialog's whole job is to let somebody commit to a 50 GB folder knowing
 * what they are committing to. Nothing is written until "Start import": "Check"
 * calls the read-only preview, which lists the folder and compares it against
 * what the event already holds, so the employee sees "120 files · 108 already
 * imported · 12 to copy (4.2 GB)" BEFORE the queue is handed anything.
 *
 * Two checks and one start, and then the browser is finished — the copy happens
 * in a Cloudflare Worker, so this can be closed and DriveImportProgress is what
 * reports on it afterwards. That is why there is no progress here: showing it in
 * a modal would suggest the modal has to stay open.
 *
 * The figures are a PREVIEW in the strict sense. /api/drive-imports lists the
 * folder again and decides for itself what is new, because the preview's answer
 * came back to a browser; what is shown here is what the employee judges by, not
 * what the server acts on.
 */

type Props = {
  eventId: string;
  target: "MEDIA" | "ARTIFACTS";
  /** Required for ARTIFACTS — the category tab the button sits in. */
  artifactCategory?: ArtifactCategoryKey;
  /** That category's label, for the sentence in the dialog. */
  categoryLabel?: string;
  /** Existing folders in this event, offered as suggestions for MEDIA. */
  folders?: string[];
  /** Fired after a successful start, with the new row if the server returned one. */
  onStarted?: (row: ImportRow | null) => void;
  className?: string;
};

type Preview = {
  driveName: string;
  driveKind: "folder" | "file";
  mediaFolder: string | null;
  fileCount: number;
  totalBytes: number;
  alreadyImported: number;
  toImport: number;
  bytesToImport: number;
  sample: { name: string; relPath: string; size: number | null; alreadyImported: boolean }[];
};

export default function DriveImportDialog({
  eventId,
  target,
  artifactCategory,
  categoryLabel,
  folders = [],
  onStarted,
  className
}: Props) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  /* The folder the files land in, for MEDIA. Seeded from the preview's own
     answer (already sanitised the way the key will be) so what is shown is what
     is used, and editable because the Drive folder's name is a guess at best. */
  const [folder, setFolder] = useState("");
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  /* The server has told us the feature is not deployed. Both buttons go quiet:
     offering "Check" again would just produce the same 503. */
  const [switchedOff, setSwitchedOff] = useState(false);

  const folderListId = useId();

  const close = () => {
    if (checking || starting) return;
    setOpen(false);
    setUrl("");
    setPreview(null);
    setFolder("");
    setError("");
    setNotice("");
    setSwitchedOff(false);
  };

  /* Editing the link throws the preview away. The figures below the field
     describe the folder that was checked, and leaving them under a different
     link is the one way this dialog could mislead somebody into starting a copy
     they did not read. */
  const onUrlChange = (next: string) => {
    setUrl(next);
    setPreview(null);
    setFolder("");
    setError("");
    setNotice("");
  };

  const body = () => ({
    eventId,
    url: url.trim(),
    target,
    artifactCategory: target === "ARTIFACTS" ? artifactCategory : undefined,
    /* Only sent once there is a value to send: the routes treat an absent
       mediaFolder as "not stated" and default it to the Drive folder's name,
       which is exactly what should happen before the preview has answered. */
    mediaFolder: target === "MEDIA" && preview ? folder : undefined
  });

  const handleCheck = async () => {
    if (!url.trim()) {
      setError("Paste a Google Drive link");
      return;
    }
    setChecking(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/drive-imports/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body())
      });
      if (!res.ok) {
        const said = await messageFrom(res, "Could not read that Drive folder.");
        setError(said);
        if (res.status === 503) setSwitchedOff(true);
        return;
      }
      const data = (await res.json()) as Preview;
      setPreview(data);
      setFolder(data.mediaFolder ?? "");
    } catch {
      setError("The server could not be reached. Try again.");
    } finally {
      setChecking(false);
    }
  };

  const handleStart = async () => {
    setStarting(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/drive-imports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body())
      });
      if (!res.ok) {
        const said = await messageFrom(res, "Could not start the import.");
        setError(said);
        if (res.status === 503) setSwitchedOff(true);
        return;
      }
      const data = await res.json().catch(() => null);
      onStarted?.((data?.import as ImportRow | undefined) ?? null);
      /* The import exists either way; a warning means the Worker could not be
         reached to queue it and the daily cron will. Reported rather than
         swallowed, because it explains a panel that sits at "Queued". */
      if (typeof data?.warning === "string" && data.warning) {
        setNotice(`Import created, but: ${data.warning}`);
        setPreview(null);
        return;
      }
      close();
    } catch {
      setError("The server could not be reached. Try again.");
    } finally {
      setStarting(false);
    }
  };

  const busy = checking || starting;
  /* Nothing left to copy. The route handles this perfectly well — it writes the
     import and settles it immediately — but the honest button is "Close". */
  const nothingToDo = preview !== null && preview.toImport === 0;

  const suggestions = [...new Set(folders.filter(Boolean))].sort();

  return (
    <>
      <button
        className={className ?? "btn-outline"}
        type="button"
        onClick={() => setOpen(true)}
      >
        Import from Google Drive
      </button>

      {open && (
        <div className="modal-overlay" onClick={close}>
          <div className="modal-card di-modal" onClick={(e) => e.stopPropagation()}>
            <div className="claims-header">
              <h3>Import from Google Drive</h3>
              <button className="link-button" type="button" onClick={close} disabled={busy}>
                Close
              </button>
            </div>

            <p className="muted di-intro">
              {target === "MEDIA"
                ? "Paste a Drive folder or file link. The files are copied straight from Google Drive into Velocity's storage — you can close this page once the import has started."
                : `Paste a Drive folder or file link. The files are copied straight into ${categoryLabel ?? "this category"} and filed by type — you can close this page once the import has started.`}
            </p>

            <label className="auth-label" htmlFor={`${folderListId}-url`}>
              Google Drive link
            </label>
            <input
              id={`${folderListId}-url`}
              className="input"
              type="url"
              inputMode="url"
              placeholder="https://drive.google.com/drive/folders/…"
              value={url}
              disabled={busy}
              onChange={(e) => onUrlChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !busy && !preview) {
                  e.preventDefault();
                  void handleCheck();
                }
              }}
            />
            <p className="muted di-hint">
              The folder has to be shared — either &ldquo;Anyone with the link&rdquo;, or with Velocity&rsquo;s
              importer account.
            </p>

            {error && (
              <p className="auth-error" role="alert">
                {error}
                {switchedOff && error.includes(WORKER_OFF_MESSAGE) && (
                  <span className="di-off-note">
                    The importer has not been deployed for this environment yet. Upload the files by hand for
                    now.
                  </span>
                )}
              </p>
            )}

            {notice && <p className="muted di-notice">{notice}</p>}

            {preview && (
              <div className="di-preview">
                <div className="di-preview-head">
                  <span className="di-preview-name" title={preview.driveName}>
                    {preview.driveName}
                  </span>
                  <span className="muted">
                    {preview.driveKind === "folder" ? "Drive folder" : "Drive file"}
                  </span>
                </div>

                <dl className="di-figures">
                  <div>
                    <dt>Files</dt>
                    <dd>{preview.fileCount}</dd>
                  </div>
                  <div>
                    <dt>Total size</dt>
                    <dd>{formatBytes(preview.totalBytes)}</dd>
                  </div>
                  <div>
                    <dt>Already imported</dt>
                    <dd>{preview.alreadyImported}</dd>
                  </div>
                  <div>
                    <dt>To copy</dt>
                    <dd>
                      {preview.toImport}
                      {preview.toImport > 0 && (
                        <span className="di-figure-sub"> · {formatBytes(preview.bytesToImport)}</span>
                      )}
                    </dd>
                  </div>
                </dl>

                {nothingToDo && (
                  <p className="muted di-hint">
                    Every file in this folder is already in the event. Nothing would be copied.
                  </p>
                )}

                {preview.sample.length > 0 && (
                  <ul className="di-sample">
                    {preview.sample.map((file, at) => (
                      <li key={`${file.relPath}/${file.name}/${at}`}>
                        <span className="di-sample-name">
                          {file.relPath && <span className="di-sample-path">{file.relPath}/</span>}
                          {file.name}
                        </span>
                        <span className="di-sample-size">
                          {file.size === null ? "Google file" : formatBytes(file.size)}
                        </span>
                        <span className="di-sample-state">
                          {file.alreadyImported ? "Already here" : "Will copy"}
                        </span>
                      </li>
                    ))}
                    {preview.fileCount > preview.sample.length && (
                      <li className="di-sample-more muted">
                        and {preview.fileCount - preview.sample.length} more
                      </li>
                    )}
                  </ul>
                )}

                {target === "MEDIA" ? (
                  <>
                    <label className="auth-label" htmlFor={`${folderListId}-folder`}>
                      Folder in this event
                    </label>
                    <input
                      id={`${folderListId}-folder`}
                      className="input"
                      type="text"
                      list={suggestions.length > 0 ? folderListId : undefined}
                      placeholder="Leave empty for the event root"
                      value={folder}
                      disabled={busy}
                      onChange={(e) => setFolder(e.target.value)}
                    />
                    {suggestions.length > 0 && (
                      <datalist id={folderListId}>
                        {suggestions.map((name) => (
                          <option key={name} value={name} />
                        ))}
                      </datalist>
                    )}
                    <p className="muted di-hint">
                      Sub-folders inside the Drive folder are kept underneath this one.
                    </p>
                  </>
                ) : (
                  <p className="muted di-hint">
                    These files go into {categoryLabel ?? "this category"} and are filed into type folders
                    automatically, the same way a dropped folder is.
                  </p>
                )}
              </div>
            )}

            <div className="modal-actions">
              <button className="btn-outline" type="button" onClick={close} disabled={busy}>
                Close
              </button>
              {!preview ? (
                <button
                  className="btn-primary"
                  type="button"
                  onClick={() => void handleCheck()}
                  disabled={busy || switchedOff || !url.trim()}
                >
                  {checking ? "Checking…" : "Check"}
                </button>
              ) : (
                <button
                  className="btn-primary"
                  type="button"
                  onClick={() => void handleStart()}
                  disabled={busy || switchedOff || nothingToDo}
                >
                  {starting
                    ? "Starting…"
                    : `Start import${preview.toImport > 0 ? ` (${preview.toImport})` : ""}`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
