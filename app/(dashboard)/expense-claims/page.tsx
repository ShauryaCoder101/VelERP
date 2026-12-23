"use client";

import { useEffect, useState } from "react";
import {
  BILL_ACCEPT,
  BILL_EXTENSIONS,
  SHEET_ACCEPT,
  SHEET_EXTENSIONS,
  ZIP_ACCEPT,
  ZIP_EXTENSIONS,
  contentTypeFor,
  rejectClaimFile
} from "../../../lib/claim-files";
import { newClientId } from "../../../lib/client-id";
import { useSubmitLock } from "../../../lib/use-submit-lock";

type EventOption = { id: string; eventName: string; companyName: string };

type Uploaded = { fileUrl: string; fileType: string };

type ClaimRow = {
  /* A UUID, not a counter. It is the React key, and it is also sent as body.id
     so a retry after a failed POST lands on the same claim instead of a second
     one. prev.length + 1 collided the moment a row was removed: delete row 2 of
     3 and the next "Add a Row" is another 3. */
  id: string;
  eventId: string;
  location: string;
  type: string;
  date: string;
  amount: string;
  attachment: File | null;
  /* What was already uploaded for this row, with the exact File it came from.
     If the POST failed but the PUT succeeded, a retry reuses this instead of
     paying for the upload twice - unless the person has since picked a
     different file, which is why the File itself is kept, not just a flag. */
  uploaded?: { file: File; result: Uploaded };
  pct?: number;
  error?: string;
};

type CombinedForm = {
  id: string;
  eventId: string;
  location: string;
  date: string;
  amount: string;
  sheet: File | null;
  zip: File | null;
  sheetUploaded?: { file: File; result: Uploaded };
  zipUploaded?: { file: File; result: Uploaded };
};

type Mode = "separate" | "combined";

/* Shared helper, not crypto.randomUUID directly: randomUUID only exists in a secure
   context, and createRow() runs inside a useState initializer - on plain http (the dev
   server opened from a phone on the office LAN) the bare call throws during the first
   render and blanks the whole page. */
const newId = newClientId;

const createRow = (): ClaimRow => ({
  id: newId(),
  eventId: "",
  location: "",
  type: "",
  date: "",
  amount: "",
  attachment: null
});

const createCombined = (): CombinedForm => ({
  id: newId(),
  eventId: "",
  location: "",
  date: "",
  amount: "",
  sheet: null,
  zip: null
});

const rowIsBlank = (row: ClaimRow) =>
  !row.eventId && !row.location && !row.type && !row.date && !row.amount && !row.attachment;

