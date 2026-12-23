"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSubmitLock } from "../../../lib/use-submit-lock";

/* ── Types ── */
type UserRef = { id: string; name: string };
type AccountRef = { id: string; companyName: string };

type Lead = {
  id: string; name: string; company: string; email: string | null; phone: string | null;
  address: string | null; source: string; status: string; notes: string | null;
  assignedTo: string | null; assignedToUser: UserRef | null; convertedDealId: string | null;
  createdAt: string;
};

type Contact = {
  id: string; name: string; email: string | null; phone: string | null;
  company: string | null; designation: string | null; accountId: string | null;
  account: AccountRef | null; notes: string | null; createdAt: string;
};

type Account = {
  id: string; companyName: string; industry: string | null; phone: string | null;
  email: string | null; website: string | null; address: string | null;
  notes: string | null; _count: { contacts: number; deals: number }; createdAt: string;
};

type Deal = {
  id: string; dealName: string; accountId: string | null; stage: string;
  amount: number; expectedCloseDate: string | null; notes: string | null;
  assignedTo: string | null; account: AccountRef | null; assignedToUser: UserRef | null;
  createdAt: string;
};

/* ── Constants ── */
type Tab = "pipeline" | "leads" | "contacts" | "accounts";
const TABS: { key: Tab; label: string }[] = [
  { key: "pipeline", label: "Pipeline" },
  { key: "leads", label: "Leads" },
  { key: "contacts", label: "Contacts" },
  { key: "accounts", label: "Accounts" }
];

const PIPELINE_STAGES = [
  "COLD_LEAD", "QUALIFICATION", "NEEDS_ANALYSIS", "VALUE_PROPOSITION",
  "IDENTIFY_DECISION_MAKERS", "PROPOSAL_PRICE_QUOTE", "NEGOTIATION_REVIEW",
  "CLOSED_WON", "CLOSED_LOST"
];

const LEAD_SOURCES = ["WEBSITE", "REFERRAL", "SOCIAL_MEDIA", "COLD_CALL", "EVENT", "OTHER"];

const stageLabel: Record<string, string> = {
  COLD_LEAD: "Cold Lead", QUALIFICATION: "Qualification", NEEDS_ANALYSIS: "Needs Analysis",
  VALUE_PROPOSITION: "Value Proposition", IDENTIFY_DECISION_MAKERS: "Decision Makers",
  PROPOSAL_PRICE_QUOTE: "Proposal/Quote", NEGOTIATION_REVIEW: "Negotiation",
  CLOSED_WON: "Closed Won", CLOSED_LOST: "Closed Lost"
};
const stageColor: Record<string, string> = {
  COLD_LEAD: "#b6b6bd", QUALIFICATION: "#9a9aa3", NEEDS_ANALYSIS: "#82828c",
  VALUE_PROPOSITION: "#6b6b75", IDENTIFY_DECISION_MAKERS: "#5c5c66",
  PROPOSAL_PRICE_QUOTE: "#42424a", NEGOTIATION_REVIEW: "#ed3039",
  CLOSED_WON: "#0f0f12", CLOSED_LOST: "#dcdce0"
};
const sourceLabel: Record<string, string> = { WEBSITE: "Website", REFERRAL: "Referral", SOCIAL_MEDIA: "Social Media", COLD_CALL: "Cold Call", EVENT: "Event", OTHER: "Other" };
const leadStatusLabel: Record<string, string> = { NEW: "New", CONTACTED: "Contacted", QUALIFIED: "Qualified", UNQUALIFIED: "Unqualified" };
const leadStatusColor: Record<string, string> = { NEW: "#ed3039", CONTACTED: "#6b6b75", QUALIFIED: "#0f0f12", UNQUALIFIED: "#b6b6bd" };

const fmt = (iso: string) => {
  try { return new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "numeric" }); }
  catch { return iso; }
};

