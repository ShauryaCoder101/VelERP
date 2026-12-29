"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  claimBucket,
  claimProblem,
  claimRef,
  claimsTotal,
  countedClaims,
  decisionOf,
  rupees,
  stampDay,
  stampTime,
  wasEdited,
  type ClaimDecision,
  type ClaimRecord
} from "../../lib/claims";
import { deletedLine } from "./ClaimsTable";
import "./claims.css";

const NOT_LOADED = "The expense claims could not be loaded.";
const NOT_SAVED = "That change could not be saved. Please try again.";

/** Everybody's claims, or one event's, for whoever approves them. `claims` is null until a
    load has worked: a list that failed to load must never read as a list with nothing in it. */
export function useManagedClaims(eventId?: string) {
  const [claims, setClaims] = useState<ClaimRecord[] | null>(null);
  const [asOf, setAsOf] = useState<Date | null>(null);
  const [problem, setProblem] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string[]>([]);
  /* Per claim, so one refused approval does not put a message on every row. */
  const [refused, setRefused] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setProblem("");
    try {
      const response = await fetch(`/api/expense-claims${eventId ? `?event=${encodeURIComponent(eventId)}` : ""}`);
      if (!response.ok) {
        setProblem(await claimProblem(response, NOT_LOADED));
        return;
      }
      const data = await response.json();
      if (!Array.isArray(data)) throw new Error("not a list");
      setClaims(data);
      setRefused({});
      setAsOf(new Date());
    } catch {
      setProblem(NOT_LOADED);
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    load();
  }, [load]);

  /* Saving switches a control off and may take its row out of the list, and either one drops
     keyboard focus to the top of the page. This puts it back, or on the next row along. */
  const places = useRef<HTMLElement[]>([]);
  const comeBack = (from: HTMLElement | null | undefined) => {
    if (!from) return;
    const rows = [...(from.closest("table")?.querySelectorAll<HTMLElement>("select") ?? [])];
    const at = rows.indexOf(from);
    places.current = [from, ...rows.slice(at + 1), ...rows.slice(0, Math.max(at, 0)).reverse()];
  };
  useEffect(() => {
    if (loading || busy.length > 0) return;
    const wanted = places.current;
    places.current = [];
    if (!wanted.length || (document.activeElement && document.activeElement !== document.body)) return;
    (wanted.find((place) => place.isConnected) ?? document.querySelector("main"))?.focus({ preventScroll: true });
  }, [loading, busy]);

  const refresh = (from: HTMLElement | null | undefined) => {
    comeBack(from);
    load();
  };

  const setStatus = async (claim: ClaimRecord, status: ClaimDecision) => {
    const refuse = (why: string) => setRefused((prev) => ({ ...prev, [claim.id]: why }));
    setBusy((prev) => [...prev, claim.id]);
    refuse("");
    try {
      const response = await fetch(`/api/expense-claims/${claim.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, seen: claim.updatedAt })
      });
      if (!response.ok) {
        refuse(await claimProblem(response, NOT_SAVED));
        return;
      }
      const saved: ClaimRecord = await response.json();
      setClaims((prev) => prev && prev.map((one) => (one.id === saved.id ? saved : one)));
    } catch {
      refuse(NOT_SAVED);
    } finally {
      setBusy((prev) => prev.filter((id) => id !== claim.id));
    }
  };

  return { claims, asOf, problem, loading, busy, refused, comeBack, refresh, setStatus };
}

type Managed = ReturnType<typeof useManagedClaims>;

/** The Status cell of a claim its viewer can approve, reject or set back. */
export function ApprovalCell({ claim, managed }: { claim: ClaimRecord; managed: Managed }) {
  if (claim.deletedAt) return <span className="claim-deleted-by">{deletedLine(claim)}</span>;
  const decided = decisionOf(claim);
  const refused = managed.refused[claim.id];
  return (
    <>
      <select
        className="input select claim-status"
        value={claim.rejectedAt ? "REJECTED" : claim.status}
        /* A refresh on its way back would overwrite what is being saved. */
        disabled={managed.loading || managed.busy.includes(claim.id)}
        aria-label={`Status of claim ${claimRef(claim)}`}
        onChange={(event) => {
          managed.comeBack(event.target);
          managed.setStatus(claim, event.target.value as ClaimDecision);
        }}
      >
        <option value="INACTIVE">Pending</option>
        <option value="ACTIVE">Approved</option>
        <option value="REJECTED">Rejected</option>
      </select>
      {decided ? (
        <span className="cell-meta">
          {decided.by ?? "Someone"}, {stampDay(decided.at)}
        </span>
      ) : null}
      {refused ? (
        <div className="auth-error claim-refused" role="alert">
          {refused}{" "}
          <button
            className="link-button"
            type="button"
            disabled={managed.loading || managed.busy.length > 0}
            onClick={(event) => managed.refresh(event.currentTarget.closest("td")?.querySelector("select"))}
          >
            Reload
          </button>
        </div>
      ) : null}
    </>
  );
}

/** When the list was last read, and a way to read it again. */
export function RefreshLine({ managed }: { managed: Managed }) {
  if (!managed.claims) return null;
  return (
    <div className="claim-refresh">
      {managed.problem ? (
        <span key="problem" className="auth-error" role="alert">
          {managed.problem} Showing it as it was at {stampTime(managed.asOf!)}.
        </span>
      ) : (
        <span key="as-of" className="muted">As of {stampTime(managed.asOf!)}</span>
      )}
      <button
        className="btn-outline hover-text"
        type="button"
        disabled={managed.loading || managed.busy.length > 0}
        onClick={(event) => managed.refresh(event.currentTarget)}
      >
        {managed.loading ? "Refreshing…" : managed.problem ? "Try again" : "Refresh"}
      </button>
    </div>
  );
}

/** What stands in for the list until it has loaded, or when it could not be. The keys make the
    message a new element: an alert that takes over an existing one is not read out. */
export function ClaimsNotReady({ managed }: { managed: Managed }) {
  if (managed.problem) {
    return (
      <div key="problem" className="empty-state" role="alert">
        <p>{managed.problem}</p>
        <button className="btn-outline hover-text" type="button" onClick={(event) => managed.refresh(event.currentTarget)}>
          Try again
        </button>
      </div>
    );
  }
  return (
    <div key="loading" aria-hidden="true">
      <div className="skeleton skeleton-text long" />
      <div className="skeleton skeleton-text medium" />
      <div className="skeleton skeleton-text short" />
    </div>
  );
}

/** The line under a list's heading. It is there from the start, so that a screen reader is told
    when the loading is over: a line that only appears with the list is not read out. */
export function ClaimsLine({ managed, children }: { managed: Managed; children: ReactNode }) {
  return (
    <p className="muted" role="status">
      {managed.claims ? children : managed.problem ? null : "Loading…"}
    </p>
  );
}

/** The five figures an accountant starts from. */
export function ClaimStats({ claims, failed }: { claims: ClaimRecord[] | null; failed: boolean }) {
  const of = (bucket: string) => (claims ?? []).filter((claim) => claimBucket(claim) === bucket);
  const pending = of("pending");
  const edited = pending.filter((claim) => wasEdited(claim.history));
  const approved = of("approved");
  const rejected = of("rejected");
  const deleted = of("deleted");
  /* Rejected and deleted claims are left out of every total elsewhere, so theirs are added
     up here from the amounts alone. */
  const sumOf = (list: ClaimRecord[]) => claimsTotal(list.map((claim) => ({ items: claim.items })));
  const cards = [
    { label: "To approve", total: claimsTotal(pending), count: pending.length },
    { label: "Edited, to approve", total: claimsTotal(edited), count: edited.length },
    { label: "Approved", total: claimsTotal(approved), count: approved.length },
    { label: "Rejected", total: sumOf(rejected), count: rejected.length },
    { label: "Deleted", total: sumOf(deleted), count: deleted.length }
  ];
  return (
    <section className="stats-grid claim-stats">
      {cards.map((card) => (
        <div key={card.label} className="stat-card">
          <div className="stat-content">
            {claims ? (
              <div className="stat-value">{rupees(card.total)}</div>
            ) : failed ? (
              <div className="stat-value">—</div>
            ) : (
              <div className="skeleton skeleton-stat-value" />
            )}
            <div className="stat-label">{card.label}</div>
            {claims ? <div className="cell-meta">{expenses(card.count)}</div> : null}
          </div>
        </div>
      ))}
    </section>
  );
}

export const expenses = (count: number) => `${count} expense${count === 1 ? "" : "s"}`;

/** "3 expenses · ₹4,200 · 1 rejected · 1 deleted" */
export const summaryOf = (claims: ClaimRecord[]) => {
  const counted = countedClaims(claims);
  const rejected = claims.filter((claim) => claimBucket(claim) === "rejected").length;
  const deleted = claims.filter((claim) => claimBucket(claim) === "deleted").length;
  return [
    expenses(counted.length),
    rupees(claimsTotal(counted)),
    rejected ? `${rejected} rejected` : "",
    deleted ? `${deleted} deleted` : ""
  ]
    .filter(Boolean)
    .join(" · ");
};
