"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useSubmitLock } from "../../../lib/use-submit-lock";
import { newClientId } from "../../../lib/client-id";

type VendorSummary = { id: string; companyName: string };
type ArtistSummary = { id: string; name: string };
type TeamSummary = { id: string; name: string; designation: string };

type EventCard = {
  id: string;
  companyName: string;
  eventName: string;
  pocName: string;
  pocPhone: string;
  phase: string;
  fromDate: string;
  toDate: string;
  vendorIds: string[];
  artistIds: string[];
  teamMemberIds: string[];
  vendorNames: string[];
  artistNames: string[];
  teamNames: string[];
};

const PHASE_ORDER = ["ONGOING", "PREPARATION", "BIDDING", "PITCHING", "IDEATION", "FINISHED"] as const;
const PHASE_LABELS: Record<string, string> = {
  ONGOING: "Ongoing", PREPARATION: "Preparation", BIDDING: "Bidding",
  PITCHING: "Pitching", IDEATION: "Ideation", FINISHED: "Finished"
};
const PHASE_COLORS: Record<string, string> = {
  ONGOING: "#ed3039", PREPARATION: "#42424a", BIDDING: "#5c5c66",
  PITCHING: "#82828c", IDEATION: "#b6b6bd", FINISHED: "#0f0f12"
};
const ALL_PHASES = ["IDEATION", "PITCHING", "BIDDING", "PREPARATION", "ONGOING", "FINISHED"];

