"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import {
  claimAmount,
  claimBucket,
  claimEventName,
  claimProblem,
  claimStatusLabel,
  claimText,
  claimsTotal,
  decisionOf,
  hasWords,
  rupees,
  stampDay,
  type ClaimBucket,
  type ClaimRecord
} from "../../lib/claims";
import { useSubmitLock } from "../../lib/use-submit-lock";
import BillPreview from "./BillPreview";
import ClaimsTable, { deletedLine } from "./ClaimsTable";
import { useDialogShell } from "./DialogShell";
import ExpenseEditDialog, { type EventOption } from "./ExpenseEditDialog";
import "./claims.css";

type Pick = "all" | ClaimBucket;

const PICKS: { key: Pick; label: string }[] = [
  { key: "all", label: "All" },
  { key: "pending", label: "Pending" },
  { key: "approved", label: "Approved" },
  { key: "rejected", label: "Rejected" },
  { key: "deleted", label: "Deleted" }
];

function DeleteDialog({
  claim,
  onClose,
  onDeleted
}: {
  claim: ClaimRecord;
  onClose: () => void;
  onDeleted: (updated: ClaimRecord) => void;
}) {
  const [error, setError] = useState("");
  const { busy, run } = useSubmitLock();
  const titleId = useId();

  const { cardRef, tryClose } = useDialogShell({ busy, dirty: false, onClose });

  const remove = () =>
    run(async () => {
      setError("");
      let response: Response;
      try {
        response = await fetch(`/api/expense-claims/${claim.id}`, { method: "DELETE" });
      } catch {
        setError("Could not reach the server. Check your connection and try again.");
        return;
      }
      if (!response.ok) {
        setError(await claimProblem(response, "This expense could not be deleted. Please try again."));
        return;
      }
      const updated = (await response.json().catch(() => null)) as ClaimRecord | null;
      if (!updated?.id) {
        setError("This expense could not be deleted. Please try again.");
        return;
      }
      onDeleted(updated);
    });

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={tryClose}>
      <div className="modal-card" ref={cardRef} onClick={(event) => event.stopPropagation()}>
        <h3 id={titleId}>Delete this expense?</h3>
        <p className="muted">
          {claimEventName(claim)} · {rupees(claimAmount(claim))}
        </p>
        <p>
          It stays on record with a line through it, so everyone can see it was filed and then
          deleted. It is taken out of the totals and nobody will be paid for it.
        </p>
        {error ? (
          <p className="auth-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="modal-actions">
          <button className="btn-outline hover-text" type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn-danger" type="button" onClick={remove} disabled={busy}>
            {busy ? "Deleting…" : "Delete expense"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Everything one person has ever filed, newest first: approved and deleted claims included. */
export default function MyExpenses({ events, onFileOne }: { events: EventOption[]; onFileOne: () => void }) {
  const [claims, setClaims] = useState<ClaimRecord[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [pick, setPick] = useState<Pick>("all");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    setClaims(null);
    try {
      const response = await fetch("/api/expense-claims?mine=1");
      if (!response.ok) throw new Error("not ok");
      const data = (await response.json()) as ClaimRecord[];
      setClaims(Array.isArray(data) ? data : []);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const closePreview = useCallback(() => setPreviewUrl(null), []);

  const counts = useMemo(() => {
    const tally: Record<Pick, number> = { all: 0, pending: 0, approved: 0, rejected: 0, deleted: 0 };
    (claims ?? []).forEach((claim) => {
      tally.all += 1;
      tally[claimBucket(claim)] += 1;
    });
    return tally;
  }, [claims]);

  const shown = useMemo(
    () => (claims ?? []).filter((claim) => (pick === "all" || claimBucket(claim) === pick) && hasWords(claimText(claim), query)),
    [claims, pick, query]
  );

  const replace = (updated: ClaimRecord) =>
    setClaims((prev) => (prev ?? []).map((claim) => (claim.id === updated.id ? updated : claim)));

  const pendingTotal = claimsTotal((claims ?? []).filter((claim) => claimBucket(claim) === "pending"));
  const approvedTotal = claimsTotal((claims ?? []).filter((claim) => claimBucket(claim) === "approved"));

  const editClaim = claims?.find((claim) => claim.id === editing) ?? null;
  const deleteClaim = claims?.find((claim) => claim.id === deleting) ?? null;

  return (
    <section className="panel">
      <div className="panel-header claims-header">
        <div>
          <h2>My expenses</h2>
          <p className="muted">
            {claims
              ? `${rupees(pendingTotal)} waiting to be approved · ${rupees(approvedTotal)} approved.`
              : "Everything you have filed, newest first."}
          </p>
        </div>
      </div>

      {claims && claims.length > 0 ? (
        <>
          <div className="claim-picks">
            {PICKS.map((entry) => (
              <button
                key={entry.key}
                type="button"
                className="claim-pick"
                aria-pressed={pick === entry.key}
                onClick={() => setPick(entry.key)}
              >
                {entry.label} <span className="claim-pick-count">{counts[entry.key]}</span>
              </button>
            ))}
          </div>
          <div className="claim-tools">
            <input
              className="input claim-search"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search an event, type, place or amount"
              aria-label="Search my expenses"
            />
          </div>
        </>
      ) : null}

      <div className="panel-body">
        {failed ? (
          <div className="empty-state">
            <p>Your expenses could not be loaded.</p>
            <button className="btn-outline hover-text" type="button" onClick={load}>
              Try again
            </button>
          </div>
        ) : !claims ? (
          <div aria-live="polite">
            <div className="skeleton skeleton-text long" />
            <div className="skeleton skeleton-text medium" />
            <div className="skeleton skeleton-text short" />
          </div>
        ) : claims.length === 0 ? (
          <div className="empty-state">
            <p>You have not filed any expenses yet.</p>
            <button className="btn-primary" type="button" onClick={onFileOne}>
              File your first claim
            </button>
          </div>
        ) : shown.length === 0 ? (
          <div className="empty-state">No expense matches that.</div>
        ) : (
          <ClaimsTable
            claims={shown}
            onPreview={setPreviewUrl}
            status={(claim) => {
              const bucket = claimBucket(claim);
              const rejected = bucket === "rejected" ? decisionOf(claim) : null;
              return (
                <>
                  <span className={`status-pill ${bucket === "approved" ? "active" : bucket === "rejected" ? "rejected" : "inactive"}`}>
                    {claimStatusLabel(claim)}
                  </span>
                  {claim.deletedAt ? <span className="claim-deleted-by">{deletedLine(claim)}</span> : null}
                  {bucket === "rejected" ? (
                    <span className="claim-rejected-note">
                      {rejected ? `Rejected by ${rejected.by ?? "Someone"}, ${stampDay(rejected.at)}` : "Rejected"}
                    </span>
                  ) : null}
                </>
              );
            }}
            actions={(claim) => {
              const bucket = claimBucket(claim);
              if (bucket === "deleted") return null;
              if (bucket === "approved") {
                return <span className="muted">To change it, ask the accountant to set it back to Pending</span>;
              }
              return (
                <div className="claim-row-actions">
                  <button className="btn-outline hover-text" type="button" onClick={() => setEditing(claim.id)}>
                    Edit
                  </button>
                  <button className="btn-outline hover-text" type="button" onClick={() => setDeleting(claim.id)}>
                    Delete
                  </button>
                  {bucket === "rejected" ? (
                    <span className="claim-rejected-note">Editing it sends it for approval again.</span>
                  ) : null}
                </div>
              );
            }}
          />
        )}
      </div>

      {editClaim ? (
        <ExpenseEditDialog
          claim={editClaim}
          events={events}
          onPreview={setPreviewUrl}
          onClose={() => setEditing(null)}
          onSaved={(updated) => {
            replace(updated);
            setEditing(null);
          }}
        />
      ) : null}

      {deleteClaim ? (
        <DeleteDialog
          claim={deleteClaim}
          onClose={() => setDeleting(null)}
          onDeleted={(updated) => {
            replace(updated);
            setDeleting(null);
          }}
        />
      ) : null}

      {previewUrl ? <BillPreview url={previewUrl} onClose={closePreview} /> : null}
    </section>
  );
}
