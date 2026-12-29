"use client";

import { useId, useMemo, useRef, useState } from "react";
import {
  BILL_ACCEPT,
  BILL_EXTENSIONS,
  SHEET_ACCEPT,
  SHEET_EXTENSIONS,
  ZIP_ACCEPT,
  ZIP_EXTENSIONS,
  rejectClaimFile
} from "../../lib/claim-files";
import { MAX_CLAIM_FILES, claimProblem, rupees, stampDay, type ClaimRecord } from "../../lib/claims";
import { uploadClaimFile, type Uploaded } from "../../lib/claim-upload";
import { useSubmitLock } from "../../lib/use-submit-lock";
import { displayNameFromFileUrl } from "../../lib/uploadKey";
import BillButtons from "./BillButtons";
import { DiscardLine, useDialogShell } from "./DialogShell";
import SearchSelect, { type SearchSelectOption } from "./SearchSelect";
import "./claims.css";

export type EventOption = { id: string; eventName: string; companyName: string };

type ItemDraft = { id: string; location: string; type: string; date: string; amount: string };

const ANY_ACCEPT = [BILL_ACCEPT, SHEET_ACCEPT, ZIP_ACCEPT].join(",");
const ANY_EXTENSIONS = [...BILL_EXTENSIONS, ...SHEET_EXTENSIONS, ...ZIP_EXTENSIONS];

/* An item's date is a calendar day stored as midnight UTC; the date input wants YYYY-MM-DD. */
const dayValue = (iso: string) => iso.slice(0, 10);

/* displayNameFromFileUrl throws on a malformed %-escape, and this runs during render. */
const nameOf = (fileUrl: string) => {
  try {
    return displayNameFromFileUrl(fileUrl);
  } catch {
    return "file";
  }
};

const fileKey = (file: File) => `${file.name}-${file.size}-${file.lastModified}`;

const draftOf = (claim: ClaimRecord): ItemDraft[] =>
  claim.items.map((item) => ({
    id: item.id,
    location: item.location ?? "",
    type: item.type ?? "",
    date: dayValue(item.date),
    amount: String(item.amount)
  }));

