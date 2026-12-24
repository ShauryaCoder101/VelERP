"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import {
  claimAmount,
  claimDay,
  claimProblem,
  claimStatusLabel,
  claimsTotal,
  rupees,
  stampDay,
  type ClaimRecord
} from "../../lib/claims";
import { useSubmitLock } from "../../lib/use-submit-lock";
import BillButtons from "./BillButtons";
import ClaimHistory from "./ClaimHistory";
import { useDialogShell } from "./DialogShell";
import ExpenseEditDialog, { type EventOption } from "./ExpenseEditDialog";
import "./claims.css";

type Bucket = "all" | "pending" | "approved" | "deleted";

const BUCKETS: { key: Bucket; label: string }[] = [
  { key: "all", label: "All" },
  { key: "pending", label: "Pending" },
  { key: "approved", label: "Approved" },
  { key: "deleted", label: "Deleted" }
];

const bucketOf = (claim: ClaimRecord): Exclude<Bucket, "all"> =>
  claim.deletedAt ? "deleted" : claim.status === "ACTIVE" ? "approved" : "pending";

/** The event this claim is against, falling back to the name stored on the item. */
const eventNameOf = (claim: ClaimRecord) =>
  claim.event?.eventName || claim.items.find((item) => item.eventName.trim())?.eventName.trim() || "—";

const matches = (claim: ClaimRecord, query: string) => {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const haystack = [
    eventNameOf(claim),
    claim.event?.companyName ?? "",
    ...claim.items.map((item) => `${item.type} ${item.location} ${item.amount} ${claimDay(item.date)}`),
    String(claimAmount(claim))
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(needle);
};

/* A claim can hold several expenses, so each cell lists one line per expense. */
const Lines = ({ values, strike }: { values: string[]; strike?: boolean }) => (
  <>
    {values.map((value, index) => (
      <div key={index} className={strike ? "claim-strike" : undefined}>
        {value || "—"}
      </div>
    ))}
  </>
);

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
          {eventNameOf(claim)} · {rupees(claimAmount(claim))}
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
  const [pick, setPick] = useState<Bucket>("all");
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

  /* Caught before it reaches the edit dialog a bill was opened from, which would close too. */
  useEffect(() => {
    if (!previewUrl) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setPreviewUrl(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [previewUrl]);

  const counts = useMemo(() => {
    const tally: Record<Bucket, number> = { all: 0, pending: 0, approved: 0, deleted: 0 };
    (claims ?? []).forEach((claim) => {
      tally.all += 1;
      tally[bucketOf(claim)] += 1;
    });
    return tally;
  }, [claims]);

  const shown = useMemo(
    () => (claims ?? []).filter((claim) => (pick === "all" || bucketOf(claim) === pick) && matches(claim, query)),
    [claims, pick, query]
  );

  const replace = (updated: ClaimRecord) =>
    setClaims((prev) => (prev ?? []).map((claim) => (claim.id === updated.id ? updated : claim)));

  const pendingTotal = claimsTotal((claims ?? []).filter((claim) => bucketOf(claim) === "pending"));
  const approvedTotal = claimsTotal((claims ?? []).filter((claim) => bucketOf(claim) === "approved"));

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
            {BUCKETS.map((entry) => (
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
          <div className="table-wrap">
            <table className="claims-table claim-mine-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Event</th>
                  <th>Type</th>
                  <th>Location</th>
                  <th>Amount</th>
                  <th>Bills</th>
                  <th>Status</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {shown.map((claim) => {
                  const gone = Boolean(claim.deletedAt);
                  const pending = !gone && claim.status === "INACTIVE";
                  return (
                    <tr key={claim.id} className={gone ? "claim-deleted" : undefined}>
                      <td className="claim-date">
                        <Lines values={claim.items.map((item) => claimDay(item.date))} strike={gone} />
                        <span className="cell-meta">Filed {stampDay(claim.submittedAt)}</span>
                      </td>
                      <td>
                        <span className={gone ? "claim-strike" : undefined}>{eventNameOf(claim)}</span>
                        <ClaimHistory
                          history={claim.history}
                          removedFiles={claim.removedFiles}
                          onPreview={setPreviewUrl}
                        />
                      </td>
                      <td className="muted">
                        <Lines values={claim.items.map((item) => item.type)} strike={gone} />
                      </td>
                      <td className="muted">
                        <Lines values={claim.items.map((item) => item.location)} strike={gone} />
                      </td>
                      <td>
                        <span className={gone ? "claim-strike" : undefined} style={{ fontWeight: 600 }}>
                          {rupees(claimAmount(claim))}
                        </span>
                      </td>
                      <td>
                        <BillButtons attachments={claim.attachments} onPreview={setPreviewUrl} />
                      </td>
                      <td>
                        <span className={`status-pill ${claim.status === "ACTIVE" && !gone ? "active" : "inactive"}`}>
                          {claimStatusLabel(claim)}
                        </span>
                        {gone ? (
                          <span className="claim-deleted-by">
                            Deleted by {claim.deletedBy?.name?.trim() || "someone"} on {stampDay(claim.deletedAt!)}
                          </span>
                        ) : null}
                      </td>
                      <td>
                        {pending ? (
                          <div className="claim-row-actions">
                            <button
                              className="btn-outline hover-text"
                              type="button"
                              onClick={() => setEditing(claim.id)}
                            >
                              Edit
                            </button>
                            <button className="btn-outline hover-text" type="button" onClick={() => setDeleting(claim.id)}>
                              Delete
                            </button>
                          </div>
                        ) : gone ? null : (
                          <span className="muted">To change it, ask the accountant to set it back to Pending</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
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

      {/* Image bills, shown the way the accountant's claim management page shows them. */}
      {previewUrl ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Bill" onClick={() => setPreviewUrl(null)}>
          <div className="modal-card claim-preview" onClick={(event) => event.stopPropagation()}>
            <div className="claim-preview-bar">
              <h3>Bill</h3>
              <div className="claim-preview-actions">
                <a href={previewUrl} target="_blank" rel="noopener noreferrer" className="btn-outline hover-text">
                  Open full size
                </a>
                <a href={previewUrl} download className="btn-outline hover-text">
                  Download
                </a>
                <button className="btn-outline hover-text" type="button" autoFocus onClick={() => setPreviewUrl(null)}>
                  Close
                </button>
              </div>
            </div>
            <img src={previewUrl} alt="Bill" className="claim-preview-image" />
          </div>
        </div>
      ) : null}
    </section>
  );
}