export default function SalesPage() {
  const [tab, setTab] = useState<Tab>("pipeline");
  const [leads, setLeads] = useState<Lead[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [team, setTeam] = useState<UserRef[]>([]);

  const [addOpen, setAddOpen] = useState(false);
  const [addTarget, setAddTarget] = useState<"lead" | "contact" | "account">("lead");
  const [editItem, setEditItem] = useState<any>(null);
  const [deleteItem, setDeleteItem] = useState<any>(null);

  /* ── Form states ── */
  const [leadForm, setLeadForm] = useState({ name: "", company: "", email: "", phone: "", source: "OTHER", notes: "", assignedTo: "" });
  const [contactForm, setContactForm] = useState({ name: "", email: "", phone: "", company: "", designation: "", accountId: "", notes: "" });
  const [accountForm, setAccountForm] = useState({ companyName: "", industry: "", phone: "", email: "", website: "", address: "", notes: "" });

  useEffect(() => {
    fetch("/api/sales/leads").then(r => r.json()).then(setLeads).catch(() => {});
    fetch("/api/sales/contacts").then(r => r.json()).then(setContacts).catch(() => {});
    fetch("/api/sales/accounts").then(r => r.json()).then(setAccounts).catch(() => {});
    fetch("/api/sales/deals").then(r => r.json()).then(setDeals).catch(() => {});
    fetch("/api/team").then(r => r.json()).then((d: any[]) => setTeam(d.map(u => ({ id: u.id, name: u.name })))).catch(() => {});
  }, []);

  const resetForms = () => {
    setLeadForm({ name: "", company: "", email: "", phone: "", source: "OTHER", notes: "", assignedTo: "" });
    setContactForm({ name: "", email: "", phone: "", company: "", designation: "", accountId: "", notes: "" });
    setAccountForm({ companyName: "", industry: "", phone: "", email: "", website: "", address: "", notes: "" });
  };

  const openAddLead = () => { resetForms(); setEditItem(null); setAddTarget("lead"); setAddOpen(true); };
  const openAddContact = () => { resetForms(); setEditItem(null); setAddTarget("contact"); setAddOpen(true); };
  const openAddAccount = () => { resetForms(); setEditItem(null); setAddTarget("account"); setAddOpen(true); };

  const openEdit = (item: any) => {
    setAddOpen(false);
    if (tab === "leads") { setLeadForm({ name: item.name, company: item.company, email: item.email ?? "", phone: item.phone ?? "", source: item.source, notes: item.notes ?? "", assignedTo: item.assignedTo ?? "" }); setAddTarget("lead"); }
    if (tab === "contacts") { setContactForm({ name: item.name, email: item.email ?? "", phone: item.phone ?? "", company: item.company ?? "", designation: item.designation ?? "", accountId: item.accountId ?? "", notes: item.notes ?? "" }); setAddTarget("contact"); }
    if (tab === "accounts") { setAccountForm({ companyName: item.companyName, industry: item.industry ?? "", phone: item.phone ?? "", email: item.email ?? "", website: item.website ?? "", address: item.address ?? "", notes: item.notes ?? "" }); setAddTarget("account"); }
    setEditItem(item);
  };

  /* ── Pipeline data ── */
  const coldLeads = leads.filter(l => !l.convertedDealId && l.status !== "UNQUALIFIED");
  const totalPipeline = deals.filter(d => !["CLOSED_WON", "CLOSED_LOST"].includes(d.stage)).reduce((s, d) => s + d.amount, 0) || 1;

  const getStageItems = (stage: string) => {
    if (stage === "COLD_LEAD") return coldLeads;
    return deals.filter(d => d.stage === stage);
  };

  const getStageAmount = (stage: string) => {
    if (stage === "COLD_LEAD") return 0;
    return deals.filter(d => d.stage === stage).reduce((s, d) => s + d.amount, 0);
  };

  const getStagePercent = (stage: string) => {
    if (stage === "COLD_LEAD" || stage === "CLOSED_WON" || stage === "CLOSED_LOST") return "";
    const amt = getStageAmount(stage);
    return `${Math.round((amt / totalPipeline) * 100)}%`;
  };

  /* The lead being edited may belong to someone who has since left. /api/team lists only
     active staff, so without putting that person back into the options the select renders
     blank and the user cannot see — or keep — the record's own owner. */
  const editingLeadOwner: UserRef | null = (editItem && addTarget === "lead" ? editItem.assignedToUser : null) ?? null;
  const departedLeadOwner = editingLeadOwner && !team.some(t => t.id === editingLeadOwner.id) ? editingLeadOwner : null;

  /* ── CRUD ── */
  const { busy: saving, run: runSave } = useSubmitLock();
  const { busy: deleting, run: runDelete } = useSubmitLock();

  const handleSave = () => runSave(async () => {
    const isEdit = !!editItem;
    let url = "";
    let payload: unknown = {};

    if (addTarget === "lead") {
      url = "/api/sales/leads";
      /* Re-sending a departed owner's id trips the server's active-assignee gate and would
         block every unrelated edit on the lead, so an untouched owner is left out of the
         payload entirely and the stored value survives. */
      const { assignedTo, ...leadRest } = leadForm;
      const ownerUntouched = !!departedLeadOwner && assignedTo === departedLeadOwner.id;
      payload = ownerUntouched ? { ...leadRest, status: "NEW" } : { ...leadForm, status: "NEW" };
    }
    if (addTarget === "contact") { url = "/api/sales/contacts"; payload = contactForm; }
    if (addTarget === "account") { url = "/api/sales/accounts"; payload = accountForm; }

    if (isEdit) url += `/${editItem.id}`;

    const res = await fetch(url, {
      method: isEdit ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const msg = await res.text();
      alert(msg || `Failed to save ${addTarget}`);
      return;
    }
    const saved = await res.json();

    if (addTarget === "lead") setLeads(prev => isEdit ? prev.map(x => x.id === saved.id ? saved : x) : [saved, ...prev]);
    if (addTarget === "contact") setContacts(prev => isEdit ? prev.map(x => x.id === saved.id ? saved : x) : [saved, ...prev]);
    if (addTarget === "account") setAccounts(prev => isEdit ? prev.map(x => x.id === saved.id ? saved : x) : [saved, ...prev]);

    setAddOpen(false);
    setEditItem(null);
    resetForms();
  });

  const handleDelete = () => runDelete(async () => {
    if (!deleteItem) return;
    let url = "";
    if (tab === "leads") url = `/api/sales/leads/${deleteItem.id}`;
    if (tab === "contacts") url = `/api/sales/contacts/${deleteItem.id}`;
    if (tab === "accounts") url = `/api/sales/accounts/${deleteItem.id}`;

    const res = await fetch(url, { method: "DELETE" });
    if (!res.ok) return;

    if (tab === "leads") setLeads(prev => prev.filter(x => x.id !== deleteItem.id));
    if (tab === "contacts") setContacts(prev => prev.filter(x => x.id !== deleteItem.id));
    if (tab === "accounts") setAccounts(prev => prev.filter(x => x.id !== deleteItem.id));
    setDeleteItem(null);
  });

  return (
    <>
      <section className="page-header">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div>
            <h1>Sales</h1>
            <p>Manage your sales pipeline, contacts, and accounts.</p>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            {(tab === "pipeline" || tab === "leads") && <button className="btn-primary" type="button" onClick={openAddLead}>+ Add Lead</button>}
            {tab === "contacts" && <button className="btn-primary" type="button" onClick={openAddContact}>+ Add Contact</button>}
            {tab === "accounts" && <button className="btn-primary" type="button" onClick={openAddAccount}>+ Add Account</button>}
          </div>
        </div>
      </section>

      {/* Tabs */}
      <div className="sales-tabs">
        {TABS.map(t => (
          <button key={t.key} type="button" className={`sales-tab ${tab === t.key ? "sales-tab-active" : ""}`}
            onClick={() => { setTab(t.key); setAddOpen(false); setEditItem(null); }}>
            {t.label}
            <span className="sales-tab-count">
              {t.key === "pipeline" ? (coldLeads.length + deals.length) : t.key === "leads" ? leads.length : t.key === "contacts" ? contacts.length : accounts.length}
            </span>
          </button>
        ))}
      </div>

      {/* ════ Pipeline Tab — Kanban Board ════ */}
      {tab === "pipeline" && (
        <div className="kanban-board">
          {PIPELINE_STAGES.map(stage => {
            const items = getStageItems(stage);
            const amount = getStageAmount(stage);
            const pct = getStagePercent(stage);
            const color = stageColor[stage];

            return (
              <div key={stage} className="kanban-column">
                {/* Column header */}
                <div className="kanban-col-header" style={{ borderTopColor: color }}>
                  <div className="kanban-col-title">
                    <span>{stageLabel[stage]}</span>
                    <span className="kanban-col-badge" style={{ background: `${color}20`, color }}>{items.length}</span>
                    {pct && <span className="kanban-col-pct">· {pct}</span>}
                  </div>
                  {stage !== "COLD_LEAD" && amount > 0 && (
                    <div className="kanban-col-amount">₹{amount.toLocaleString("en-IN")}</div>
                  )}
                </div>

                {/* Cards */}
                <div className="kanban-cards">
                  {items.length === 0 && <div className="kanban-empty">No items</div>}

                  {stage === "COLD_LEAD"
                    ? (items as Lead[]).map(lead => (
                      <Link key={lead.id} href={`/sales/leads/${lead.id}`} className="kanban-card">
                        <div className="kanban-card-name">{lead.name}</div>
                        <div className="kanban-card-stage" style={{ color }}>{stageLabel[stage]}</div>
                        <div className="kanban-card-row">{lead.company}</div>
                        {lead.assignedToUser && <div className="kanban-card-row">{lead.assignedToUser.name}</div>}
                        {lead.email && <div className="kanban-card-row">{lead.email}</div>}
                        <div className="kanban-card-footer">
                          <span className="kanban-card-date">{fmt(lead.createdAt)}</span>
                        </div>
                      </Link>
                    ))
                    : (items as Deal[]).map(deal => (
                      <Link key={deal.id} href={`/sales/deals/${deal.id}`} className="kanban-card">
                        <div className="kanban-card-name">{deal.dealName}</div>
                        <div className="kanban-card-stage" style={{ color }}>{stageLabel[stage]}</div>
                        {deal.account && <div className="kanban-card-row">{deal.account.companyName}</div>}
                        {deal.assignedToUser && <div className="kanban-card-row">{deal.assignedToUser.name}</div>}
                        <div className="kanban-card-amount">₹{deal.amount.toLocaleString("en-IN")}</div>
                        <div className="kanban-card-footer">
                          <span className="kanban-card-date">{fmt(deal.createdAt)}</span>
                        </div>
                      </Link>
                    ))
                  }
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ════ Leads Tab — Full List ════ */}
      {tab === "leads" && (
        <section className="panel">
          <div className="panel-body">
            <div className="table-wrap">
              <table className="claims-table">
                <thead><tr><th>S.No</th><th>Name</th><th>Company</th><th>Email</th><th>Phone</th><th>Source</th><th>Status</th><th>Assigned To</th><th>Created</th><th /><th /></tr></thead>
                <tbody>
                  {leads.length === 0 ? <tr><td colSpan={11} className="empty-state">No leads yet.</td></tr> : leads.map((l, i) => (
                    <tr key={l.id}>
                      <td>{i + 1}</td>
                      <td><Link href={`/sales/leads/${l.id}`} className="hover-text"><strong>{l.name}</strong></Link></td>
                      <td>{l.company}</td>
                      <td>{l.email || "—"}</td>
                      <td>{l.phone || "—"}</td>
                      <td>{sourceLabel[l.source] ?? l.source}</td>
                      <td><span className="phase-pill" style={{ background: `${leadStatusColor[l.status]}18`, color: leadStatusColor[l.status] }}>{leadStatusLabel[l.status]}</span></td>
                      <td>{l.assignedToUser?.name || "—"}</td>
                      <td>{fmt(l.createdAt)}</td>
                      <td><button className="link-button hover-text" type="button" onClick={() => openEdit(l)}>Edit</button></td>
                      <td><button className="row-remove" type="button" onClick={() => setDeleteItem(l)}>×</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* Contacts Tab */}
      {tab === "contacts" && (
        <section className="panel">
          <div className="panel-body">
            <div className="table-wrap">
              <table className="claims-table">
                <thead><tr><th>S.No</th><th>Name</th><th>Email</th><th>Phone</th><th>Company</th><th>Designation</th><th>Account</th><th /><th /></tr></thead>
                <tbody>
                  {contacts.length === 0 ? <tr><td colSpan={9} className="empty-state">No contacts yet.</td></tr> : contacts.map((c, i) => (
                    <tr key={c.id}>
                      <td>{i + 1}</td>
                      <td><strong>{c.name}</strong></td>
                      <td>{c.email || "—"}</td>
                      <td>{c.phone || "—"}</td>
                      <td>{c.company || "—"}</td>
                      <td>{c.designation || "—"}</td>
                      <td>{c.account?.companyName || "—"}</td>
                      <td><button className="link-button hover-text" type="button" onClick={() => openEdit(c)}>Edit</button></td>
                      <td><button className="row-remove" type="button" onClick={() => setDeleteItem(c)}>×</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* Accounts Tab */}
      {tab === "accounts" && (
        <section className="panel">
          <div className="panel-body">
            <div className="table-wrap">
              <table className="claims-table">
                <thead><tr><th>S.No</th><th>Company</th><th>Industry</th><th>Phone</th><th>Email</th><th>Website</th><th>Contacts</th><th>Deals</th><th /><th /></tr></thead>
                <tbody>
                  {accounts.length === 0 ? <tr><td colSpan={10} className="empty-state">No accounts yet.</td></tr> : accounts.map((a, i) => (
                    <tr key={a.id}>
                      <td>{i + 1}</td>
                      <td><strong>{a.companyName}</strong></td>
                      <td>{a.industry || "—"}</td>
                      <td>{a.phone || "—"}</td>
                      <td>{a.email || "—"}</td>
                      <td>{a.website ? <a href={a.website} target="_blank" rel="noopener noreferrer" className="hover-text">{a.website}</a> : "—"}</td>
                      <td>{a._count.contacts}</td>
                      <td>{a._count.deals}</td>
                      <td><button className="link-button hover-text" type="button" onClick={() => openEdit(a)}>Edit</button></td>
                      <td><button className="row-remove" type="button" onClick={() => setDeleteItem(a)}>×</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* ── Add / Edit Modal ── */}
      {(addOpen || editItem) && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-card" style={{ maxWidth: 500, maxHeight: "80vh", overflowY: "auto" }}>
            <h3>{editItem ? "Edit" : "Add"} {addTarget === "lead" ? "Lead" : addTarget === "contact" ? "Contact" : "Account"}</h3>

            {addTarget === "lead" && (<>
              <label className="auth-label">Name *</label>
              <input className="input" value={leadForm.name} onChange={e => setLeadForm(p => ({ ...p, name: e.target.value }))} placeholder="Full name" />
              <label className="auth-label">Company *</label>
              <input className="input" value={leadForm.company} onChange={e => setLeadForm(p => ({ ...p, company: e.target.value }))} placeholder="Company name" />
              <label className="auth-label">Email</label>
              <input className="input" type="email" value={leadForm.email} onChange={e => setLeadForm(p => ({ ...p, email: e.target.value }))} placeholder="email@example.com" />
              <label className="auth-label">Phone</label>
              <input className="input" value={leadForm.phone} onChange={e => setLeadForm(p => ({ ...p, phone: e.target.value }))} placeholder="+91" />
              <label className="auth-label">Source</label>
              <select className="input select" value={leadForm.source} onChange={e => setLeadForm(p => ({ ...p, source: e.target.value }))}>
                {LEAD_SOURCES.map(s => <option key={s} value={s}>{sourceLabel[s]}</option>)}
              </select>
              <label className="auth-label">Assigned To</label>
              <select className="input select" value={leadForm.assignedTo} onChange={e => setLeadForm(p => ({ ...p, assignedTo: e.target.value }))}>
                <option value="">Unassigned</option>
                {team.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                {departedLeadOwner && (
                  <option value={departedLeadOwner.id}>{departedLeadOwner.name} — no longer with the company</option>
                )}
              </select>
              <label className="auth-label">Notes</label>
              <textarea className="input textarea" rows={2} value={leadForm.notes} onChange={e => setLeadForm(p => ({ ...p, notes: e.target.value }))} placeholder="Optional notes" />
            </>)}

            {addTarget === "contact" && (<>
              <label className="auth-label">Name *</label>
              <input className="input" value={contactForm.name} onChange={e => setContactForm(p => ({ ...p, name: e.target.value }))} placeholder="Full name" />
              <label className="auth-label">Email</label>
              <input className="input" type="email" value={contactForm.email} onChange={e => setContactForm(p => ({ ...p, email: e.target.value }))} placeholder="email@example.com" />
              <label className="auth-label">Phone</label>
              <input className="input" value={contactForm.phone} onChange={e => setContactForm(p => ({ ...p, phone: e.target.value }))} placeholder="+91" />
              <label className="auth-label">Company</label>
              <input className="input" value={contactForm.company} onChange={e => setContactForm(p => ({ ...p, company: e.target.value }))} placeholder="Company name" />
              <label className="auth-label">Designation</label>
              <input className="input" value={contactForm.designation} onChange={e => setContactForm(p => ({ ...p, designation: e.target.value }))} placeholder="Job title" />
              <label className="auth-label">Linked Account</label>
              <select className="input select" value={contactForm.accountId} onChange={e => setContactForm(p => ({ ...p, accountId: e.target.value }))}>
                <option value="">None</option>
                {accounts.map(a => <option key={a.id} value={a.id}>{a.companyName}</option>)}
              </select>
              <label className="auth-label">Notes</label>
              <textarea className="input textarea" rows={2} value={contactForm.notes} onChange={e => setContactForm(p => ({ ...p, notes: e.target.value }))} placeholder="Optional notes" />
            </>)}

            {addTarget === "account" && (<>
              <label className="auth-label">Company Name *</label>
              <input className="input" value={accountForm.companyName} onChange={e => setAccountForm(p => ({ ...p, companyName: e.target.value }))} placeholder="Company name" />
              <label className="auth-label">Industry</label>
              <input className="input" value={accountForm.industry} onChange={e => setAccountForm(p => ({ ...p, industry: e.target.value }))} placeholder="e.g. Events, Hospitality" />
              <label className="auth-label">Phone</label>
              <input className="input" value={accountForm.phone} onChange={e => setAccountForm(p => ({ ...p, phone: e.target.value }))} placeholder="+91" />
              <label className="auth-label">Email</label>
              <input className="input" type="email" value={accountForm.email} onChange={e => setAccountForm(p => ({ ...p, email: e.target.value }))} placeholder="email@company.com" />
              <label className="auth-label">Website</label>
              <input className="input" value={accountForm.website} onChange={e => setAccountForm(p => ({ ...p, website: e.target.value }))} placeholder="https://" />
              <label className="auth-label">Address</label>
              <input className="input" value={accountForm.address} onChange={e => setAccountForm(p => ({ ...p, address: e.target.value }))} placeholder="Office address" />
              <label className="auth-label">Notes</label>
              <textarea className="input textarea" rows={2} value={accountForm.notes} onChange={e => setAccountForm(p => ({ ...p, notes: e.target.value }))} placeholder="Optional notes" />
            </>)}

            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={() => { setAddOpen(false); setEditItem(null); }} disabled={saving}>Cancel</button>
              <button className="btn-primary" type="button" onClick={handleSave} disabled={saving}>
                {saving ? "Saving…" : editItem ? "Save Changes" : `Add ${addTarget === "lead" ? "Lead" : addTarget === "contact" ? "Contact" : "Account"}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Delete Confirm ── */}
      {deleteItem && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-card" style={{ maxWidth: 400 }}>
            <h3>Delete {tab === "leads" ? "Lead" : tab === "contacts" ? "Contact" : "Account"}</h3>
            <p>Are you sure you want to delete <strong>{deleteItem.name || deleteItem.companyName}</strong>? This cannot be undone.</p>
            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={() => setDeleteItem(null)} disabled={deleting}>Cancel</button>
              <button className="btn-primary" type="button" onClick={handleDelete} disabled={deleting} style={{ background: "var(--red)" }}>{deleting ? "Deleting…" : "Delete"}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
