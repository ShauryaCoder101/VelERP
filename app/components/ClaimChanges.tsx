"use client";

import {
  claimAmount,
  claimEventName,
  claimRef,
  claimStatusLabel,
  rupees,
  stampTime,
  type ChangeKind,
  type ClaimChange,
  type ClaimRecord
} from "../../lib/claims";
import "./claims.css";

export const CHANGE_LABELS: Record<ChangeKind, string> = {
  filed: "Filed",
  edited: "Edited",
  approved: "Approved",
  back: "Set back",
  rejected: "Rejected",
  deleted: "Deleted",
  event: "Event deleted"
};

/* "Approved" under a pill that says Approved is the same word twice. */
const details = (change: ClaimChange) => (change.kind === "edited" || change.kind === "event" ? change.change : "");

/** One line for each thing that happened to an expense: what, by whom, when. */
export default function ClaimChanges({ changes, onOpen }: { changes: ClaimChange[]; onOpen: (claim: ClaimRecord) => void }) {
  return (
    <div className="table-wrap">
      <table className="claims-table claim-mine-table">
        <thead>
          <tr>
            <th>When</th>
            <th>What happened</th>
            <th>Done by</th>
            <th>Whose expense</th>
            <th>Event</th>
            <th>Amount now</th>
            <th>Status now</th>
            <th aria-label="Open" />
          </tr>
        </thead>
        <tbody>
          {changes.map((change) => {
            const { claim } = change;
            return (
              <tr key={change.id}>
                <td className="claim-date">{stampTime(change.at)}</td>
                <td className="claim-what">
                  <span className={`claim-kind claim-kind-${change.kind}`}>{CHANGE_LABELS[change.kind]}</span>
                  {details(change) ? <div className="claim-details">{details(change)}</div> : null}
                </td>
                <td>{change.by}</td>
                <td>{claim.user.name}</td>
                <td>{claimEventName(claim)}</td>
                <td style={{ fontWeight: 600 }}>{rupees(claimAmount(claim))}</td>
                <td>{claimStatusLabel(claim)}</td>
                <td>
                  <button
                    className="link-button hover-text"
                    type="button"
                    aria-label={`Open expense ${claimRef(claim)}`}
                    onClick={() => onOpen(claim)}
                  >
                    Open
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