export default function ExpenseEditDialog({
  claim,
  events,
  onClose,
  onSaved,
  onPreview
}: {
  claim: ClaimRecord;
  /** The running events the claim form offers. The claim's own event is added here. */
  events: EventOption[];
  onClose: () => void;
  onSaved: (updated: ClaimRecord) => void;
  onPreview: (signedUrl: string) => void;
}) {
  const [eventId, setEventId] = useState(claim.eventId ?? "");
  const [items, setItems] = useState<ItemDraft[]>(() => draftOf(claim));
  const [removeIds, setRemoveIds] = useState<string[]>([]);
  const [added, setAdded] = useState<File[]>([]);
  const [pct, setPct] = useState<Record<string, number>>({});
  const [error, setError] = useState("");
  /* Files that reached storage. Kept so a save that fails after the upload does not
     pay for the upload a second time. */
  const doneUploads = useRef(new Map<File, Uploaded>());
  const { busy, run } = useSubmitLock();
  const titleId = useId();

  const before = useMemo(() => draftOf(claim), [claim]);
  const dirty =
    eventId !== (claim.eventId ?? "") ||
    removeIds.length > 0 ||
    added.length > 0 ||
    items.some((item, index) => {
      const was = before[index];
      return (
        !was ||
        item.location !== was.location ||
        item.type !== was.type ||
        item.date !== was.date ||
        item.amount !== was.amount
      );
    });

  const { cardRef, asking, tryClose, keep } = useDialogShell({ busy, dirty, onClose });

  /* The claim's own event stays on the list even once it is finished, so that saving an
     unrelated change does not quietly move the expense somewhere else. */
  const options = useMemo(() => {
    const list: SearchSelectOption[] = events.map((event) => ({ value: event.id, label: event.eventName, note: event.companyName }));
    if (claim.event && !list.some((option) => option.value === claim.event!.id)) {
      list.unshift({ value: claim.event.id, label: claim.event.eventName, note: claim.event.companyName });
    }
    if (!claim.eventId) {
      const stored = claim.items.find((item) => item.eventName.trim())?.eventName.trim();
      list.unshift({ value: "", label: stored ? `${stored} (event removed)` : "No event" });
    }
    return list;
  }, [events, claim]);

  const fileCount = claim.attachments.length - removeIds.length + added.length;

  const setItem = (id: string, field: keyof ItemDraft, value: string) => {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, [field]: value } : item)));
    setError("");
  };

  const toggleRemove = (id: string) =>
    setRemoveIds((prev) => (prev.includes(id) ? prev.filter((other) => other !== id) : [...prev, id]));

  const handleAdd = (input: HTMLInputElement) => {
    /* The box empties itself after each pick, so the same bill is easily picked twice. */
    const picked = Array.from(input.files ?? []).filter((file) => !added.some((have) => fileKey(have) === fileKey(file)));
    input.value = "";
    if (!picked.length) return;
    for (const file of picked) {
      const rejection = rejectClaimFile(file, ANY_EXTENSIONS, "A bill");
      if (rejection) {
        setError(rejection);
        return;
      }
    }
    if (fileCount + picked.length > MAX_CLAIM_FILES) {
      setError(`A claim can carry at most ${MAX_CLAIM_FILES} files. Take one off before adding another.`);
      return;
    }
    setError("");
    setAdded((prev) => [...prev, ...picked]);
  };

  const dropAdded = (file: File) => {
    doneUploads.current.delete(file);
    setAdded((prev) => prev.filter((other) => other !== file));
  };

  const save = () =>
    run(async () => {
      setError("");

      for (const [index, item] of items.entries()) {
        const amount = Number(item.amount);
        if (!item.date) {
          setError(`Expense ${index + 1} still needs a date.`);
          return;
        }
        if (!Number.isFinite(amount) || amount <= 0) {
          setError(`Expense ${index + 1} needs an amount greater than zero.`);
          return;
        }
      }

      const addFiles: Uploaded[] = [];
      for (const file of added) {
        const alreadyUp = doneUploads.current.get(file);
        const uploaded =
          alreadyUp ??
          /* "general" is the presign route's own fallback folder, for the rare claim
             whose event has been removed. */
          (await uploadClaimFile(file, eventId || "general", (percent) =>
            setPct((prev) => ({ ...prev, [fileKey(file)]: percent }))
          ));
        if (!uploaded) {
          setPct({});
          setError(`${file.name} did not finish uploading, so nothing was saved. Press Save again.`);
          return;
        }
        doneUploads.current.set(file, uploaded);
        addFiles.push(uploaded);
      }
      setPct({});

      let response: Response;
      try {
        response = await fetch(`/api/expense-claims/${claim.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            seen: claim.updatedAt,
            eventId: eventId || null,
            items: items.map((item) => ({
              id: item.id,
              location: item.location,
              type: item.type,
              date: item.date,
              amount: Number(item.amount)
            })),
            addFiles,
            removeFileIds: removeIds
          })
        });
      } catch {
        setError("Could not reach the server. Check your connection and press Save again.");
        return;
      }

      if (!response.ok) {
        setError(await claimProblem(response, "The change could not be saved. Please try again."));
        return;
      }

      const updated = (await response.json().catch(() => null)) as ClaimRecord | null;
      if (!updated?.id) {
        setError("The change could not be saved. Please try again.");
        return;
      }
      onSaved(updated);
    });

  const total = items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={tryClose}>
      <div className="modal-card claim-edit" ref={cardRef} onClick={(event) => event.stopPropagation()}>
        <h3 id={titleId}>Edit this expense</h3>
        <p className="muted">
          Filed {stampDay(claim.submittedAt)}. Your approver will see exactly what you changed.
          {claim.rejectedAt ? " This one was rejected, so saving a change sends it for approval again." : ""}
        </p>

        <label className="claim-field">
          <span className="auth-label">Event</span>
          <SearchSelect
            label="Event"
            noun="event"
            placeholder="Select event"
            options={options}
            value={eventId}
            disabled={busy}
            onChange={(picked) => {
              setEventId(picked);
              setError("");
            }}
          />
        </label>

        {items.map((item, index) => (
          <fieldset className="claim-edit-item" key={item.id} disabled={busy}>
            <legend className="auth-label">{items.length > 1 ? `Expense ${index + 1}` : "The expense"}</legend>
            <div className="claim-combined-grid">
              <label className="claim-field">
                <span className="auth-label">Location</span>
                <input
                  className="input"
                  placeholder="City / Venue"
                  value={item.location}
                  onChange={(event) => setItem(item.id, "location", event.target.value)}
                />
              </label>
              <label className="claim-field">
                <span className="auth-label">Type</span>
                <input
                  className="input"
                  placeholder="Travel, Food..."
                  value={item.type}
                  onChange={(event) => setItem(item.id, "type", event.target.value)}
                />
              </label>
              <label className="claim-field">
                <span className="auth-label">Date</span>
                <input
                  className="input"
                  type="date"
                  value={item.date}
                  onChange={(event) => setItem(item.id, "date", event.target.value)}
                />
              </label>
              <label className="claim-field">
                <span className="auth-label">Amount</span>
                <input
                  className="input"
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="0.00"
                  value={item.amount}
                  onChange={(event) => setItem(item.id, "amount", event.target.value)}
                />
              </label>
            </div>
          </fieldset>
        ))}

        {items.length > 1 ? <p className="muted">Comes to {rupees(total)}.</p> : null}

        <div className="claim-edit-files">
          <span className="auth-label">Bills on this expense</span>
          {claim.attachments.length === 0 ? (
            <p className="muted">None attached yet.</p>
          ) : (
            <ul className="claim-edit-filelist">
              {claim.attachments.map((file) => {
                const going = removeIds.includes(file.id);
                return (
                  <li key={file.id} className={going ? "claim-edit-going" : undefined}>
                    <span className={going ? "claim-edit-strike" : undefined}>{nameOf(file.fileUrl)}</span>
                    <BillButtons attachments={[file]} onPreview={onPreview} />
                    <button
                      type="button"
                      className="link-button hover-text"
                      disabled={busy}
                      onClick={() => toggleRemove(file.id)}
                    >
                      {going ? "Keep" : "Remove"}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {added.length ? (
            <ul className="claim-edit-filelist">
              {added.map((file) => (
                <li key={fileKey(file)}>
                  <span>
                    {file.name}
                    {pct[fileKey(file)] < 100 ? (
                      <span className="muted"> · uploading {pct[fileKey(file)]}%</span>
                    ) : null}
                  </span>
                  <button type="button" className="link-button hover-text" disabled={busy} onClick={() => dropAdded(file)}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          <label className="claim-field">
            <span className="auth-label">Add a bill, sheet or ZIP</span>
            <input
              className="input-file"
              type="file"
              multiple
              accept={ANY_ACCEPT}
              disabled={busy || fileCount >= MAX_CLAIM_FILES}
              aria-label="Add files to this expense"
              onChange={(event) => handleAdd(event.target)}
            />
            <span className="muted">
              {fileCount} of {MAX_CLAIM_FILES} files.
            </span>
          </label>
        </div>

        {error ? (
          <p className="auth-error" role="alert">
            {error}
          </p>
        ) : null}
        {asking ? <DiscardLine onDiscard={onClose} onKeep={keep} /> : null}

        <div className="modal-actions">
          <button className="btn-outline hover-text" type="button" onClick={tryClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn-primary" type="button" onClick={save} disabled={busy || !dirty}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </div>
      </div>
    </div>
  );
}
