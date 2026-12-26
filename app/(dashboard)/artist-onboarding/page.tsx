"use client";

import { useEffect, useMemo, useState } from "react";
import DirectoryToolbar, { NoMatches, useDirectory } from "../../components/DirectoryToolbar";
import { ARTIST_KINDS, linkText, type DirectoryEntry } from "../../../lib/directory-search";
import { useSubmitLock } from "../../../lib/use-submit-lock";

type RatingEntry = {
  id?: string;
  rating: number;
  remarks: string;
  by: string;
  date: string;
};

type Artist = {
  id: string;
  name: string;
  phone: string;
  category: string;
  location: string;
  socialLink: string;
  status: "Active" | "Inactive";
  currentEvent: string;
  lastEvent: string;
  onboardedAt: string;
  onboardedBy: string;
  onboardedById: string;
  ratings: RatingEntry[];
};

type SessionUser = { id: string; name: string; role: string };

const createArtist = (userName: string): Artist => ({
  id: "",
  name: "",
  phone: "",
  category: "",
  location: "",
  socialLink: "",
  status: "Inactive",
  currentEvent: "",
  lastEvent: "",
  onboardedAt: new Date().toLocaleString(),
  onboardedBy: userName,
  onboardedById: "",
  ratings: []
});

/* What an artist has besides ratings and who added them, as the server sends it. */
const fromServer = (artist: any) => ({
  name: artist.name,
  phone: artist.phone,
  category: artist.category,
  location: artist.location ?? "",
  socialLink: artist.socialLink ?? "",
  status: (artist.status === "ACTIVE" ? "Active" : "Inactive") as Artist["status"],
  currentEvent: artist.currentEvent ?? "",
  lastEvent: artist.lastEvent ?? ""
});

const toServer = (artist: Artist) => ({
  name: artist.name,
  phone: artist.phone,
  category: artist.category,
  location: artist.location,
  socialLink: artist.socialLink,
  status: artist.status === "Active" ? "ACTIVE" : "INACTIVE",
  currentEvent: artist.currentEvent,
  lastEvent: artist.lastEvent
});

const toEntry = (artist: Artist): DirectoryEntry => ({
  id: artist.id,
  name: artist.name,
  location: artist.location,
  kind: artist.category,
  status: artist.status,
  addedBy: artist.onboardedBy,
  rating: artist.ratings.length
    ? artist.ratings.reduce((sum, entry) => sum + entry.rating, 0) / artist.ratings.length
    : null,
  text: [linkText(artist.socialLink), artist.currentEvent, artist.lastEvent],
  phone: artist.phone
});

/* The boxes for adding and for editing an artist. Only one of the two dialogs is ever open. */
function ArtistFields({ artist, onChange }: { artist: Artist; onChange: (change: Partial<Artist>) => void }) {
  return (
    <>
      <label className="auth-label" htmlFor="artist-name">
        Artist Name
      </label>
      <input
        id="artist-name"
        className="input"
        value={artist.name}
        onChange={(event) => onChange({ name: event.target.value })}
        placeholder="Artist name"
      />
      <label className="auth-label" htmlFor="artist-phone">
        Phone
      </label>
      <input
        id="artist-phone"
        className="input"
        value={artist.phone}
        onChange={(event) => onChange({ phone: event.target.value })}
        placeholder="Phone"
      />
      <label className="auth-label" htmlFor="artist-category">
        Category
      </label>
      <input
        id="artist-category"
        className="input"
        value={artist.category}
        onChange={(event) => onChange({ category: event.target.value })}
        placeholder="Singer, DJ, Host..."
      />
      <label className="auth-label" htmlFor="artist-location">
        Location
      </label>
      <input
        id="artist-location"
        className="input"
        value={artist.location}
        onChange={(event) => onChange({ location: event.target.value })}
        placeholder="City"
      />
      <label className="auth-label" htmlFor="artist-social">
        Social Media Link
      </label>
      <input
        id="artist-social"
        className="input"
        value={artist.socialLink}
        onChange={(event) => onChange({ socialLink: event.target.value })}
        placeholder="https://"
      />
      <label className="auth-label" htmlFor="artist-status">
        Status
      </label>
      <select
        id="artist-status"
        className="input select"
        value={artist.status}
        onChange={(event) => onChange({ status: event.target.value as Artist["status"] })}
      >
        <option value="Active">Active</option>
        <option value="Inactive">Inactive</option>
      </select>
      {artist.status === "Active" ? (
        <>
          <label className="auth-label" htmlFor="artist-event">
            Current Event
          </label>
          <input
            id="artist-event"
            className="input"
            value={artist.currentEvent}
            onChange={(event) => onChange({ currentEvent: event.target.value })}
            placeholder="Event name"
          />
        </>
      ) : null}
      <label className="auth-label" htmlFor="artist-last-event">
        Last Event
      </label>
      <input
        id="artist-last-event"
        className="input"
        value={artist.lastEvent}
        onChange={(event) => onChange({ lastEvent: event.target.value })}
        placeholder="Previous event name"
      />
    </>
  );
}