const rupees = (n: number) =>
  `₹${n.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;

/* The PUT, over XMLHttpRequest rather than fetch, purely for upload progress:
   a 600 MB bills ZIP on an Indian office connection is minutes of a button that
   would otherwise just say "Uploading…".

   The Content-Type header must be byte-for-byte the fileType sent to presign -
   it is signed into the URL, and storage answers a mismatch with 403. */
const putWithProgress = (
  uploadUrl: string,
  file: File,
  contentType: string,
  onPct: (pct: number) => void
) =>
  new Promise<boolean>((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadUrl);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onPct(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300);
    xhr.onerror = () => resolve(false);
    xhr.onabort = () => resolve(false);
    xhr.send(file);
  });

export default function ExpenseClaimsPage() {
  const [mode, setMode] = useState<Mode>("separate");
  const [events, setEvents] = useState<EventOption[]>([]);

  /* Both forms are held at once so switching tabs never discards typing. */
  const [rows, setRows] = useState<ClaimRow[]>([createRow()]);
  const [combined, setCombined] = useState<CombinedForm>(createCombined());

  const { busy: submitting, run: runSubmit } = useSubmitLock();
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [combinedPct, setCombinedPct] = useState<{ sheet?: number; zip?: number }>({});

  useEffect(() => {
    fetch("/api/events")
      .then((r) => r.json())
      .then((data: any[]) => {
        const active = data
          .filter((e) => e.phase !== "FINISHED")
          .map((e) => ({ id: e.id, eventName: e.eventName, companyName: e.companyName }));
        setEvents(active);
      })
      .catch(() => {});
  }, []);

  const handleRowChange = (id: string, field: keyof ClaimRow, value: string | File | null) => {
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, [field]: value, error: undefined } : row)));
  };

  /* A refused file is cleared from the input too, or its name stays on screen as if it
     were attached. */
  const handleRowFile = (id: string, input: HTMLInputElement) => {
    const file = input.files?.[0] ?? null;
    if (file) {
      const rejection = rejectClaimFile(file, BILL_EXTENSIONS, "A bill");
      if (rejection) {
        input.value = "";
        setRows((prev) => prev.map((row) => (row.id === id ? { ...row, attachment: null, error: rejection } : row)));
        return;
      }
    }
    handleRowChange(id, "attachment", file);
  };

  const handleAddRow = () => setRows((prev) => [...prev, createRow()]);

  const handleRemoveRow = (id: string) =>
    setRows((prev) => {
      const next = prev.filter((row) => row.id !== id);
      return next.length ? next : [createRow()];
    });

  const handleCombinedFile = (field: "sheet" | "zip", input: HTMLInputElement) => {
    const file = input.files?.[0] ?? null;
    if (file) {
      const rejection =
        field === "sheet"
          ? rejectClaimFile(file, SHEET_EXTENSIONS, "The expense sheet")
          : rejectClaimFile(file, ZIP_EXTENSIONS, "The bills archive");
      if (rejection) {
        input.value = "";
        setFormError(rejection);
        setCombined((prev) => ({ ...prev, [field]: null }));
        return;
      }
    }
    setFormError(null);
    setCombined((prev) => ({ ...prev, [field]: file }));
  };

  /* Presign + PUT. fileSize is deliberately NOT sent: declaring it switches
     anything over 16 MB to the multipart endpoint, whose CORS setup on the
     documents bucket has never been verified, and a bills ZIP is routinely
     bigger than that. */
  const uploadClaimFile = async (
    file: File,
    eventId: string,
    onPct: (pct: number) => void
  ): Promise<Uploaded | null> => {
    const fileType = contentTypeFor(file.name);
    try {
      const presignRes = await fetch("/api/uploads/presign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: file.name, fileType, eventId })
      });
      if (!presignRes.ok) return null;
      const { uploadUrl, fileUrl } = await presignRes.json();
      if (!uploadUrl || !fileUrl) return null;

      const ok = await putWithProgress(uploadUrl, file, fileType, onPct);
      if (!ok) return null;

      return { fileUrl, fileType };
    } catch {
      return null;
    }
  };

  /* This route answers with JSON {error}, but the auth gate in front of it answers with a
     bare "Forbidden" - neither reads as English on screen, which is what showing
     res.text() produced. */
  const readClaimError = async (res: Response): Promise<string> => {
    if (res.status === 401 || res.status === 403) {
      return "Your session has expired. Reload the page and sign in again, then press Submit.";
    }
    try {
      const body = await res.json();
      if (typeof body?.error === "string" && body.error) return body.error;
    } catch {
      /* Not JSON - fall through to the sentence below. */
    }
    return "The server could not save this claim. Wait a moment and press Submit again.";
  };

  const postClaim = async (payload: unknown): Promise<{ ok: boolean; replayed?: boolean; message?: string }> => {
    try {
      const res = await fetch("/api/expense-claims", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!res.ok) return { ok: false, message: await readClaimError(res) };
      /* `replayed` means an earlier attempt with this same id had already been committed
         and only its response was lost. The claim is filed - but with THAT attempt's
         values, so anything edited since (a corrected total, a different sheet) was not
         saved and must not be reported as filed. */
      const saved = await res.json().catch(() => null);
      return { ok: true, replayed: saved?.replayed === true };
    } catch {
      return { ok: false, message: "Could not reach the server. Check your connection and press Submit again." };
    }
  };

  const submitSeparate = async () => {
    const candidates = rows.filter((row) => !rowIsBlank(row));
    if (candidates.length === 0) {
      setFormError("There is nothing to submit yet. Fill in at least one row.");
      return;
    }

    /* Validated BEFORE anything uploads, and every complaint is attached to the
       row it belongs to. The old code silently skipped incomplete rows and then
       cleared the form, so a half-filled row looked filed and was not. */
    const problems = new Map<string, string>();
    candidates.forEach((row) => {
      /* The S.No on screen, which counts the blank rows skipped above. */
      const number = rows.indexOf(row) + 1;
      const missing: string[] = [];
      if (!row.eventId) missing.push("an event");
      if (!row.date) missing.push("a date");
      if (!row.amount) missing.push("an amount");
      if (missing.length) {
        problems.set(row.id, `Row ${number} still needs ${missing.join(", ")}.`);
        return;
      }
      const amount = Number(row.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        problems.set(row.id, `Row ${number} needs an amount greater than zero.`);
      }
    });

    if (problems.size) {
      setRows((prev) => prev.map((row) => ({ ...row, error: problems.get(row.id) ?? row.error })));
      setFormError("Some rows are incomplete. Nothing has been submitted - fix them and press Submit again.");
      return;
    }

    const savedIds: string[] = [];
    /* Filed, but by an earlier attempt - so these leave the form like any other saved row
       and are kept out of the total this submit reports. */
    const replayedIds: string[] = [];
    const failures = new Map<string, string>();
    const uploadsKept = new Map<string, { file: File; result: Uploaded }>();
    let savedTotal = 0;

    for (const row of candidates) {
      const selectedEvent = events.find((ev) => ev.id === row.eventId);

      let attachments: Uploaded[] = [];
      if (row.attachment) {
        const cached = row.uploaded && row.uploaded.file === row.attachment ? row.uploaded.result : null;
        const uploaded =
          cached ??
          (await uploadClaimFile(row.attachment, row.eventId, (pct) =>
            setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, pct } : r)))
          ));

        if (!uploaded) {
          /* No claim without its bill. Filing it anyway is what produced claims
             the accountant could not approve because there was nothing to see. */
          failures.set(row.id, "The bill did not finish uploading, so this row was not filed. Press Submit again.");
          continue;
        }
        attachments = [uploaded];
        uploadsKept.set(row.id, { file: row.attachment, result: uploaded });
      }

      const amount = Number(row.amount);
      const result = await postClaim({
        id: row.id,
        eventId: row.eventId,
        items: [
          {
            eventName: selectedEvent?.eventName ?? "",
            location: row.location,
            type: row.type,
            date: row.date,
            amount
          }
        ],
        attachments
      });

      if (result.ok) {
        savedIds.push(row.id);
        if (result.replayed) replayedIds.push(row.id);
        else savedTotal += amount;
      } else {
        failures.set(row.id, result.message ?? "This row was not filed. Press Submit again.");
      }
    }

    /* Only what actually saved leaves the form. Everything else stays on screen
       with the file still attached and the reason next to it. */
    setRows((prev) => {
      const kept = prev
        .filter((row) => !savedIds.includes(row.id))
        .map((row) => ({
          ...row,
          pct: undefined,
          error: failures.get(row.id) ?? undefined,
          uploaded: uploadsKept.get(row.id) ?? row.uploaded
        }));
      return kept.length ? kept : [createRow()];
    });

    const filedNow = savedIds.length - replayedIds.length;
    if (filedNow) {
      setSuccess(`Filed ${filedNow} claim${filedNow !== 1 ? "s" : ""} totalling ${rupees(savedTotal)}.`);
    }

    const notices: string[] = [];
    if (replayedIds.length) {
      notices.push(
        `${replayedIds.length} row${replayedIds.length !== 1 ? "s had" : " had"} already been filed earlier, so the changes you just made there were not saved. Open the event's page to check what was filed.`
      );
    }
    if (failures.size) {
      notices.push(`${failures.size} row${failures.size !== 1 ? "s were" : " was"} not filed. See the message on each row.`);
    }
    setFormError(notices.length ? notices.join(" ") : null);
  };

  const submitCombined = async () => {
    const amount = Number(combined.amount);
    const missing: string[] = [];
    if (!combined.eventId) missing.push("an event");
    if (!combined.date) missing.push("a date");
    if (!combined.amount) missing.push("a total amount");
    if (missing.length) {
      setFormError(`This claim still needs ${missing.join(", ")}.`);
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      setFormError("The total amount has to be greater than zero.");
      return;
    }
    if (!combined.sheet && !combined.zip) {
      setFormError("Attach the expense sheet, the bills ZIP, or both.");
      return;
    }

    const attachments: Uploaded[] = [];
    const nextUploads: Partial<CombinedForm> = {};

    if (combined.sheet) {
      const cached =
        combined.sheetUploaded && combined.sheetUploaded.file === combined.sheet
          ? combined.sheetUploaded.result
          : null;
      const uploaded =
        cached ??
        (await uploadClaimFile(combined.sheet, combined.eventId, (pct) =>
          setCombinedPct((prev) => ({ ...prev, sheet: pct }))
        ));
      if (!uploaded) {
        setCombinedPct({});
        setFormError("The expense sheet did not finish uploading, so nothing was filed. Press Submit again.");
        return;
      }
      attachments.push(uploaded);
      nextUploads.sheetUploaded = { file: combined.sheet, result: uploaded };
    }

    if (combined.zip) {
      const cached =
        combined.zipUploaded && combined.zipUploaded.file === combined.zip ? combined.zipUploaded.result : null;
      const uploaded =
        cached ??
        (await uploadClaimFile(combined.zip, combined.eventId, (pct) =>
          setCombinedPct((prev) => ({ ...prev, zip: pct }))
        ));
      if (!uploaded) {
        setCombinedPct({});
        /* The sheet may already be up. Keeping it means a retry does not
           re-upload it. */
        setCombined((prev) => ({ ...prev, ...nextUploads }));
        setFormError("The bills ZIP did not finish uploading, so nothing was filed. Press Submit again.");
        return;
      }
      attachments.push(uploaded);
      nextUploads.zipUploaded = { file: combined.zip, result: uploaded };
    }

    const selectedEvent = events.find((ev) => ev.id === combined.eventId);
    const result = await postClaim({
      id: combined.id,
      eventId: combined.eventId,
      items: [
        {
          eventName: selectedEvent?.eventName ?? "",
          location: combined.location,
          type: "Combined bills",
          date: combined.date,
          amount
        }
      ],
      attachments
    });

    setCombinedPct({});

    if (!result.ok) {
      setCombined((prev) => ({ ...prev, ...nextUploads }));
      setFormError(result.message ?? "The claim was not filed. Press Submit again.");
      return;
    }

    setCombined(createCombined());

    if (result.replayed) {
      /* The claim is filed, so the form is cleared - but it holds the earlier attempt's
         total and files, not what is being submitted now. Printing a total the server
         never stored is the one thing this must not do. */
      setFormError(
        "This claim had already been filed a few moments ago, so the changes you just made were not saved. Open the event's page to check what was filed."
      );
      return;
    }

    setFormError(null);
    setSuccess(`Filed 1 claim totalling ${rupees(amount)}.`);
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    await runSubmit(async () => {
      setFormError(null);
      setSuccess(null);
      if (mode === "separate") await submitSeparate();
      else await submitCombined();
    });
  };

  /* Exactly one of the two attached - a hint, never a block. */
  const onlyOneCombinedFile = mode === "combined" && Boolean(combined.sheet) !== Boolean(combined.zip);

  const eventOptions = (
    <>
      <option value="">Select event</option>
      {events.map((ev) => (
        <option key={ev.id} value={ev.id}>
          {ev.eventName} ({ev.companyName})
        </option>
      ))}
    </>
  );

  return (
    <>
      <section className="page-header">
        <div>
          <h1>Expense Claims</h1>
          <p>Submit and track expense claims.</p>
        </div>
      </section>

      <section className="panel">
        <div className="panel-header claims-header">
          <div>
            <h2>Expense Claim Form</h2>
            <p className="muted">Select an active event to file a claim against.</p>
          </div>
          <div className="claims-actions">
            {mode === "separate" ? (
              <button className="btn-outline hover-text" type="button" onClick={handleAddRow} disabled={submitting}>
                Add a Row
              </button>
            ) : null}
            <button className="btn-primary" type="submit" form="claims-form" disabled={submitting}>
              {submitting ? "Uploading…" : "Submit"}
            </button>
          </div>
        </div>
        <div className="panel-body">
          <fieldset className="claim-mode" disabled={submitting}>
            <legend className="auth-label">How do you want to file this?</legend>
            <div className="claim-mode-options">
              <label className="claim-mode-option">
                <input
                  type="radio"
                  name="claim-mode"
                  value="separate"
                  checked={mode === "separate"}
                  onChange={() => { setMode("separate"); setFormError(null); }}
                />
                <span>
                  <strong>Separate bills</strong>
                  <span className="muted">One row per expense, each with its own bill.</span>
                </span>
              </label>
              <label className="claim-mode-option">
                <input
                  type="radio"
                  name="claim-mode"
                  value="combined"
                  checked={mode === "combined"}
                  onChange={() => { setMode("combined"); setFormError(null); }}
                />
                <span>
                  <strong>Excel + ZIP</strong>
                  <span className="muted">One claim for many expenses, with a sheet and a ZIP of bills.</span>
                </span>
              </label>
            </div>
          </fieldset>

          {success ? <p className="claim-success">{success}</p> : null}
          {formError ? (
            <p className="claim-error" role="alert">
              {formError}
            </p>
          ) : null}

          <form id="claims-form" className="claims-form" onSubmit={handleSubmit}>
            {/* Locked while submitting: the claim is built from what was on screen at the
                click, so an edit made during a long upload would vanish with the row.
                Both options stay mounted because a file input forgets its file when it is
                removed; the hidden one is disabled so its fields cannot block Submit. */}
            <fieldset className="claim-lock" hidden={mode !== "separate"} disabled={submitting || mode !== "separate"}>
              <div className="table-wrap">
                <table className="claims-table">
                  <thead>
                    <tr>
                      <th>S.No</th>
                      <th>Event</th>
                      <th>Location</th>
                      <th>Type</th>
                      <th>Date</th>
                      <th>Amount</th>
                      <th>Attach a File</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => (
                      <tr key={row.id}>
                        <td>{index + 1}</td>
                        <td>
                          <select
                            className="input select"
                            aria-label={`Event for row ${index + 1}`}
                            value={row.eventId}
                            onChange={(ev) => handleRowChange(row.id, "eventId", ev.target.value)}
                          >
                            {eventOptions}
                          </select>
                        </td>
                        <td>
                          <input
                            className="input"
                            aria-label={`Location for row ${index + 1}`}
                            value={row.location}
                            onChange={(ev) => handleRowChange(row.id, "location", ev.target.value)}
                            placeholder="City / Venue"
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            aria-label={`Type for row ${index + 1}`}
                            value={row.type}
                            onChange={(ev) => handleRowChange(row.id, "type", ev.target.value)}
                            placeholder="Travel, Food..."
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            type="date"
                            aria-label={`Date for row ${index + 1}`}
                            value={row.date}
                            onChange={(ev) => handleRowChange(row.id, "date", ev.target.value)}
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            type="number"
                            min="0"
                            step="0.01"
                            aria-label={`Amount for row ${index + 1}`}
                            value={row.amount}
                            onChange={(ev) => handleRowChange(row.id, "amount", ev.target.value)}
                            placeholder="0.00"
                          />
                        </td>
                        <td>
                          <input
                            className="input-file"
                            type="file"
                            aria-label={`Bill for row ${index + 1}`}
                            accept={BILL_ACCEPT}
                            onChange={(ev) => handleRowFile(row.id, ev.target)}
                          />
                          {row.pct !== undefined && row.pct < 100 ? (
                            <span className="muted">Uploading {row.pct}%</span>
                          ) : null}
                          {row.error ? (
                            <span className="claim-row-error" role="alert">
                              {row.error}
                            </span>
                          ) : null}
                        </td>
                        <td>
                          <button
                            className="row-remove"
                            type="button"
                            aria-label={`Remove row ${index + 1}`}
                            onClick={() => handleRemoveRow(row.id)}
                          >
                            ×
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </fieldset>
            <fieldset className="claim-lock" hidden={mode !== "combined"} disabled={submitting || mode !== "combined"}>
              {/* Keyed on the form id so a fresh createCombined() remounts the two file
                  inputs: React cannot clear a file input's value, and leaving "jan.xlsx"
                  on screen after a successful submit made the next claim fail with
                  "attach the expense sheet" while the filename was sitting right there. */}
              <div className="claim-combined" key={combined.id}>
                <p className="muted">
                  The ERP does not read the Excel sheet, so the total you type here is the amount that gets
                  claimed — make sure it matches the sheet.
                </p>

                <div className="claim-combined-grid">
                  <label className="claim-field">
                    <span className="auth-label">Event</span>
                    <select
                      className="input select"
                      value={combined.eventId}
                      onChange={(ev) => setCombined((prev) => ({ ...prev, eventId: ev.target.value }))}
                    >
                      {eventOptions}
                    </select>
                  </label>

                  <label className="claim-field">
                    <span className="auth-label">Total amount</span>
                    <input
                      className="input"
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={combined.amount}
                      onChange={(ev) => setCombined((prev) => ({ ...prev, amount: ev.target.value }))}
                    />
                  </label>

                  <label className="claim-field">
                    <span className="auth-label">Date</span>
                    <input
                      className="input"
                      type="date"
                      value={combined.date}
                      onChange={(ev) => setCombined((prev) => ({ ...prev, date: ev.target.value }))}
                    />
                  </label>

                  <label className="claim-field">
                    <span className="auth-label">Location (optional)</span>
                    <input
                      className="input"
                      placeholder="City / Venue"
                      value={combined.location}
                      onChange={(ev) => setCombined((prev) => ({ ...prev, location: ev.target.value }))}
                    />
                  </label>

                  <label className="claim-field">
                    <span className="auth-label">Expense sheet (Excel)</span>
                    <input
                      className="input-file"
                      type="file"
                      accept={SHEET_ACCEPT}
                      onChange={(ev) => handleCombinedFile("sheet", ev.target)}
                    />
                    {combinedPct.sheet !== undefined && combinedPct.sheet < 100 ? (
                      <span className="muted">Uploading {combinedPct.sheet}%</span>
                    ) : null}
                  </label>

                  <label className="claim-field">
                    <span className="auth-label">All bills (ZIP)</span>
                    <input
                      className="input-file"
                      type="file"
                      accept={ZIP_ACCEPT}
                      onChange={(ev) => handleCombinedFile("zip", ev.target)}
                    />
                    {combinedPct.zip !== undefined && combinedPct.zip < 100 ? (
                      <span className="muted">Uploading {combinedPct.zip}%</span>
                    ) : null}
                  </label>
                </div>

                {onlyOneCombinedFile ? (
                  <p className="muted">
                    You can file this as it is, but approvers usually want both the sheet and the ZIP of bills.
                  </p>
                ) : null}
              </div>
            </fieldset>
          </form>
        </div>
      </section>
    </>
  );
}
