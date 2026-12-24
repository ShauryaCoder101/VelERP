"use client";

import type { ClaimFile, ClaimHistoryEntry } from "../../lib/claims";
import BillButtons from "./BillButtons";
import "./claims.css";

const atText = (at: string) =>
  new Date(at).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });

/** What has happened to a claim since it was filed. Shows nothing for one nobody has touched. */
export default function ClaimHistory({
  history,
  removedFiles,
  onPreview
}: {
  history: ClaimHistoryEntry[];
  removedFiles: ClaimFile[];
  onPreview: (signedUrl: string) => void;
}) {
  if (history.length === 0) return null;
  return (
    <details className="claim-history">
      <summary>History ({history.length})</summary>
      <ol>
        {history.map((entry) => (
          <li key={entry.id}>
            {entry.change}
            <div className="muted">
              {entry.by ?? "Someone"} · {atText(entry.at)}
            </div>
          </li>
        ))}
      </ol>
      {removedFiles.length > 0 ? (
        <div className="claim-history-files">
          <span className="muted">Files taken off:</span>
          <BillButtons attachments={removedFiles} onPreview={onPreview} />
        </div>
      ) : null}
    </details>
  );
}
