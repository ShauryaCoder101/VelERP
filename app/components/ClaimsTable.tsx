"use client";

import type { ReactNode } from "react";
import {
  claimAmount,
  claimBucket,
  claimDay,
  claimEventName,
  claimRef,
  rupees,
  stampDay,
  wasEdited,
  type ClaimRecord
} from "../../lib/claims";
import BillButtons from "./BillButtons";
import ClaimHistory from "./ClaimHistory";
import "./claims.css";

/* A claim can hold several expenses, so each cell lists one line per expense. */
const Lines = ({ values }: { values: string[] }) => (
  <>
    {values.map((value, index) => (
      <div key={index} className="claim-strike">
        {value || "—"}
      </div>
    ))}
  </>
);

export const deletedLine = (claim: ClaimRecord) =>
  `Deleted by ${claim.deletedBy?.name?.trim() || "someone"} on ${stampDay(claim.deletedAt!)}`;

type Props = {
  claims: ClaimRecord[];
  onPreview: (signedUrl: string) => void;
  status: (claim: ClaimRecord) => ReactNode;
  actions?: (claim: ClaimRecord) => ReactNode;
  /** For an approver: whose claim it is, its number, and a mark on one changed since it was filed. */
  approver?: boolean;
  hidePerson?: boolean;
  hideEvent?: boolean;
};

export default function ClaimsTable({ claims, onPreview, status, actions, approver, hidePerson, hideEvent }: Props) {
  const showPerson = approver && !hidePerson;
  const history = (claim: ClaimRecord) => (
    <ClaimHistory history={claim.history} removedFiles={claim.removedFiles} onPreview={onPreview} />
  );
  return (
    <div className="table-wrap">
      <table className="claims-table claim-mine-table">
        <thead>
          <tr>
            <th>Date</th>
            {showPerson ? <th>Filed by</th> : null}
            {hideEvent ? null : <th>Event</th>}
            <th>Type</th>
            <th>Location</th>
            <th>Amount</th>
            <th>Bills</th>
            <th>Status</th>
            {actions ? <th aria-label="Actions" /> : null}
          </tr>
        </thead>
        <tbody>
          {claims.map((claim) => (
            <tr key={claim.id} className={claim.deletedAt ? "claim-deleted" : undefined}>
              <td className="claim-date">
                <Lines values={claim.items.map((item) => claimDay(item.date))} />
                <span className="cell-meta">Filed {stampDay(claim.submittedAt)}</span>
                {approver ? <span className="cell-meta claim-ref">{claimRef(claim)}</span> : null}
              </td>
              {showPerson ? (
                <td>
                  <span className="claim-strike">{claim.user.name}</span>
                  {claim.user.status === "INACTIVE" ? <span className="cell-meta">No longer with the company</span> : null}
                </td>
              ) : null}
              {hideEvent ? null : (
                <td>
                  <span className="claim-strike">{claimEventName(claim)}</span>
                  {history(claim)}
                </td>
              )}
              <td className="muted">
                <Lines values={claim.items.map((item) => item.type)} />
                {hideEvent ? history(claim) : null}
              </td>
              <td className="muted">
                <Lines values={claim.items.map((item) => item.location)} />
              </td>
              <td>
                <span className="claim-strike" style={{ fontWeight: 600 }}>
                  {rupees(claimAmount(claim))}
                </span>
                {claim.items.length > 1 ? (
                  <span className="cell-meta">{claim.items.map((item) => rupees(item.amount)).join(" + ")}</span>
                ) : null}
                {approver && claimBucket(claim) === "pending" && wasEdited(claim.history) ? (
                  <span className="cell-meta">Edited</span>
                ) : null}
              </td>
              <td>
                <BillButtons attachments={claim.attachments} onPreview={onPreview} />
              </td>
              <td>{status(claim)}</td>
              {actions ? <td>{actions(claim)}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
