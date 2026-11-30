"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import "./client-links.css";

/* Every open client link in the business, on one page.

   Two kinds of link land here, and the distinction matters because they give
   away different things:

     Photos & videos   /share/<token>  — an event's media gallery (MediaShare)
     Files             /files/<token>  — one artifact category, or one type
                                         folder inside it (ArtifactShare)

   They are listed together rather than on two tabs for the reason this page
   exists at all: the question staff ask is "what is out in the world right
   now", and splitting the answer in two is how you end up withdrawing the
   gallery and forgetting the deck. The Shares column is what tells them apart,
   and Copy and Delete know which API each row belongs to.

   Open only — both APIs filter to revokedAt null and expiresAt in the future,
   so an empty table genuinely means nothing is shared right now. */

type MediaLink = {
  id: string;
  folder: string | null;
  token: string;
  expiresAt: string;
  viewCount: number;
  lastViewedAt: string | null;
  createdAt: string;
  creator: { name: string; isPhotographer: boolean };
  event: { id: string; eventName: string; companyName: string } | null;
};

type ArtifactLink = {
  id: string;
  token: string;
  eventId: string;
  category: string;
  categoryLabel: string;
  kind: string | null;
  kindLabel: string | null;
  fileCount: number;
  expiresAt: string;
  viewCount: number;
  lastViewedAt: string | null;
  createdAt: string;
  creator: { name: string };
  event: { id: string; eventName: string; companyName: string } | null;
};

/** One row, whichever kind of link produced it. */
type TrackerLink = {
  /* Ids are unique per table, not across them, so the React key and the
     copied/selected row have to carry the kind as well. */
  key: string;
  kind: "media" | "files";
  id: string;
  /** What the link gives away, in words — the Shares column. */
  shares: string;
  /** Path on this origin, so Copy does not have to know the kind again. */
  path: string;
  expiresAt: string;
  viewCount: number;
  createdAt: string;
  creator: { name: string; isPhotographer: boolean };
  event: { id: string; eventName: string; companyName: string } | null;
};

const DAY_MS = 86_400_000;

/** Days until a link stops working; 0 once it is inside its last day. */
const daysLeft = (expiresAt: string) =>
  Math.max(0, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / DAY_MS));

const EXPIRING_SOON_DAYS = 3;

/* The summary, the filter and the row all ask this one question, using the real
   remaining time rather than the rounded day count. Rounding disagreed with itself:
   a link 3.4 days out rounds up to 4 days ("4 days left") yet ceil-based arithmetic
   put some inside the window and not others, so the count and the filter could show
   different sets under the same "within 3 days" label. */
const isExpiringSoon = (expiresAt: string) =>
  new Date(expiresAt).getTime() - Date.now() <= EXPIRING_SOON_DAYS * DAY_MS;

const shortDate = (value: string) =>
  new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/* Rejections come back as JSON {error}; an auth or server failure is plain text, so fall
   back to a sentence of our own rather than rendering "undefined". */
const readError = async (res: Response, fallback: string) => {
  const text = await res.text().catch(() => "");
  if (!text) return fallback;
  try {
    const body = JSON.parse(text);
    return typeof body?.error === "string" ? body.error : fallback;
  } catch {
    return text;
  }
};

const fromMedia = (l: MediaLink): TrackerLink => ({
  key: `media:${l.id}`,
  kind: "media",
  id: l.id,
  /* The folder when the link is scoped to one, because "Photos & videos" alone
     would read as the whole delivery. */
  shares: l.folder ? `Photos & videos · ${l.folder}` : "Photos & videos",
  path: `/share/${l.token}`,
  expiresAt: l.expiresAt,
  viewCount: l.viewCount,
  createdAt: l.createdAt,
  creator: l.creator,
  event: l.event
});

const fromArtifact = (l: ArtifactLink): TrackerLink => ({
  key: `files:${l.id}`,
  kind: "files",
  id: l.id,
  /* Category, and the type folder when the link is scoped to one — the same
     wording the client sees at the top of their own page. */
  shares: `Files · ${l.kindLabel ? `${l.categoryLabel} / ${l.kindLabel}` : l.categoryLabel} (${plural(l.fileCount, "file")})`,
  path: `/files/${l.token}`,
  expiresAt: l.expiresAt,
  viewCount: l.viewCount,
  createdAt: l.createdAt,
  /* Artifact links are employees-only to mint, so there is no photographer
     case to render — stated here rather than left for the badge to decide. */
  creator: { name: l.creator.name, isPhotographer: false },
  event: l.event
});