const fmt = (iso: string) => {
  try { return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" }); }
  catch { return iso; }
};

/* One mapping for the list and for a freshly created event: POST answers with the same
   shape GET does, so the card is built from what the server actually stored. Building the
   chips from the local form instead meant a replayed create rendered the stored event's
   name next to vendors that were only ticked in this browser. */
const toCard = (e: any): EventCard => ({
  id: e.id,
  companyName: e.companyName,
  eventName: e.eventName,
  pocName: e.pocName,
  pocPhone: e.pocPhone,
  phase: e.phase,
  fromDate: e.fromDate,
  toDate: e.toDate,
  vendorIds: (e.vendors ?? []).map((ev: any) => ev.vendorId ?? ev.vendor?.id),
  artistIds: (e.artists ?? []).map((ea: any) => ea.artistId ?? ea.artist?.id),
  teamMemberIds: (e.teamMembers ?? []).map((et: any) => et.userId ?? et.user?.id),
  vendorNames: (e.vendors ?? []).map((ev: any) => ev.vendor?.companyName ?? "").filter(Boolean),
  artistNames: (e.artists ?? []).map((ea: any) => ea.artist?.name ?? "").filter(Boolean),
  /* Read the roster off the event itself: /api/team is ACTIVE-only, so a member who has
     since left would be missing from it and used to render a blank chip on the historic
     event they actually worked. */
  teamNames: (e.teamMembers ?? []).map((et: any) => et.user?.name ?? "").filter(Boolean)
});

const SkeletonEventCards = () => (
  <section style={{ marginTop: 8 }}>
    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
      <div className="skeleton" style={{ width: 12, height: 12, borderRadius: "50%" }} />
      <div className="skeleton" style={{ width: 120, height: 20 }} />
    </div>
    <div className="event-cards-grid">
      {[1, 2, 3].map((i) => (
        <div key={i} className="skeleton-event-card">
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <div className="skeleton" style={{ width: 80, height: 22, borderRadius: 999 }} />
            <div className="skeleton" style={{ width: 100, height: 14 }} />
          </div>
          <div className="skeleton" style={{ width: "75%", height: 20 }} />
          <div className="skeleton" style={{ width: "50%", height: 14 }} />
          <div style={{ display: "flex", gap: 12, marginTop: 4 }}>
            <div className="skeleton" style={{ width: 80, height: 13 }} />
            <div className="skeleton" style={{ width: 60, height: 13 }} />
          </div>
        </div>
      ))}
    </div>
  </section>
);

export default function EventsPage() {
  const router = useRouter();
  const [events, setEvents] = useState<EventCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [vendors, setVendors] = useState<VendorSummary[]>([]);
  const [artists, setArtists] = useState<ArtistSummary[]>([]);
  const [team, setTeam] = useState<TeamSummary[]>([]);
  const [addOpen, setAddOpen] = useState(false);
  /* The three pickers are only needed once the Add Event form is open, and each list is
     its own round trip to a database a continent away — keep them off first paint. */
  const [pickersLoaded, setPickersLoaded] = useState(false);
  const [pickersLoading, setPickersLoading] = useState(false);
  const [createError, setCreateError] = useState("");
  const { busy: saving, run: runSave } = useSubmitLock();

  /* Same id on every retry of one form, so a second click cannot create a second event.
     A new one is minted only once this one has actually been consumed by the server (a
     create, a replay or a 409) - NOT when the form is opened or reset. Re-minting on open
     is how a dropped response still produced a duplicate: the event had committed, the
     user closed the modal, pressed "+ Add Event", retyped it, and that second Save
     carried a brand-new id. */
  const [formId, setFormId] = useState(newClientId);

  const [form, setForm] = useState({
    companyName: "", eventName: "", pocName: "", pocPhone: "",
    phase: "IDEATION", fromDate: "", toDate: "",
    vendorIds: [] as string[], artistIds: [] as string[], teamMemberIds: [] as string[]
  });

  useEffect(() => {
    setLoading(true);
    fetch("/api/events")
      .then((r) => r.json())
      .then((evData: any[]) => {
        setEvents(evData.map(toCard));
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  /* Left unloaded on failure so the next time the form is opened it tries again. */
  const loadPickers = () => {
    if (pickersLoaded || pickersLoading) return;
    setPickersLoading(true);
    Promise.all([
      fetch("/api/vendors").then((r) => r.json()),
      fetch("/api/artists").then((r) => r.json()),
      fetch("/api/team").then((r) => r.json())
    ]).then(([vData, aData, tData]) => {
      setVendors(vData.map((v: any) => ({ id: v.id, companyName: v.companyName })));
      setArtists(aData.map((a: any) => ({ id: a.id, name: a.name })));
      setTeam(tData.map((t: any) => ({ id: t.id, name: t.name, designation: t.designation })));
      setPickersLoaded(true);
      setPickersLoading(false);
    }).catch(() => setPickersLoading(false));
  };

  const grouped = useMemo(() => {
    const map: Record<string, EventCard[]> = {};
    for (const p of PHASE_ORDER) map[p] = [];
    for (const ev of events) {
      const key = ev.phase.toUpperCase();
      if (map[key]) map[key].push(ev);
      else {
        if (!map[key]) map[key] = [];
        map[key].push(ev);
      }
    }
    return map;
  }, [events]);

  const resetForm = () => {
    setForm({ companyName: "", eventName: "", pocName: "", pocPhone: "", phase: "IDEATION", fromDate: "", toDate: "", vendorIds: [], artistIds: [], teamMemberIds: [] });
    setCreateError("");
  };

  const handleCreate = () =>
    runSave(async () => {
      setCreateError("");
      let res: Response;
      try {
        res = await fetch("/api/events", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...form, id: formId })
        });
      } catch {
        /* The form is left exactly as it was: pressing Save again resends the same id,
           so a request that did reach the server cannot produce a second event. */
        setCreateError("Could not reach the server. Check your connection and press Save Event again.");
        return;
      }
      if (!res.ok) {
        /* A 409 means this id belongs to someone else's event, so it can never succeed:
           the next Save has to carry a different one. */
        if (res.status === 409) setFormId(newClientId());
        setCreateError((await res.text()) || "Could not create this event. Try again.");
        return;
      }
      const created = await res.json();
      const card = toCard(created);
      /* A replayed create answers 200 with the event that already exists; adding it again
         would put two identical cards on the board. */
      setEvents((prev) => (prev.some((e) => e.id === card.id) ? prev : [card, ...prev]));
      /* The id has been used either way, so the next Save needs a fresh one. */
      setFormId(newClientId());

      if (created.replayed) {
        /* The event was committed by the earlier attempt and this request's body was
           never applied, so the card now on the board is the event as STORED, not what
           is typed here - the modal must not just close as if the edit had landed.
           Clearing the fields also leaves Save disabled, so nobody turns this into a
           second event by pressing it again. */
        resetForm();
        setCreateError(
          "This event had already been created a few moments ago, so the changes you just made were not saved. Close this form and open the event from the board to edit it."
        );
        return;
      }

      setAddOpen(false);
      resetForm();
    });

  const toggleMulti = (field: "vendorIds" | "artistIds" | "teamMemberIds", id: string) => {
    setForm((prev) => ({
      ...prev,
      [field]: prev[field].includes(id) ? prev[field].filter((x) => x !== id) : [...prev[field], id]
    }));
  };

  return (
    <>
      <section className="page-header">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div>
            <h1>Events</h1>
            <p>All events grouped by phase.</p>
          </div>
          <button className="btn-primary" type="button" onClick={() => { resetForm(); loadPickers(); setAddOpen(true); }}>
            + Add Event
          </button>
        </div>
      </section>

      {loading ? (
        <>
          <SkeletonEventCards />
          <SkeletonEventCards />
        </>
      ) : (
        <>
          {PHASE_ORDER.map((phase) => {
            const cards = grouped[phase];
            if (!cards || cards.length === 0) return null;
            const color = PHASE_COLORS[phase] ?? "#ed3039";
            return (
              <section key={phase} className="phase-section">
                <div className="phase-section-header">
                  <span className="phase-section-dot" style={{ background: color }} />
                  <h2>{PHASE_LABELS[phase] ?? phase}</h2>
                  <span className="muted">({cards.length})</span>
                </div>
                <div className="event-cards-grid">
                  {cards.map((ev) => (
                    <button
                      key={ev.id}
                      type="button"
                      className="event-card"
                      onClick={() => router.push(`/events/${ev.id}`)}
                    >
                      <div className="event-card-top">
                        <span className="event-card-phase" style={{ background: `${color}18`, color }}>{PHASE_LABELS[ev.phase.toUpperCase()] ?? ev.phase}</span>
                        <span className="event-card-dates">{fmt(ev.fromDate)} – {fmt(ev.toDate)}</span>
                      </div>
                      <h3 className="event-card-title">{ev.eventName}</h3>
                      <p className="event-card-company">{ev.companyName}</p>
                      <div className="event-card-meta">
                        <span>POC: {ev.pocName}</span>
                        {ev.vendorNames.length > 0 && <span>{ev.vendorNames.length} vendor{ev.vendorNames.length > 1 ? "s" : ""}</span>}
                        {ev.artistNames.length > 0 && <span>{ev.artistNames.length} artist{ev.artistNames.length > 1 ? "s" : ""}</span>}
                        {ev.teamNames.length > 0 && <span>{ev.teamNames.length} team</span>}
                      </div>
                      {ev.teamNames.length > 0 && (
                        <div className="event-card-avatars">
                          {ev.teamNames.slice(0, 4).map((name, i) => (
                            <span key={i} className="avatar" style={{ width: 28, height: 28, fontSize: 11, marginLeft: i > 0 ? -8 : 0 }}>{name.charAt(0)}</span>
                          ))}
                          {ev.teamNames.length > 4 && <span className="muted" style={{ marginLeft: 4 }}>+{ev.teamNames.length - 4}</span>}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </section>
            );
          })}

          {events.length === 0 && (
            <section className="panel">
              <div className="empty-state">No events yet. Click &quot;+ Add Event&quot; to create one.</div>
            </section>
          )}
        </>
      )}

      {addOpen && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-card" style={{ maxWidth: 520, maxHeight: "90vh", overflowY: "auto" }}>
            <h3>Add Event</h3>

            <label className="auth-label">Event Name</label>
            <input className="input" value={form.eventName} onChange={(e) => setForm((p) => ({ ...p, eventName: e.target.value }))} placeholder="e.g. Annual Gala 2026" />

            <label className="auth-label">Company Name</label>
            <input className="input" value={form.companyName} onChange={(e) => setForm((p) => ({ ...p, companyName: e.target.value }))} placeholder="Client company" />

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div>
                <label className="auth-label">POC Name</label>
                <input className="input" value={form.pocName} onChange={(e) => setForm((p) => ({ ...p, pocName: e.target.value }))} placeholder="Point of contact" />
              </div>
              <div>
                <label className="auth-label">POC Phone</label>
                <input className="input" value={form.pocPhone} onChange={(e) => setForm((p) => ({ ...p, pocPhone: e.target.value }))} placeholder="+91" />
              </div>
            </div>

            <label className="auth-label">Phase</label>
            <select className="input select" value={form.phase} onChange={(e) => setForm((p) => ({ ...p, phase: e.target.value }))}>
              {ALL_PHASES.map((p) => <option key={p} value={p}>{PHASE_LABELS[p]}</option>)}
            </select>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div>
                <label className="auth-label">Start Date</label>
                <input className="input" type="date" value={form.fromDate} onChange={(e) => setForm((p) => ({ ...p, fromDate: e.target.value }))} />
              </div>
              <div>
                <label className="auth-label">End Date</label>
                <input className="input" type="date" value={form.toDate} onChange={(e) => setForm((p) => ({ ...p, toDate: e.target.value }))} />
              </div>
            </div>

            <label className="auth-label">Velocity Team Members</label>
            <div className="checkbox-list">
              {!pickersLoaded ? (
                <p className="muted">{pickersLoading ? "Loading…" : "Could not load the team list. Close and reopen this form to try again."}</p>
              ) : (
                <>
                  {team.map((t) => (
                    <label key={t.id} className="checkbox-option">
                      <input type="checkbox" checked={form.teamMemberIds.includes(t.id)} onChange={() => toggleMulti("teamMemberIds", t.id)} />
                      <span>{t.name} <span className="muted">({t.designation})</span></span>
                    </label>
                  ))}
                  {team.length === 0 && <p className="muted">No team members in system yet.</p>}
                </>
              )}
            </div>

            <label className="auth-label">Vendors Involved</label>
            <div className="checkbox-list">
              {!pickersLoaded ? (
                <p className="muted">{pickersLoading ? "Loading…" : "Could not load the vendor list. Close and reopen this form to try again."}</p>
              ) : (
                <>
                  {vendors.map((v) => (
                    <label key={v.id} className="checkbox-option">
                      <input type="checkbox" checked={form.vendorIds.includes(v.id)} onChange={() => toggleMulti("vendorIds", v.id)} />
                      <span>{v.companyName}</span>
                    </label>
                  ))}
                  {vendors.length === 0 && <p className="muted">No vendors in system yet.</p>}
                </>
              )}
            </div>

            <label className="auth-label">Artists Involved</label>
            <div className="checkbox-list">
              {!pickersLoaded ? (
                <p className="muted">{pickersLoading ? "Loading…" : "Could not load the artist list. Close and reopen this form to try again."}</p>
              ) : (
                <>
                  {artists.map((a) => (
                    <label key={a.id} className="checkbox-option">
                      <input type="checkbox" checked={form.artistIds.includes(a.id)} onChange={() => toggleMulti("artistIds", a.id)} />
                      <span>{a.name}</span>
                    </label>
                  ))}
                  {artists.length === 0 && <p className="muted">No artists in system yet.</p>}
                </>
              )}
            </div>

            {createError && <p style={{ color: "var(--red)", marginTop: 12 }}>{createError}</p>}

            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={() => setAddOpen(false)} disabled={saving}>Cancel</button>
              <button className="btn-primary" type="button" onClick={handleCreate} disabled={saving || !form.eventName || !form.companyName || !form.fromDate || !form.toDate}>
                {saving ? "Saving…" : "Save Event"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
