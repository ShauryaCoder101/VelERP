"use client";

import Link from "next/link";
import {
  claimAmount,
  claimBucket,
  claimChanges,
  claimEventName,
  countedClaims,
  rupees,
  stampDay,
  stampTime
} from "../../lib/claims";
import { CHANGE_LABELS } from "../components/ClaimChanges";
import { ClaimStats, ClaimsLine, ClaimsNotReady, useManagedClaims } from "../components/ManagedClaims";
import MyTasksPanel from "../components/MyTasksPanel";
import "../components/claims.css";

const ROWS = 6;

export default function AccountantDashboardPage() {
  const managed = useManagedClaims();
  const { claims } = managed;
  /* Whoever has waited longest comes first. The list arrives newest first. */
  const waiting = countedClaims(claims ?? [])
    .filter((claim) => claimBucket(claim) === "pending")
    .reverse();
  const changes = claimChanges(claims ?? []);

  return (
    <>
      <section className="page-header">
        <div>
          <h1>Accountant Dashboard</h1>
          <p>What needs approving, and what has changed.</p>
        </div>
      </section>

      <ClaimStats claims={claims} failed={Boolean(managed.problem)} />

      <MyTasksPanel base="/accountant" />

      <section className="grid-two">
        <div className="panel">
          <div className="panel-header claims-header">
            <div>
              <h2>Waiting for approval</h2>
              <ClaimsLine managed={managed}>Longest wait first</ClaimsLine>
            </div>
            <Link href="/accountant/claim-management?show=pending" className="hover-text muted">
              {waiting.length > ROWS ? `See all ${waiting.length} →` : "Open the list →"}
            </Link>
          </div>
          <div className="panel-body">
            {!claims ? (
              <ClaimsNotReady managed={managed} />
            ) : waiting.length === 0 ? (
              <div className="empty-state">Nothing is waiting for approval.</div>
            ) : (
              <ul className="claim-brief">
                {waiting.slice(0, ROWS).map((claim) => (
                  <li key={claim.id}>
                    <div>
                      {claim.user.name}
                      <div className="cell-meta">{claimEventName(claim)}</div>
                    </div>
                    <div className="claim-brief-end">
                      <strong>{rupees(claimAmount(claim))}</strong>
                      <div className="cell-meta">Filed {stampDay(claim.submittedAt)}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <div className="panel">
          <div className="panel-header claims-header">
            <div>
              <h2>Latest changes</h2>
              <ClaimsLine managed={managed}>Every change to an expense, newest first</ClaimsLine>
            </div>
            <Link href="/accountant/claim-management?view=changes" className="hover-text muted">
              See all changes →
            </Link>
          </div>
          <div className="panel-body">
            {!claims ? (
              <ClaimsNotReady managed={managed} />
            ) : changes.length === 0 ? (
              <div className="empty-state">Nobody has filed an expense yet.</div>
            ) : (
              <ul className="claim-brief">
                {changes.slice(0, ROWS).map(({ id, at, by, kind, change, claim }) => (
                  <li key={id}>
                    <div>
                      <span className={`claim-kind claim-kind-${kind}`}>{CHANGE_LABELS[kind]}</span>{" "}
                      {kind === "edited" ? change : `${claim.user.name}, ${claimEventName(claim)}`}
                      <div className="cell-meta">
                        {by} · {stampTime(at)}
                      </div>
                    </div>
                    <div className="claim-brief-end">
                      <strong>{rupees(claimAmount(claim))}</strong>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>
    </>
  );
}