export default function ArtistOnboardingPage() {
  const [artists, setArtists] = useState<Artist[]>([]);
  const [loading, setLoading] = useState(true);
  /* A list that failed to load must not read as "No onboarded artists yet". */
  const [failed, setFailed] = useState(false);
  /* Who is signed in. This page used to credit every artist and rating to one fixed name. */
  const [sessionUser, setSessionUser] = useState<SessionUser | null>(null);
  const userName = sessionUser?.name ?? "";
  const directory = useDirectory(artists, toEntry, ARTIST_KINDS);
  const [ratingArtistId, setRatingArtistId] = useState<string | null>(null);
  const [historyArtistId, setHistoryArtistId] = useState<string | null>(null);
  const [ratingValue, setRatingValue] = useState("5");
  const [ratingRemarks, setRatingRemarks] = useState("");
  const [deleteArtistId, setDeleteArtistId] = useState<string | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [newArtist, setNewArtist] = useState<Artist>(createArtist(""));
  const [editForm, setEditForm] = useState<Artist | null>(null);
  const [editError, setEditError] = useState("");

  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((u) => u && setSessionUser({ id: u.id, name: u.name, role: u.role }))
      .catch(() => {});
  }, []);

  const loadArtists = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const response = await fetch("/api/artists");
      if (!response.ok) throw new Error("not loaded");
      const data = await response.json();
      const mapped = data.map((artist: any) => ({
        id: artist.id,
        ...fromServer(artist),
        onboardedAt: new Date(artist.onboardedAt).toLocaleString(),
        onboardedBy: artist.onboardedByUser?.name ?? artist.onboardedBy,
        onboardedById: artist.onboardedBy,
        ratings: (artist.ratings ?? []).map((rating: any) => ({
          id: rating.id,
          rating: rating.rating,
          remarks: rating.remarks ?? "",
          by: rating.userId,
          date: new Date(rating.createdAt).toLocaleString()
        }))
      }));
      setArtists(mapped);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadArtists();
  }, []);

  const ratingTarget = useMemo(
    () => artists.find((artist) => artist.id === ratingArtistId) ?? null,
    [ratingArtistId, artists]
  );

  const historyTarget = useMemo(
    () => artists.find((artist) => artist.id === historyArtistId) ?? null,
    [historyArtistId, artists]
  );

  const deleteTarget = useMemo(
    () => artists.find((artist) => artist.id === deleteArtistId) ?? null,
    [deleteArtistId, artists]
  );

  const getAverageRating = (ratings: RatingEntry[]) => {
    if (ratings.length === 0) return "—";
    const total = ratings.reduce((sum, entry) => sum + entry.rating, 0);
    return (total / ratings.length).toFixed(1);
  };

  const handleAddArtist = () => {
    setIsAddOpen(true);
    setNewArtist(createArtist(userName));
  };

  const { busy: creating, run: runCreate } = useSubmitLock();
  const { busy: rating, run: runRating } = useSubmitLock();
  const { busy: editSaving, run: runEdit } = useSubmitLock();

  /* The server checks this again: whoever onboarded the artist, or the MD. */
  const canEditArtist = (artist: Artist) =>
    !!sessionUser && (sessionUser.role === "Managing Director" || artist.onboardedById === sessionUser.id);

  const openEditArtist = (artist: Artist) => {
    setEditError("");
    setEditForm({ ...artist });
  };

  const handleSaveEdit = () => runEdit(async () => {
    if (!editForm) return;
    setEditError("");
    try {
      const response = await fetch(`/api/artists/${editForm.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(toServer(editForm))
      });
      if (!response.ok) {
        const reason = response.status < 500 ? await response.text() : "";
        setEditError(reason || "Your changes could not be saved. Please try again.");
        return;
      }
      const updated = await response.json();
      setArtists((prev) =>
        prev.map((artist) => (artist.id === updated.id ? { ...artist, ...fromServer(updated) } : artist))
      );
      setEditForm(null);
    } catch {
      setEditError("Your changes could not be saved. Check your connection and try again.");
    }
  });

  const handleCreateArtist = () => runCreate(async () => {
    const response = await fetch("/api/artists", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(toServer(newArtist))
    });
    if (!response.ok) return;
    const created = await response.json();
    setArtists((prev) => [
      {
        id: created.id,
        ...fromServer(created),
        onboardedAt: new Date(created.onboardedAt).toLocaleString(),
        onboardedBy: created.onboardedByUser?.name ?? userName,
        onboardedById: created.onboardedBy,
        ratings: []
      },
      ...prev
    ]);
    /* Otherwise a filter that is still on could hide the artist just added. */
    directory.reset();
    setIsAddOpen(false);
  });

  const handleRemoveArtist = async (id: string) => {
    const response = await fetch(`/api/artists/${id}`, { method: "DELETE" });
    if (!response.ok) return;
    setArtists((prev) => prev.filter((artist) => artist.id !== id));
  };

  const handleSubmitRating = () => runRating(async () => {
    if (!ratingTarget) return;
    const response = await fetch(`/api/artists/${ratingTarget.id}/ratings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rating: ratingValue, remarks: ratingRemarks })
    });
    if (!response.ok) return;
    const entry = await response.json();
    setArtists((prev) =>
      prev.map((artist) =>
        artist.id === ratingTarget.id
          ? {
              ...artist,
              ratings: [
                {
                  id: entry.id,
                  rating: entry.rating,
                  remarks: entry.remarks ?? "",
                  by: userName,
                  date: new Date(entry.createdAt).toLocaleString()
                },
                ...artist.ratings
              ]
            }
          : artist
      )
    );
    setRatingArtistId(null);
    setRatingRemarks("");
    setRatingValue("5");
  });

  useEffect(() => {
    const loadHistory = async () => {
      if (!historyArtistId) return;
      const response = await fetch(`/api/artists/${historyArtistId}/ratings`);
      if (!response.ok) return;
      const data = await response.json();
      setArtists((prev) =>
        prev.map((artist) =>
          artist.id === historyArtistId
            ? {
                ...artist,
                ratings: data.map((entry: any) => ({
                  id: entry.id,
                  rating: entry.rating,
                  remarks: entry.remarks ?? "",
                  by: entry.user?.name ?? entry.userId,
                  date: new Date(entry.createdAt).toLocaleString()
                }))
              }
            : artist
        )
      );
    };
    loadHistory();
    /* The id, not the artist: loading ratings replaces the artist, which would load them again, forever. */
  }, [historyArtistId]);

  return (
    <>
      <section className="page-header">
        <div>
          <h1>Artist Onboarding</h1>
          <p>Track artist onboarding, status, and ratings.</p>
        </div>
      </section>

      <section className="panel">
        <div className="panel-header claims-header">
          <div>
            <h2>Artists</h2>
            {userName && <p className="muted">Logged in as: {userName}</p>}
          </div>
          <div className="claims-actions">
            <button className="btn-outline hover-text" type="button" onClick={handleAddArtist}>
              Add Artist
            </button>
          </div>
        </div>
        <DirectoryToolbar
          directory={directory}
          noun="artists"
          kindLabel="Category"
          placeholder="Search by name, phone, location or category"
        />
        <div className="panel-body">
          <div className="table-wrap">
            <table className="vendor-table">
              <thead>
                <tr>
                  <th>S.No</th>
                  <th>Artist Name</th>
                  <th>Ph No</th>
                  <th>Category</th>
                  <th>Location</th>
                  <th>Social Link</th>
                  <th>Status</th>
                  <th>Last Event</th>
                  <th>Rating</th>
                  <th>History</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {/* Above the rows, not instead of them: one added after a failed load must still
                    show, or it looks unsaved and gets added twice. */}
                {failed ? (
                  <tr>
                    <td colSpan={11}>
                      <div className="empty-state" role="alert">
                        <p>The {artists.length > 0 ? "other " : ""}artists could not be loaded.</p>
                        <button className="btn-outline hover-text" type="button" onClick={loadArtists}>
                          Try again
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : null}
                {loading && artists.length === 0 ? (
                  <tr>
                    <td colSpan={11}>
                      <div className="empty-state">Loading artists…</div>
                    </td>
                  </tr>
                ) : artists.length === 0 ? (
                  failed ? null : (
                    <tr>
                      <td colSpan={11}>
                        <div className="empty-state">No onboarded artists yet.</div>
                      </td>
                    </tr>
                  )
                ) : directory.shown.length === 0 ? (
                  <tr>
                    <td colSpan={11}>
                      <NoMatches noun="artists" onClear={directory.clear} />
                    </td>
                  </tr>
                ) : (
                  directory.shown.map((artist, index) => (
                    <tr key={artist.id}>
                      <td>{index + 1}</td>
                      <td>{artist.name || "—"}</td>
                      <td>{artist.phone || "—"}</td>
                      <td>{artist.category || "—"}</td>
                      <td>{artist.location || "—"}</td>
                      <td>{artist.socialLink || "—"}</td>
                      <td>
                        <span className={`status-pill ${artist.status === "Active" ? "active" : "inactive"}`}>
                          {artist.status}
                        </span>
                        {artist.status === "Active" && artist.currentEvent ? (
                          <div className="cell-meta">Event: {artist.currentEvent}</div>
                        ) : null}
                        <div className="cell-meta">
                          Onboarded {artist.onboardedAt} by {artist.onboardedBy}
                        </div>
                      </td>
                      <td>{artist.lastEvent || "—"}</td>
                      <td>
                        <button
                          className="rating-button hover-text"
                          type="button"
                          onClick={() => setRatingArtistId(artist.id)}
                        >
                          {getAverageRating(artist.ratings)}
                        </button>
                      </td>
                      <td>
                        <button
                          className="link-button hover-text"
                          type="button"
                          onClick={() => setHistoryArtistId(artist.id)}
                        >
                          View
                        </button>
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                          {canEditArtist(artist) ? (
                            <button
                              className="edit-btn"
                              type="button"
                              aria-label={`Edit ${artist.name || "artist"}`}
                              onClick={() => openEditArtist(artist)}
                            >
                              ✎ Edit
                            </button>
                          ) : null}
                          <button
                            className="row-remove"
                            type="button"
                            aria-label="Delete artist"
                            onClick={() => {
                              setDeleteArtistId(artist.id);
                              setDeleteConfirmText("");
                            }}
                          >
                            ×
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {ratingTarget ? (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-card">
            <h3>Rate Artist</h3>
            <p className="muted">{ratingTarget.name || "Artist"}</p>
            <label className="auth-label" htmlFor="rating">
              Rating (out of 5)
            </label>
            <select
              id="rating"
              className="input select"
              value={ratingValue}
              onChange={(event) => setRatingValue(event.target.value)}
            >
              {["5", "4", "3", "2", "1"].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <label className="auth-label" htmlFor="remarks">
              Remarks
            </label>
            <textarea
              id="remarks"
              className="input textarea"
              rows={3}
              value={ratingRemarks}
              onChange={(event) => setRatingRemarks(event.target.value)}
              placeholder="Add remarks"
            />
            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={() => setRatingArtistId(null)} disabled={rating}>
                Cancel
              </button>
              <button className="btn-primary" type="button" onClick={handleSubmitRating} disabled={rating}>
                {rating ? "Saving…" : "Save Rating"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {historyTarget ? (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-card">
            <h3>Rating History</h3>
            <p className="muted">{historyTarget.name || "Artist"}</p>
            <div className="history-list">
              {historyTarget.ratings.length === 0 ? (
                <p className="muted">No ratings yet.</p>
              ) : (
                historyTarget.ratings.map((entry, index) => (
                  <div key={`${entry.by}-${entry.date}-${index}`} className="history-item">
                    <div>
                      <strong>{entry.rating}/5</strong> by {entry.by}
                    </div>
                    <div className="muted">{entry.date}</div>
                    {entry.remarks ? <div>{entry.remarks}</div> : null}
                  </div>
                ))
              )}
            </div>
            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={() => setHistoryArtistId(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {deleteTarget ? (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-card">
            <h3>Delete Artist</h3>
            <p className="muted">
              Are you sure you want to delete <strong>{deleteTarget.name || "this artist"}</strong>?
            </p>
            <label className="auth-label" htmlFor="delete-confirm">
              Type DELETE to confirm
            </label>
            <input
              id="delete-confirm"
              className="input"
              value={deleteConfirmText}
              onChange={(event) => setDeleteConfirmText(event.target.value)}
              placeholder="DELETE"
            />
            <div className="modal-actions">
              <button
                className="btn-outline hover-text"
                type="button"
                onClick={() => setDeleteArtistId(null)}
              >
                Cancel
              </button>
              <button
                className="btn-primary"
                type="button"
                disabled={deleteConfirmText !== "DELETE"}
                onClick={() => {
                  if (!deleteTarget || deleteConfirmText !== "DELETE") return;
                  handleRemoveArtist(deleteTarget.id);
                  setDeleteArtistId(null);
                  setDeleteConfirmText("");
                }}
              >
                Delete Artist
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {isAddOpen ? (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-card">
            <h3>Add Artist</h3>
            <ArtistFields artist={newArtist} onChange={(change) => setNewArtist((prev) => ({ ...prev, ...change }))} />
            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={() => setIsAddOpen(false)} disabled={creating}>
                Cancel
              </button>
              <button className="btn-primary" type="button" onClick={handleCreateArtist} disabled={creating}>
                {creating ? "Saving…" : "Save Artist"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {editForm ? (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="edit-artist-title">
          <div className="modal-card">
            <h3 id="edit-artist-title">Edit Artist</h3>
            <ArtistFields
              artist={editForm}
              onChange={(change) => setEditForm((prev) => prev && { ...prev, ...change })}
            />
            {editError ? (
              <p className="auth-error" role="alert">
                {editError}
              </p>
            ) : null}
            <div className="modal-actions">
              <button className="btn-outline hover-text" type="button" onClick={() => setEditForm(null)} disabled={editSaving}>
                Cancel
              </button>
              <button className="btn-primary" type="button" onClick={handleSaveEdit} disabled={editSaving}>
                {editSaving ? "Saving…" : "Save Changes"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
