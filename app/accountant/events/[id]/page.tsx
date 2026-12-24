"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { useParams, useRouter } from "next/navigation";
import { claimProblem } from "../../../../lib/claims";
import { useDialogShell } from "../../../components/DialogShell";
import EventClaims from "../../../components/EventClaims";

type FinanceRow = {
  id: string;
  vendorId: string;
  vendorName: string;
  vendorWork: string;
  quotedAmount: number;
  advancePaid: number;
  totalPaid: number;
  closed: boolean;
  paymentMode: string;
  notes: string;
};

type SanctionRow = {
  id: string;
  userId: string;
  userName: string;
  userDesignation: string;
  sanctionedAmount: number;
  notes: string;
};

type EventDetail = {
  id: string;
  companyName: string;
  eventName: string;
  pocName: string;
  pocPhone: string;
  phase: string;
  fromDate: string;
  toDate: string;
  vendors: { vendor: { id: string; companyName: string; phone: string; work: string; location?: string; gstin?: string; panCard?: string; pocName?: string } }[];
  teamMembers: { user: { id: string; name: string; designation: string } }[];
  finances: any[];
  sanctions: any[];
};

const PAYMENT_MODES = [
  { value: "NOTA", label: "NOTA" },
  { value: "CREDIT_CARD", label: "Credit Card" },
  { value: "DEBIT_CARD", label: "Debit Card" },
  { value: "UPI", label: "UPI" },
];

const paymentModeLabel = (mode: string) => {
  const found = PAYMENT_MODES.find((m) => m.value === mode);
  return found?.label ?? mode;
};

const paymentModeColor = (mode: string): string => {
  switch (mode) {
    case "CREDIT_CARD": return "#5c5c66";
    case "DEBIT_CARD": return "#42424a";
    case "UPI": return "#2a2a30";
    default: return "#82828c";
  }
};

const phaseLabel = (p: string) => {
  const map: Record<string, string> = {
    IDEATION: "Ideation", PITCHING: "Pitching", BIDDING: "Bidding",
    PREPARATION: "Preparation", ONGOING: "Ongoing", FINISHED: "Finished"
  };
  return map[p] ?? p;
};

const phaseColor = (p: string): string => {
  const upper = (typeof p === "string" ? p : "").toUpperCase();
  switch (upper) {
    case "ONGOING": return "#ed3039";
    case "PREPARATION": return "#42424a";
    case "BIDDING": return "#5c5c66";
    case "PITCHING": return "#82828c";
    case "FINISHED": return "#0f0f12";
    default: return "#b6b6bd";
  }
};

const fmt = (iso: string) => {
  try { return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }); }
  catch { return iso; }
};

const cur = (n: number) => `₹${n.toLocaleString("en-IN")}`;

const toFinanceRow = (f: any): FinanceRow => ({
  id: f.id,
  vendorId: f.vendorId,
  vendorName: f.vendor?.companyName ?? "",
  vendorWork: f.vendor?.work ?? "",
  quotedAmount: f.quotedAmount,
  advancePaid: f.advancePaid,
  totalPaid: f.totalPaid,
  closed: f.closed,
  paymentMode: f.paymentMode ?? "NOTA",
  notes: f.notes ?? ""
});

/* Skeleton */
const SkeletonPanel = ({ rows = 4 }: { rows?: number }) => (
  <section className="skeleton-panel">
    <div className="skeleton skeleton-panel-header" />
    {Array.from({ length: rows }).map((_, i) => (
      <div key={i} className="skeleton-dl-row">
        <div className="skeleton skeleton-dl-label" />
        <div className="skeleton skeleton-dl-value" />
      </div>
    ))}
  </section>
);

/* Nothing is kept of a sanctioned amount once it is removed, so it takes the same typed word
   as deleting a vendor or an artist. */
