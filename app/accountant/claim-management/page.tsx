"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import BillButtons from "../../components/BillButtons";
import ClaimHistory from "../../components/ClaimHistory";
import {
  claimAmount,
  claimProblem,
  claimsTotal,
  countedClaims,
  rupees,
  stampDay,
  wasEdited,
  type ClaimRecord,
  type ClaimStatus
} from "../../../lib/claims";
import "../../components/claims.css";

type TeamMember = {
  id: string;
  name: string;
  email: string;
  role: string;
};

/* One collapsible group on this page. Built from the claims themselves as well as
   the team list so that a claim never becomes unreachable. */
type ClaimantGroup = {
  id: string;
  name: string;
  email: string;
  departed: boolean;
};

const STATUS_OPTIONS: { value: ClaimStatus; label: string }[] = [
  { value: "INACTIVE", label: "Pending" },
  { value: "ACTIVE", label: "Approved" },
];

export default function AccountantClaimManagementPage() {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [claims, setClaims] = useState<ClaimRecord[]>([]);
  const [activeUserId, setActiveUserId] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  /* Per claim, so one refused approval does not put a message on every row. */
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadClaims = useCallback(async () => {
    const response = await fetch("/api/expense-claims");
    if (!response.ok) return;
    setClaims(await response.json());
    setProblems({});
  }, []);

  useEffect(() => {
    const loadData = async () => {
      const [teamRes] = await Promise.all([fetch("/api/team"), loadClaims()]);
      if (teamRes.ok) {
        const data = await teamRes.json();
        setMembers(
          data
            .filter((member: any) => member.role !== "ACCOUNTANT")
            .map((member: any) => ({
              id: member.id,
              name: member.name,
              email: member.email,
              role: member.role
            }))
        );
      }
    };
    loadData();
  }, [loadClaims]);

  const claimsByUser = useMemo(() => {
    const map = new Map<string, ClaimRecord[]>();
    claims.forEach((claim) => {
      const list = map.get(claim.userId) ?? [];
      list.push(claim);
      map.set(claim.userId, list);
    });
    return map;
  }, [claims]);

  /* /api/team is ACTIVE-only, so driving this list off it alone would hide every claim
     filed by someone who has since left - i.e. make money owed to them unapprovable.
     Active staff still lead the list (unchanged order, including those with no claims),
     then anyone who filed a claim but is not in that list is appended from the claim. */
  const claimGroups = useMemo<ClaimantGroup[]>(() => {
    const groups: ClaimantGroup[] = members.map((member) => ({
      id: member.id,
      name: member.name,
      email: member.email,
      departed: false
    }));
    const seen = new Set(groups.map((group) => group.id));
    claims.forEach((claim) => {
      if (seen.has(claim.userId)) return;
      seen.add(claim.userId);
      groups.push({
        id: claim.userId,
        name: claim.user?.name || "Unknown user",
        email: claim.user?.email ?? "",
        departed: claim.user?.status === "INACTIVE"
      });
    });
    return groups;
  }, [members, claims]);

  const handleStatusChange = async (claim: ClaimRecord, status: ClaimStatus) => {
    setBusyId(claim.id);
    setProblems((prev) => {
      const { [claim.id]: _gone, ...rest } = prev;
      return rest;
    });
    try {
      const response = await fetch(`/api/expense-claims/${claim.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, seen: claim.updatedAt })
      });
      if (!response.ok) {
        const problem = await claimProblem(response, "That change could not be saved. Please try again.");
        setProblems((prev) => ({ ...prev, [claim.id]: problem }));
        return;
      }
      const saved: ClaimRecord = await response.json();
      setClaims((prev) => prev.map((one) => (one.id === saved.id ? saved : one)));
    } catch {
      setProblems((prev) => ({ ...prev, [claim.id]: "That change could not be saved. Please try again." }));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <section className="page-header">
        <div>
          <h1>Expense Management</h1>
          <p>Review and update expense claims by team member.</p>
        </div>
      </section>

      <section className="panel">
        <div className="panel-header">
          <h2>Team Claims</h2>
        </div>
        <div className="panel-body">
          <div className="claims-list">
            {claimGroups.map((member) => {
              const memberClaims = claimsByUser.get(member.id) ?? [];
              const isOpen = activeUserId === member.id;
              const counted = countedClaims(memberClaims);
              const totalAmount = claimsTotal(memberClaims);
              const deletedCount = memberClaims.length - counted.length;
              return (
                <div key={member.id} className="claims-group">
                  <button
                    className="claims-toggle"
                    type="button"
                    onClick={() => setActiveUserId(isOpen ? null : member.id)}
                  >
                    <div>
                      <strong>{member.name}</strong>
                      {member.departed ? (
                        <span className="muted" style={{ marginLeft: 6, fontWeight: 400 }}>
                          (no longer with the company)
                        </span>
                      ) : null}
                      <div className="muted">{member.email}</div>
                    </div>
                    <span className="muted">
                      {counted.length} claim{counted.length !== 1 ? "s" : ""}
                      {totalAmount > 0 ? ` · ${rupees(totalAmount)}` : ""}
                      {deletedCount > 0 ? ` · ${deletedCount} deleted` : ""}
                    </span>
                  </button>
                  {isOpen ? (
                    <div className="claims-table-wrap">
                      {memberClaims.length === 0 ? (
                        <div className="empty-state">No claims filed.</div>
                      ) : (
                        <table className="uploads-table">
                          <thead>
                            <tr>
                              <th>Claim ID</th>
                              <th>Submitted</th>
                              <th>Event</th>
                              <th>Type</th>
                              <th>Location</th>
                              <th>Amount</th>
                              <th>Bill / Receipt</th>
                              <th>Status</th>
                            </tr>
                          </thead>
                          <tbody>
                            {memberClaims.map((claim) => {
                              const total = claimAmount(claim);
                              const eventText = claim.items.map((item) => item.eventName).join(", ") || "—";
                              const problem = problems[claim.id];
                              return (
                                <tr key={claim.id} className={claim.deletedAt ? "claim-deleted" : undefined}>
                                  <td>{claim.id.slice(0, 8).toUpperCase()}</td>
                                  <td>{stampDay(claim.submittedAt)}</td>
                                  <td>
                                    <span className="claim-strike">{eventText}</span>
                                    <ClaimHistory
                                      history={claim.history}
                                      removedFiles={claim.removedFiles}
                                      onPreview={setPreviewUrl}
                                    />
                                  </td>
                                  <td className="muted">{claim.items.map((item) => item.type).filter(Boolean).join(", ") || "—"}</td>
                                  <td className="muted">{claim.items.map((item) => item.location).filter(Boolean).join(", ") || "—"}</td>
                                  <td style={{ fontWeight: 600 }}>
                                    <span className="claim-strike">{rupees(total)}</span>
                                    {!claim.deletedAt && claim.status === "INACTIVE" && wasEdited(claim.history) ? (
                                      <span className="muted" style={{ marginLeft: 6, fontWeight: 400 }}>Edited</span>
                                    ) : null}
                                  </td>
                                  <td>
                                    <BillButtons attachments={claim.attachments} onPreview={setPreviewUrl} />
                                  </td>
                                  <td>
                                    {claim.deletedAt ? (
                                      <span className="claim-deleted-by">
                                        Deleted by {claim.deletedBy?.name ?? "someone"} on {stampDay(claim.deletedAt)}
                                      </span>
                                    ) : (
                                      <>
                                        <select
                                          className="input select claim-status"
                                          value={claim.status}
                                          disabled={busyId === claim.id}
                                          aria-label={`Status of claim ${claim.id.slice(0, 8).toUpperCase()}`}
                                          onChange={(event) => handleStatusChange(claim, event.target.value as ClaimStatus)}
                                        >
                                          {STATUS_OPTIONS.map((opt) => (
                                            <option key={opt.value} value={opt.value}>
                                              {opt.label}
                                            </option>
                                          ))}
                                        </select>
                                        {problem ? (
                                          <div className="auth-error" style={{ marginTop: 6 }}>
                                            {problem}{" "}
                                            <button className="link-button" type="button" onClick={loadClaims}>
                                              Reload
                                            </button>
                                          </div>
                                        ) : null}
                                      </>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Image Preview Modal */}
      {previewUrl && (
        <div className="modal-overlay" role="dialog" aria-modal="true" onClick={() => setPreviewUrl(null)}>
          <div className="modal-card" style={{ maxWidth: 720, padding: 16 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <h3 style={{ margin: 0 }}>Bill / Receipt</h3>
              <div style={{ display: "flex", gap: 8 }}>
                <a href={previewUrl} target="_blank" rel="noopener noreferrer" className="btn-outline hover-text" style={{ padding: "6px 14px", textDecoration: "none", fontSize: 13 }}>
                  Open Full Size ↗
                </a>
                <a href={previewUrl} download className="btn-outline hover-text" style={{ padding: "6px 14px", textDecoration: "none", fontSize: 13 }}>
                  ⬇ Download
                </a>
                <button className="btn-outline hover-text" type="button" onClick={() => setPreviewUrl(null)} style={{ padding: "6px 14px" }}>
                  ✕ Close
                </button>
              </div>
            </div>
            <img
              src={previewUrl}
              alt="Bill receipt"
              style={{ width: "100%", maxHeight: "70vh", objectFit: "contain", borderRadius: 8, background: "var(--gray-100)" }}
            />
          </div>
        </div>
      )}
    </>
  );
}
