"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { normalizeRole, ROLE_LEVELS } from "../../../lib/rbac";
import { useSubmitLock } from "../../../lib/use-submit-lock";

const ALL_ROLES = [
  "MANAGING_DIRECTOR", "HEAD_OF_OPERATIONS", "HEAD_OF_SPECIAL_PROJECTS",
  "GROWTH_PARTNER", "OPERATIONS_TEAM_MEMBER", "RESEARCH_AND_DEVELOPMENT_TEAM_MEMBER",
  "ACCOUNTANT", "PHOTOGRAPHER", "INTERN", "ASSISTANT", "FREELANCER"
];

const roleLabel = (r: string) => normalizeRole(r);

type User = {
  id: string;
  uid: string;
  name: string;
  email: string;
  designation: string;
  role: string;
  team: string | null;
  status: string;
};

export default function AdminPage() {
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);
  const [users, setUsers] = useState<User[]>([]);
  const [currentUserId, setCurrentUserId] = useState("");

  const { busy, run } = useSubmitLock();

  const [addOpen, setAddOpen] = useState(false);
  const [addForm, setAddForm] = useState({ uid: "", name: "", email: "", designation: "", role: "INTERN", team: "", password: "" });

  const [pwOpen, setPwOpen] = useState<User | null>(null);
  const [newPw, setNewPw] = useState("");

  const [editOpen, setEditOpen] = useState<User | null>(null);
  const [editForm, setEditForm] = useState({ name: "", email: "", designation: "", role: "", team: "", status: "" });

  const [deleteConfirm, setDeleteConfirm] = useState<User | null>(null);

  // Only ever one modal open at a time, so a single slot is enough for whichever save failed.
  const [actionError, setActionError] = useState("");

  const load = () => {
    fetch("/api/team?includeInactive=1&includePhotographers=1").then((r) => r.json()).then((d) => setUsers(d)).catch(() => {});
    fetch("/api/auth/me").then((r) => r.json()).then((d) => {
      setCurrentUserId(d.id);
      const role = normalizeRole(d.role) as keyof typeof ROLE_LEVELS;
      if (ROLE_LEVELS[role] !== 1) {
        router.replace("/");
      } else {
        setAuthorized(true);
      }
    }).catch(() => router.replace("/"));
  };

  useEffect(() => { load(); }, []);

  if (!authorized) return null;

  /* Rejections come back as JSON {error}; an auth or server failure is plain text, so fall
     back to a sentence of our own rather than rendering "undefined". */
  const readError = async (res: Response, fallback: string) => {
    try {
      const body = await res.json();
      return typeof body?.error === "string" ? body.error : fallback;
    } catch {
      return fallback;
    }
  };

  const handleAdd = () => run(async () => {
    setActionError("");
    let res: Response;
    try {
      res = await fetch("/api/team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(addForm)
      });
    } catch {
      setActionError("Could not reach the server. Check your connection and try again.");
      return;
    }
    if (!res.ok) {
      setActionError(await readError(res, "Could not create this user."));
      return;
    }
    setAddOpen(false);
    setAddForm({ uid: "", name: "", email: "", designation: "", role: "INTERN", team: "", password: "" });
    load();
  });

  const handleChangePw = () => run(async () => {
    if (!pwOpen || !newPw) return;
    setActionError("");
    const res = await fetch(`/api/admin/users/${pwOpen.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ newPassword: newPw })
    });
    if (!res.ok) {
      setActionError(await readError(res, "Could not reset the password."));
      return;
    }
    setPwOpen(null);
    setNewPw("");
  });

  const handleEdit = () => run(async () => {
    if (!editOpen) return;
    setActionError("");
    const res = await fetch(`/api/admin/users/${editOpen.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(editForm)
    });
    if (!res.ok) {
      setActionError(await readError(res, "Could not save these changes."));
      return;
    }
    setEditOpen(null);
    load();
  });

  const handleDelete = () => run(async () => {
    if (!deleteConfirm) return;
    setActionError("");
    const res = await fetch(`/api/admin/users/${deleteConfirm.id}`, { method: "DELETE" });
    if (!res.ok) {
      setActionError(await readError(res, "Could not delete this user."));
      return;
    }
    setDeleteConfirm(null);
    load();
  });

  const openEdit = (u: User) => {
    setActionError("");
    setEditOpen(u);
    setEditForm({ name: u.name, email: u.email, designation: u.designation, role: u.role, team: u.team ?? "", status: u.status });
  };

  return (
    <>
      <section className="page-header">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div>
            <h1>Admin Panel</h1>
            <p>Manage users, roles, and passwords.</p>
          </div>
          <button className="btn-primary" type="button" onClick={() => { setActionError(""); setAddOpen(true); }}>+ Add User</button>
        </div>
      </section>

      <section className="panel">
        <div className="panel-header"><h2>All Users ({users.length})</h2></div>
        <div className="panel-body">
          <div className="table-wrap">
            <table className="team-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>UID</th>
                  <th>Designation</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td><strong>{u.name}</strong></td>
                    <td>{u.email}</td>
                    <td className="muted">{u.uid}</td>
                    <td>{u.designation}</td>
                    <td><span className="phase-pill">{roleLabel(u.role)}</span></td>
                    <td><span className={`status-pill ${u.status === "ACTIVE" ? "active" : "inactive"}`}>{u.status === "ACTIVE" ? "Active" : "Inactive"}</span></td>
                    <td>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button className="btn-outline hover-text" type="button" onClick={() => openEdit(u)} style={{ padding: "4px 10px", fontSize: 12 }}>Edit</button>
                        <button className="btn-outline hover-text" type="button" onClick={() => { setActionError(""); setPwOpen(u); setNewPw(""); }} style={{ padding: "4px 10px", fontSize: 12 }}>Reset PW</button>
                        {u.id !== currentUserId && (
                          <button className="btn-outline hover-text" type="button" onClick={() => { setActionError(""); setDeleteConfirm(u); }} style={{ padding: "4px 10px", fontSize: 12, color: "var(--red)" }}>Delete</button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Add User Modal */}
      {addOpen && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-card" style={{ maxWidth: 480, maxHeight: "90vh", overflowY: "auto" }}>
            <h3>Add New User</h3>
            <label className="auth-label">Employee ID (UID)</label>
            <input className="input" value={addForm.uid} onChange={(e) => setAddForm((p) => ({ ...p, uid: e.target.value }))} placeholder="e.g. OPS-007" />
            <label className="auth-label">Full Name</label>
            <input className="input" value={addForm.name} onChange={(e) => setAddForm((p) => ({ ...p, name: e.target.value }))} placeholder="John Doe" />
            <label className="auth-label">Email</label>
            <input className="input" type="email" value={addForm.email} onChange={(e) => setAddForm((p) => ({ ...p, email: e.target.value }))} placeholder="john@velocityindia.net" />
            <label className="auth-label">Designation</label>
            <input className="input" value={addForm.designation} onChange={(e) => setAddForm((p) => ({ ...p, designation: e.target.value }))} placeholder="Operations Team Member" />
            <label className="auth-label">Role</label>
            <select className="input select" value={addForm.role} onChange={(e) => setAddForm((p) => ({ ...p, role: e.target.value }))}>
              {ALL_ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
            </select>
            <label className="auth-label">Team (optional)</label>
            <input className="input" value={addForm.team} onChange={(e) => setAddForm((p) => ({ ...p, team: e.target.value }))} placeholder="Operations" />
            <label className="auth-label">Password</label>
            <input className="input" type="text" value={addForm.password} onChange={(e) => setAddForm((p) => ({ ...p, password: e.target.value }))} placeholder="Leave blank for ChangeMe123!" />
            {actionError ? <p className="auth-error" role="alert">{actionError}</p> : null}
            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={() => setAddOpen(false)}>Cancel</button>
              <button className="btn-primary" type="button" onClick={handleAdd} disabled={busy || !addForm.uid || !addForm.name || !addForm.email}>{busy ? "Creating…" : "Create User"}</button>
            </div>
          </div>
        </div>
      )}

      {/* Change Password Modal */}
      {pwOpen && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-card">
            <h3>Reset Password</h3>
            <p className="muted">Changing password for <strong>{pwOpen.name}</strong> ({pwOpen.email})</p>
            <label className="auth-label">New Password</label>
            <input className="input" type="text" value={newPw} onChange={(e) => setNewPw(e.target.value)} placeholder="Enter new password" />
            {actionError ? <p className="auth-error" role="alert">{actionError}</p> : null}
            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={() => setPwOpen(null)}>Cancel</button>
              <button className="btn-primary" type="button" onClick={handleChangePw} disabled={busy || !newPw}>{busy ? "Saving…" : "Save Password"}</button>
            </div>
          </div>
        </div>
      )}

      {/* Edit User Modal */}
      {editOpen && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-card" style={{ maxWidth: 480, maxHeight: "90vh", overflowY: "auto" }}>
            <h3>Edit User</h3>
            <label className="auth-label">Full Name</label>
            <input className="input" value={editForm.name} onChange={(e) => setEditForm((p) => ({ ...p, name: e.target.value }))} />
            <label className="auth-label">Email</label>
            <input className="input" type="email" value={editForm.email} onChange={(e) => setEditForm((p) => ({ ...p, email: e.target.value }))} />
            <label className="auth-label">Designation</label>
            <input className="input" value={editForm.designation} onChange={(e) => setEditForm((p) => ({ ...p, designation: e.target.value }))} />
            <label className="auth-label">Role</label>
            <select className="input select" value={editForm.role} onChange={(e) => setEditForm((p) => ({ ...p, role: e.target.value }))}>
              {ALL_ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
            </select>
            <label className="auth-label">Team</label>
            <input className="input" value={editForm.team} onChange={(e) => setEditForm((p) => ({ ...p, team: e.target.value }))} />
            <label className="auth-label">Status</label>
            <select className="input select" value={editForm.status} onChange={(e) => setEditForm((p) => ({ ...p, status: e.target.value }))}>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
            </select>
            {actionError ? <p className="auth-error" role="alert">{actionError}</p> : null}
            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={() => setEditOpen(null)}>Cancel</button>
              <button className="btn-primary" type="button" onClick={handleEdit} disabled={busy}>{busy ? "Saving…" : "Save Changes"}</button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteConfirm && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-card">
            <h3>Delete User</h3>
            <p>Are you sure you want to permanently delete <strong>{deleteConfirm.name}</strong> ({deleteConfirm.email})?</p>
            <p className="muted">This will remove all their sessions and cannot be undone.</p>
            {actionError ? <p className="auth-error" role="alert">{actionError}</p> : null}
            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={() => setDeleteConfirm(null)}>Cancel</button>
              <button className="btn-primary" type="button" onClick={handleDelete} disabled={busy} style={{ background: "var(--red)" }}>{busy ? "Deleting…" : "Delete User"}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