function RemoveSanctionDialog({
  row,
  busy,
  problem,
  onRemove,
  onClose
}: {
  row: SanctionRow;
  busy: boolean;
  problem: ReactNode;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  const titleId = useId();
  const { cardRef, tryClose } = useDialogShell({ busy, dirty: false, onClose });
  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={tryClose}>
      <div className="modal-card" ref={cardRef} style={{ maxWidth: 440 }} onClick={(event) => event.stopPropagation()}>
        <h3 id={titleId}>Remove this sanctioned amount?</h3>
        <p>
          {cur(row.sanctionedAmount)} sanctioned to {row.userName}. No record of it is kept, and this cannot be undone.
        </p>
        <label className="auth-label" htmlFor="sanc-remove">Type DELETE to confirm</label>
        <input id="sanc-remove" className="input" value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
        {problem}
        <div className="modal-actions">
          <button className="btn-outline hover-text" type="button" onClick={tryClose} disabled={busy}>Cancel</button>
          <button className="btn-primary" type="button" onClick={onRemove} disabled={busy || typed !== "DELETE"}>
            {busy ? "Removing…" : "Remove"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function AccountantEventDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();

  const [ev, setEv] = useState<EventDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [finances, setFinances] = useState<FinanceRow[]>([]);
  const [sanctions, setSanctions] = useState<SanctionRow[]>([]);

  // Finance edit state
  const [financeEditId, setFinanceEditId] = useState<string | null>(null);
  const [financeForm, setFinanceForm] = useState({ quotedAmount: 0, advancePaid: 0, totalPaid: 0, paymentMode: "NOTA", notes: "" });
  const [financeSaving, setFinanceSaving] = useState(false);

  // Sanction edit state
  const [sanctionEditId, setSanctionEditId] = useState<string | null>(null); // userId being edited, or "NEW" for adding
  const [sanctionForm, setSanctionForm] = useState({ userId: "", sanctionedAmount: 0, notes: "" });
  const [sanctionSaving, setSanctionSaving] = useState(false);
  const [removing, setRemoving] = useState<SanctionRow | null>(null);
  /* The vendor whose payment is being closed or reopened. */
  const [closingId, setClosingId] = useState<string | null>(null);

  /* Said next to what was being changed: in the open dialog, or in the vendor's own row. */
  const [problem, setProblem] = useState<{ about: "vendors" | "sanctions"; text: string } | null>(null);
  const [problemRow, setProblemRow] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  /* The saved record, or null with the reason on screen. Nothing on this page may look
     saved until the server has said so. */
  const send = async (about: "vendors" | "sanctions", method: "POST" | "DELETE", body: object) => {
    const otherwise = "That could not be saved. Please try again.";
    setProblem(null);
    try {
      const response = await fetch(`/api/events/${id}/${about === "vendors" ? "finance" : "sanctions"}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (response.ok) return await response.json();
      setProblem({ about, text: await claimProblem(response, otherwise) });
    } catch {
      setProblem({ about, text: otherwise });
    }
    return null;
  };

  const loadEvent = () => {
    setLoading(true);
    setFailed(false);
    fetch(`/api/events/${id}?claims=0`)
      .then((r) => {
        if (r.status === 404) return null;
        if (!r.ok) throw new Error("not loaded");
        return r.json();
      })
      .then((d) => {
        setEv(d);
        if (d?.finances) {
          setFinances(d.finances.map(toFinanceRow));
        }
        if (d?.sanctions) {
          setSanctions(d.sanctions.map((s: any) => ({
            id: s.id,
            userId: s.userId,
            userName: s.user?.name ?? "",
            userDesignation: s.user?.designation ?? "",
            sanctionedAmount: s.sanctionedAmount,
            notes: s.notes ?? ""
          })));
        }
        setLoading(false);
      })
      .catch(() => {
        setFailed(true);
        setLoading(false);
      });
  };

  useEffect(() => { loadEvent(); }, [id]);

  // ── Finance handlers ──

  const openFinanceEdit = (vendorId: string) => {
    const existing = finances.find((f) => f.vendorId === vendorId);
    setProblem(null);
    /* From here a problem belongs to the dialog, not to the row that last had one. */
    setProblemRow(null);
    setFinanceEditId(vendorId);
    setFinanceForm({
      quotedAmount: existing?.quotedAmount ?? 0,
      advancePaid: existing?.advancePaid ?? 0,
      totalPaid: existing?.totalPaid ?? 0,
      paymentMode: existing?.paymentMode ?? "NOTA",
      notes: existing?.notes ?? ""
    });
  };

  const keepFinance = (row: FinanceRow) =>
    setFinances((prev) =>
      prev.some((f) => f.vendorId === row.vendorId) ? prev.map((f) => (f.vendorId === row.vendorId ? row : f)) : [...prev, row]
    );

  const saveFinance = async () => {
    if (!ev || !financeEditId) return;
    setFinanceSaving(true);
    const saved = await send("vendors", "POST", { vendorId: financeEditId, ...financeForm });
    setFinanceSaving(false);
    if (!saved) return;
    keepFinance(toFinanceRow(saved));
    setFinanceEditId(null);
  };

  const setVendorClosed = async (vendorId: string, closed: boolean) => {
    setClosingId(vendorId);
    setProblemRow(vendorId);
    const saved = await send("vendors", "POST", { vendorId, closed });
    setClosingId(null);
    if (saved) keepFinance(toFinanceRow(saved));
  };

  // ── Sanction handlers ──

  const openSanctionAdd = () => {
    setProblem(null);
    setSanctionEditId("NEW");
    setSanctionForm({ userId: "", sanctionedAmount: 0, notes: "" });
  };

  const openSanctionEdit = (userId: string) => {
    const existing = sanctions.find((s) => s.userId === userId);
    setProblem(null);
    setSanctionEditId(userId);
    setSanctionForm({
      userId,
      sanctionedAmount: existing?.sanctionedAmount ?? 0,
      notes: existing?.notes ?? ""
    });
  };

  const saveSanction = async () => {
    if (!ev) return;
    const targetUserId = sanctionEditId === "NEW" ? sanctionForm.userId : sanctionEditId;
    if (!targetUserId) return;
    setSanctionSaving(true);
    const saved = await send("sanctions", "POST", {
      userId: targetUserId,
      sanctionedAmount: sanctionForm.sanctionedAmount,
      notes: sanctionForm.notes
    });
    setSanctionSaving(false);
    if (!saved) return;
    const row: SanctionRow = {
      id: saved.id,
      userId: saved.userId,
      userName: saved.user?.name ?? "",
      userDesignation: saved.user?.designation ?? "",
      sanctionedAmount: saved.sanctionedAmount,
      notes: saved.notes ?? ""
    };
    setSanctions((prev) => {
      const idx = prev.findIndex((s) => s.userId === targetUserId);
      if (idx >= 0) { const next = [...prev]; next[idx] = row; return next; }
      return [...prev, row];
    });
    setSanctionEditId(null);
  };

  const deleteSanction = async (row: SanctionRow) => {
    setSanctionSaving(true);
    const gone = await send("sanctions", "DELETE", { userId: row.userId });
    setSanctionSaving(false);
    if (!gone) return;
    setSanctions((prev) => prev.filter((s) => s.userId !== row.userId));
    setRemoving(null);
  };

  if (loading) {
    return (
      <>
        <section className="page-header">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div className="skeleton" style={{ width: 70, height: 32, borderRadius: 999 }} />
            <div style={{ flex: 1 }}>
              <div className="skeleton skeleton-heading" />
              <div className="skeleton skeleton-subtext" />
            </div>
          </div>
        </section>
        <div className="event-detail-grid">
          <SkeletonPanel rows={7} />
          <SkeletonPanel rows={3} />
        </div>
      </>
    );
  }

  if (failed) {
    return (
      <div className="empty-state" role="alert">
        <p>This event could not be loaded.</p>
        <button className="btn-outline hover-text" type="button" onClick={loadEvent}>
          Try again
        </button>
      </div>
    );
  }

  if (!ev) return <p style={{ padding: 32 }}>Event not found.</p>;

  const problemLine = (about: "vendors" | "sanctions") =>
    problem?.about === about ? (
      <p className="auth-error" role="alert">
        {problem.text}
      </p>
    ) : null;

  const phase = phaseLabel(ev.phase);
  const color = phaseColor(ev.phase);

  const financeMap = new Map(finances.map((f) => [f.vendorId, f]));
  const linkedVendors = ev.vendors.map((v) => {
    const f = financeMap.get(v.vendor.id);
    return {
      gone: false,
      vendorId: v.vendor.id, vendorName: v.vendor.companyName, vendorWork: v.vendor.work,
      quotedAmount: f?.quotedAmount ?? 0, advancePaid: f?.advancePaid ?? 0,
      totalPaid: f?.totalPaid ?? 0, closed: f?.closed ?? false,
      paymentMode: f?.paymentMode ?? "NOTA", notes: f?.notes ?? ""
    };
  });
  /* Taking a vendor off an event leaves what was agreed and paid behind. It still counts on the
     Finance page, so it has to be seen here too. */
  const linkedIds = new Set(linkedVendors.map((v) => v.vendorId));
  const allEventVendors = [
    ...linkedVendors,
    ...finances
      .filter((f) => !linkedIds.has(f.vendorId) && f.quotedAmount + f.advancePaid + f.totalPaid > 0)
      .map((f) => ({ ...f, gone: true }))
  ];

  const totalQuoted = allEventVendors.reduce((s, v) => s + v.quotedAmount, 0);
  const totalAdvance = allEventVendors.reduce((s, v) => s + v.advancePaid, 0);
  const totalPaidAll = allEventVendors.reduce((s, v) => s + v.totalPaid, 0);
  const totalBalance = totalQuoted - totalPaidAll;

  const totalSanctioned = sanctions.reduce((s, r) => s + r.sanctionedAmount, 0);
  // Team members not yet sanctioned (for the add dropdown)
  const sanctionedUserIds = new Set(sanctions.map((s) => s.userId));
  const unsanctionedTeamMembers = ev.teamMembers.filter((tm) => !sanctionedUserIds.has(tm.user.id));

  return (
    <>
      <section className="page-header">
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <button className="btn-outline hover-text" type="button" onClick={() => router.push("/accountant/events")} style={{ padding: "6px 14px" }}>
            ← Back
          </button>
          <div style={{ flex: 1, minWidth: 180 }}>
            <h1>{ev.eventName}</h1>
            <p>{ev.companyName}</p>
          </div>
          <span className="phase-pill" style={{ background: `${color}18`, color }}>{phase}</span>
        </div>
      </section>

      <div className="event-detail-grid">
        {/* Event Info */}
        <section className="panel">
          <div className="panel-header"><h2>Event Info</h2></div>
          <div className="panel-body">
            <dl className="detail-dl">
              <div><dt>Company</dt><dd>{ev.companyName}</dd></div>
              <div><dt>Event Name</dt><dd>{ev.eventName}</dd></div>
              <div><dt>POC Name</dt><dd>{ev.pocName}</dd></div>
              <div><dt>POC Phone</dt><dd>{ev.pocPhone}</dd></div>
              <div><dt>Start Date</dt><dd>{fmt(ev.fromDate)}</dd></div>
              <div><dt>End Date</dt><dd>{fmt(ev.toDate)}</dd></div>
              <div><dt>Phase</dt><dd><span className="phase-pill" style={{ background: `${color}18`, color }}>{phase}</span></dd></div>
            </dl>
          </div>
        </section>

        {/* Vendors */}
        <section className="panel">
          <div className="panel-header"><h2>Vendors Involved</h2></div>
          <div className="panel-body">
            {ev.vendors.length === 0 ? (
              <p className="muted">No vendors linked.</p>
            ) : (
              <div className="detail-people-list">
                {ev.vendors.map((v) => (
                  <div key={v.vendor.id} className="detail-person-card">
                    <div className="avatar" style={{ width: 36, height: 36, fontSize: 14, background: "#42424a" }}>{v.vendor.companyName.charAt(0)}</div>
                    <div>
                      <strong>{v.vendor.companyName}</strong>
                      <span className="muted">{v.vendor.work}{v.vendor.location ? ` · ${v.vendor.location}` : ""}</span>
                      {v.vendor.phone && <span className="muted">{v.vendor.phone}</span>}
                      {v.vendor.gstin && <span className="muted">GSTIN: {v.vendor.gstin}</span>}
                      {v.vendor.panCard && <span className="muted">PAN: {v.vendor.panCard}</span>}
                      {v.vendor.pocName && <span className="muted">POC: {v.vendor.pocName}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* ── Vendor Finance Section ── */}
      {allEventVendors.length > 0 && (
        <section className="panel" style={{ marginTop: 16 }}>
          <div className="panel-header claims-header">
            <div>
              <h2>Vendor Finance</h2>
              <p className="muted">Track negotiated amounts, advance payments, and balances.</p>
            </div>
            {totalQuoted > 0 && (
              <div style={{ display: "flex", gap: 20, fontSize: 13 }}>
                <span>Negotiated: <strong>{cur(totalQuoted)}</strong></span>
                <span>Paid: <strong>{cur(totalPaidAll)}</strong></span>
                <span style={{ color: totalBalance > 0 ? "var(--red)" : "var(--black)" }}>
                  Balance: <strong>{cur(totalBalance)}</strong>
                </span>
              </div>
            )}
          </div>
          <div className="panel-body">
            <div className="table-wrap">
              <table className="finance-table">
                <thead>
                  <tr>
                    <th>Vendor</th>
                    <th>Work</th>
                    <th>Negotiated</th>
                    <th>Advance Paid</th>
                    <th>Total Paid</th>
                    <th>To Be Done</th>
                    <th>Payment Mode</th>
                    <th>Status</th>
                    <th>Notes</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {allEventVendors.map((v) => {
                    const balance = v.quotedAmount - v.totalPaid;
                    const mColor = paymentModeColor(v.paymentMode);
                    return (
                      <tr key={v.vendorId} style={v.closed ? { opacity: 0.6 } : {}}>
                        <td>
                          <strong>{v.vendorName}</strong>
                          {v.gone ? <div className="cell-meta">No longer on this event</div> : null}
                        </td>
                        <td className="muted">{v.vendorWork}</td>
                        <td className="amount-cell">{v.quotedAmount > 0 ? cur(v.quotedAmount) : "—"}</td>
                        <td className="amount-cell">{v.advancePaid > 0 ? cur(v.advancePaid) : "—"}</td>
                        <td className="amount-cell">{v.totalPaid > 0 ? cur(v.totalPaid) : "—"}</td>
                        <td className={`balance-cell ${balance <= 0 ? "settled" : ""}`}>
                          {v.quotedAmount > 0 ? cur(Math.max(0, balance)) : "—"}
                        </td>
                        <td>
                          <span className="closed-pill" style={{ background: `${mColor}18`, color: mColor, borderColor: `${mColor}40` }}>
                            {paymentModeLabel(v.paymentMode)}
                          </span>
                        </td>
                        <td>
                          <span className={`closed-pill ${v.closed ? "done" : "open"}`}>
                            {v.closed ? "✓ Closed" : "Open"}
                          </span>
                        </td>
                        <td className="muted" style={{ maxWidth: 160, fontSize: 12 }}>{v.notes || "—"}</td>
                        <td>
                          <div style={{ display: "flex", gap: 6 }}>
                            <button className="finance-edit-btn" type="button" onClick={() => openFinanceEdit(v.vendorId)}>
                              Edit
                            </button>
                            {!v.closed ? (
                              <button className="finance-close-btn" type="button" disabled={closingId !== null} onClick={() => setVendorClosed(v.vendorId, true)}>
                                {closingId === v.vendorId ? "Closing…" : "Close"}
                              </button>
                            ) : (
                              <button className="finance-edit-btn" type="button" disabled={closingId !== null} onClick={() => setVendorClosed(v.vendorId, false)}>
                                {closingId === v.vendorId ? "Reopening…" : "Reopen"}
                              </button>
                            )}
                          </div>
                          {!financeEditId && problemRow === v.vendorId ? problemLine("vendors") : null}
                        </td>
                      </tr>
                    );
                  })}
                  {allEventVendors.length > 1 && (
                    <tr className="finance-summary-row">
                      <td colSpan={2}><strong>Totals</strong></td>
                      <td className="amount-cell">{cur(totalQuoted)}</td>
                      <td className="amount-cell">{cur(totalAdvance)}</td>
                      <td className="amount-cell">{cur(totalPaidAll)}</td>
                      <td className={`balance-cell ${totalBalance <= 0 ? "settled" : ""}`}>{cur(Math.max(0, totalBalance))}</td>
                      <td />
                      <td />
                      <td />
                      <td />
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* ── Sanctioned Amounts Section ── */}
      <section className="panel" style={{ marginTop: 16 }}>
        <div className="panel-header claims-header">
          <div>
            <h2>Sanctioned Amounts</h2>
            <p className="muted">Amounts sanctioned to team members for event payments.</p>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            {totalSanctioned > 0 && (
              <span style={{ fontSize: 13 }}>Total Sanctioned: <strong>{cur(totalSanctioned)}</strong></span>
            )}
            {unsanctionedTeamMembers.length > 0 && (
              <button className="btn-primary" type="button" onClick={openSanctionAdd} style={{ padding: "6px 16px", fontSize: 13 }}>
                + Add Sanction
              </button>
            )}
          </div>
        </div>
        <div className="panel-body">
          {sanctions.length === 0 ? (
            <div className="empty-state">No sanctioned amounts for this event yet.</div>
          ) : (
            <div className="table-wrap">
              <table className="finance-table">
                <thead>
                  <tr>
                    <th>Team Member</th>
                    <th>Designation</th>
                    <th>Sanctioned Amount</th>
                    <th>Notes</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sanctions.map((s) => (
                    <tr key={s.userId}>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span className="avatar" style={{ width: 28, height: 28, fontSize: 11 }}>{s.userName.charAt(0)}</span>
                          <strong>{s.userName}</strong>
                        </div>
                      </td>
                      <td className="muted">{s.userDesignation}</td>
                      <td className="amount-cell" style={{ fontWeight: 600 }}>{cur(s.sanctionedAmount)}</td>
                      <td className="muted" style={{ maxWidth: 200, fontSize: 12 }}>{s.notes || "—"}</td>
                      <td>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button className="finance-edit-btn" type="button" onClick={() => openSanctionEdit(s.userId)}>
                            Edit
                          </button>
                          <button className="finance-close-btn" type="button" onClick={() => { setProblem(null); setRemoving(s); }}>
                            Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {sanctions.length > 1 && (
                    <tr className="finance-summary-row">
                      <td colSpan={2}><strong>Total</strong></td>
                      <td className="amount-cell">{cur(totalSanctioned)}</td>
                      <td />
                      <td />
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <EventClaims eventId={ev.id} />

      {removing ? (
        <RemoveSanctionDialog
          row={removing}
          busy={sanctionSaving}
          problem={problemLine("sanctions")}
          onRemove={() => deleteSanction(removing)}
          onClose={() => setRemoving(null)}
        />
      ) : null}

      {/* Finance Edit Modal */}
      {financeEditId && ev && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-card" style={{ maxWidth: 440 }}>
            <h3>Update Vendor Finance</h3>
            <p className="muted">{allEventVendors.find((v) => v.vendorId === financeEditId)?.vendorName ?? "Vendor"}</p>

            <label className="auth-label" htmlFor="fin-quoted">Total Negotiated (₹)</label>
            <input id="fin-quoted" className="input" type="number" min="0" step="1"
              value={financeForm.quotedAmount}
              onChange={(e) => setFinanceForm((p) => ({ ...p, quotedAmount: parseFloat(e.target.value) || 0 }))} />

            <label className="auth-label" htmlFor="fin-advance">Advance Paid (₹)</label>
            <input id="fin-advance" className="input" type="number" min="0" step="1"
              value={financeForm.advancePaid}
              onChange={(e) => setFinanceForm((p) => ({ ...p, advancePaid: parseFloat(e.target.value) || 0 }))} />

            <label className="auth-label" htmlFor="fin-paid">Total Paid (₹)</label>
            <input id="fin-paid" className="input" type="number" min="0" step="1"
              value={financeForm.totalPaid}
              onChange={(e) => setFinanceForm((p) => ({ ...p, totalPaid: parseFloat(e.target.value) || 0 }))} />

            <div style={{ background: "var(--gray-100)", padding: "10px 14px", borderRadius: 10, marginTop: 4 }}>
              <span className="muted">To Be Done: </span>
              <strong style={{ color: (financeForm.quotedAmount - financeForm.totalPaid) > 0 ? "var(--red)" : "var(--black)" }}>
                {cur(Math.max(0, financeForm.quotedAmount - financeForm.totalPaid))}
              </strong>
            </div>

            <label className="auth-label" htmlFor="fin-mode">Mode of Payment</label>
            <select id="fin-mode" className="input"
              value={financeForm.paymentMode}
              onChange={(e) => setFinanceForm((p) => ({ ...p, paymentMode: e.target.value }))}>
              {PAYMENT_MODES.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>

            <label className="auth-label" htmlFor="fin-notes">Notes</label>
            <textarea id="fin-notes" className="input textarea" rows={2}
              value={financeForm.notes}
              onChange={(e) => setFinanceForm((p) => ({ ...p, notes: e.target.value }))}
              placeholder="Optional notes" />

            {problemLine("vendors")}
            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={() => setFinanceEditId(null)}>Cancel</button>
              <button className="btn-primary" type="button" onClick={saveFinance} disabled={financeSaving}>
                {financeSaving ? "Saving…" : "Save Finance"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sanction Edit/Add Modal */}
      {sanctionEditId && ev && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-card" style={{ maxWidth: 440 }}>
            <h3>{sanctionEditId === "NEW" ? "Add Sanction" : "Edit Sanction"}</h3>
            <p className="muted">
              {sanctionEditId === "NEW"
                ? "Allocate a payment amount to a team member."
                : `Editing sanction for ${sanctions.find((s) => s.userId === sanctionEditId)?.userName ?? "member"}`}
            </p>

            {sanctionEditId === "NEW" && (
              <>
                <label className="auth-label" htmlFor="sanc-user">Team Member</label>
                <select id="sanc-user" className="input"
                  value={sanctionForm.userId}
                  onChange={(e) => setSanctionForm((p) => ({ ...p, userId: e.target.value }))}>
                  <option value="">Select a team member…</option>
                  {unsanctionedTeamMembers.map((tm) => (
                    <option key={tm.user.id} value={tm.user.id}>{tm.user.name} — {tm.user.designation}</option>
                  ))}
                </select>
              </>
            )}

            <label className="auth-label" htmlFor="sanc-amount">Sanctioned Amount (₹)</label>
            <input id="sanc-amount" className="input" type="number" min="0" step="1"
              value={sanctionForm.sanctionedAmount}
              onChange={(e) => setSanctionForm((p) => ({ ...p, sanctionedAmount: parseFloat(e.target.value) || 0 }))} />

            <label className="auth-label" htmlFor="sanc-notes">Notes</label>
            <textarea id="sanc-notes" className="input textarea" rows={2}
              value={sanctionForm.notes}
              onChange={(e) => setSanctionForm((p) => ({ ...p, notes: e.target.value }))}
              placeholder="Optional notes" />

            {problemLine("sanctions")}
            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={() => setSanctionEditId(null)}>Cancel</button>
              <button className="btn-primary" type="button" onClick={saveSanction}
                disabled={sanctionSaving || (sanctionEditId === "NEW" && !sanctionForm.userId)}>
                {sanctionSaving ? "Saving…" : sanctionEditId === "NEW" ? "Add Sanction" : "Update Sanction"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