export default function ClientLinksPage() {
  const [links, setLinks] = useState<TrackerLink[]>([]);
  const [loading, setLoading] = useState(true);

  const [query, setQuery] = useState("");
  const [tppOnly, setTppOnly] = useState(false);
  const [unopenedOnly, setUnopenedOnly] = useState(false);
  const [expiringOnly, setExpiringOnly] = useState(false);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TrackerLink | null>(null);
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      /* Both trackers in parallel, and neither can fail the page: one feature
         being mid-deploy must not blank the other's links. */
      const [media, artifacts] = await Promise.all([
        fetch("/api/share?all=1")
          .then(async (res) => (res.ok ? ((await res.json()).links as MediaLink[]) ?? [] : []))
          .catch(() => [] as MediaLink[]),
        fetch("/api/artifact-shares?all=1")
          .then(async (res) => (res.ok ? ((await res.json()).shares as ArtifactLink[]) ?? [] : []))
          .catch(() => [] as ArtifactLink[])
      ]);

      if (cancelled) return;
      setLinks(
        [...media.map(fromMedia), ...artifacts.map(fromArtifact)].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        )
      );
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const summary = useMemo(() => {
    const events = new Set(links.map((l) => l.event?.id).filter(Boolean));
    const neverOpened = links.filter((l) => l.viewCount === 0).length;
    const soon = links.filter((l) => isExpiringSoon(l.expiresAt)).length;
    const fileLinks = links.filter((l) => l.kind === "files").length;
    return { events: events.size, neverOpened, soon, fileLinks, mediaLinks: links.length - fileLinks };
  }, [links]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return links.filter((l) => {
      if (q && !`${l.event?.eventName ?? ""} ${l.event?.companyName ?? ""}`.toLowerCase().includes(q)) return false;
      if (tppOnly && !l.creator.isPhotographer) return false;
      if (unopenedOnly && l.viewCount > 0) return false;
      if (expiringOnly && !isExpiringSoon(l.expiresAt)) return false;
      return true;
    });
  }, [links, query, tppOnly, unopenedOnly, expiringOnly]);

  const copy = async (link: TrackerLink) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${link.path}`);
      setCopiedKey(link.key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Clipboard is blocked on insecure origins and in some embedded browsers; nothing
      // to recover from — the row is still there to try again from another browser.
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setActionError("");
    setBusy(true);
    try {
      /* Each kind has its own table and its own route; both soft-revoke. */
      const endpoint = deleteTarget.kind === "files" ? "/api/artifact-shares" : "/api/share";
      const res = await fetch(`${endpoint}?id=${encodeURIComponent(deleteTarget.id)}`, { method: "DELETE" });
      if (!res.ok) {
        setActionError(await readError(res, "Could not delete this link."));
        return;
      }
      /* The server soft-revokes, so the row would not come back on a reload either —
         dropping it locally saves a round trip and keeps the summary honest. */
      setLinks((prev) => prev.filter((l) => l.key !== deleteTarget.key));
      setDeleteTarget(null);
    } catch {
      /* fetch only rejects on a transport failure; the link is almost certainly still
         open, so say so rather than leaving the dialog looking stuck. */
      setActionError("Could not reach the server. Check your connection and try again.");
    } finally {
      /* Always — otherwise a thrown request leaves the button disabled for good. */
      setBusy(false);
    }
  };

  return (
    <>
      <section className="page-header">
        <div>
          <h1>Client links</h1>
          <p>
            Every client link that is currently open, across all events — galleries of photos and videos, and links to
            an event&apos;s files. Anyone holding one of these can view and download what it covers without signing in.
          </p>
        </div>
      </section>

      <section className="panel">
        <div className="panel-header claims-header">
          <div>
            <h2>Open links ({links.length})</h2>
            <p className="cl-summary">
              {links.length === 0
                ? "Nothing is shared with a client right now."
                : `${plural(links.length, "open link")} across ${plural(summary.events, "event")} · ` +
                  `${summary.mediaLinks} photos & videos, ${summary.fileLinks} files · ` +
                  `${summary.neverOpened} never opened · ${summary.soon} expiring within ${EXPIRING_SOON_DAYS} days`}
            </p>
          </div>
          <div className="cl-toolbar">
            <input
              className="input cl-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search event or company"
              aria-label="Search by event name"
            />
            <label className="cl-toggle">
              <input type="checkbox" checked={tppOnly} onChange={(e) => setTppOnly(e.target.checked)} />
              Created by photographers
            </label>
            <label className="cl-toggle">
              <input type="checkbox" checked={unopenedOnly} onChange={(e) => setUnopenedOnly(e.target.checked)} />
              Never opened
            </label>
            <label className="cl-toggle">
              <input type="checkbox" checked={expiringOnly} onChange={(e) => setExpiringOnly(e.target.checked)} />
              Expiring within {EXPIRING_SOON_DAYS} days
            </label>
          </div>
        </div>
        <div className="panel-body">
          {loading ? (
            <p className="muted">Loading…</p>
          ) : links.length === 0 ? (
            <div className="empty-state">
              <p>No client links are open. Create one from the media or files section of an event.</p>
            </div>
          ) : visible.length === 0 ? (
            <div className="empty-state">
              <p>No open links match these filters.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="team-table">
                <thead>
                  <tr>
                    <th>Event</th>
                    <th>Shares</th>
                    <th>Created by</th>
                    <th>Created</th>
                    <th>Expires</th>
                    <th>Opened</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {visible.map((l) => {
                    const left = daysLeft(l.expiresAt);
                    const soon = isExpiringSoon(l.expiresAt);
                    return (
                      <tr key={l.key}>
                        <td className="cl-event-cell">
                          {l.event ? (
                            <>
                              <Link className="cl-event-link" href={`/events/${l.event.id}`}>
                                <strong>{l.event.eventName}</strong>
                              </Link>
                              <span>{l.event.companyName}</span>
                            </>
                          ) : (
                            <span className="muted">Event removed</span>
                          )}
                        </td>
                        <td className="cl-shares-cell">{l.shares}</td>
                        <td className="cl-creator-cell">
                          <strong>{l.creator.name}</strong>
                          {l.creator.isPhotographer ? <span className="cl-badge">Photographer</span> : null}
                        </td>
                        <td className="muted">{shortDate(l.createdAt)}</td>
                        <td className={soon ? "cl-soon" : undefined}>
                          {left === 0 ? "Today" : `${plural(left, "day")} left`}
                        </td>
                        <td className={l.viewCount === 0 ? "cl-never" : undefined}>
                          {l.viewCount === 0 ? "not opened yet" : `${l.viewCount}×`}
                        </td>
                        <td>
                          <div className="cl-actions">
                            <button className="btn-outline hover-text" type="button" onClick={() => copy(l)}>
                              {copiedKey === l.key ? "Copied" : "Copy link"}
                            </button>
                            <button
                              className="btn-outline hover-text"
                              type="button"
                              style={{ color: "var(--red)" }}
                              onClick={() => {
                                setActionError("");
                                setDeleteTarget(l);
                              }}
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Delete a link — irreversible from the client's side, so it is confirmed. */}
      {deleteTarget && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          /* Ignore a backdrop click mid-delete: closing the dialog unmounts it, so a
             failing delete's setActionError would render into nothing and the user would
             never learn why it failed. Mirrors EventMedia's share-delete dialog. */
          onClick={() => {
            if (!busy) setDeleteTarget(null);
          }}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>Delete this client link?</h3>
            <p>
              {deleteTarget.shares}
              {deleteTarget.event ? (
                <>
                  {" "}
                  — <strong>{deleteTarget.event.eventName}</strong>
                </>
              ) : null}
            </p>
            <p className="muted">The client will no longer be able to open this link.</p>
            {actionError ? (
              <p className="auth-error" role="alert">
                {actionError}
              </p>
            ) : null}
            <div className="modal-actions">
              <button
                className="btn-outline hover-text"
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={busy}
              >
                Cancel
              </button>
              <button
                className="btn-primary"
                type="button"
                onClick={handleDelete}
                disabled={busy}
                style={{ background: "var(--red)" }}
              >
                {busy ? "Deleting…" : "Delete link"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
