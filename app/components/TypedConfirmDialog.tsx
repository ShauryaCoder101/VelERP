"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import "./typed-confirm.css";

/* The confirmation for things that cannot be undone.
 *
 * An ordinary two-button modal is a reflex: the Delete button is where the
 * mouse already is, and a second click costs nothing. These deletions remove
 * objects from STORAGE — an event's photos and videos, a creative — and there is
 * no undo, so the second step is made to cost something: the word has to be
 * typed. That is the whole idea, and it is why the button cannot be reached by
 * clicking alone.
 *
 * Shared rather than copied into each caller because the deterrent only works if
 * it is the same everywhere: one word, one behaviour, one thing to learn. The
 * server asks for the same word on every one of these endpoints (see
 * app/api/events/[id]/artifacts/[artifactId] and /api/uploads/delete) — this
 * dialog is the humane half of that check, never the check itself.
 */

type TypedConfirmDialogProps = {
  open: boolean;
  title: string;
  /** What is about to happen, in the caller's own words. A node, because it is
   *  usually a sentence with a file name or a count inside it. */
  body: ReactNode;
  /** The word that has to be typed. Case-sensitive, and the same string the
   *  caller sends to the server. */
  confirmWord?: string;
  confirmLabel?: string;
  /** The request is in flight: everything locks, including the two ways out, so
   *  the outcome cannot be dismissed before it arrives. */
  busy?: boolean;
  /** The server's refusal, shown in place rather than closing the dialog — the
   *  typed word stays, so a retry is one click. */
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
};

export default function TypedConfirmDialog({
  open,
  title,
  body,
  confirmWord = "CONFIRM",
  confirmLabel = "Delete",
  busy = false,
  error = "",
  onConfirm,
  onCancel
}: TypedConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();

  /* Cleared on every open, not on close: a caller that reuses one dialog for
     two files in a row must not find the previous word already typed and the
     button already armed — which would turn the second deletion into exactly
     the single click this exists to prevent. */
  useEffect(() => {
    if (!open) return;
    setTyped("");
    /* Focused here rather than with autoFocus so it also works when a caller
       keeps the dialog mounted and only flips `open`. */
    inputRef.current?.focus();
  }, [open]);

  /* Escape closes, except mid-request — the same rule as the backdrop. Bound on
     the window because focus may be anywhere inside the card. */
  useEffect(() => {
    if (!open || busy) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  /* Exactly equal, not trimmed and not case-folded: the point is that the word
     was typed deliberately, and this is the same comparison the server makes. */
  const armed = typed === confirmWord && !busy;

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div className="modal-card tc-card" onClick={(event) => event.stopPropagation()}>
        <h3 id={titleId}>{title}</h3>
        <div className="tc-body">{body}</div>

        <label className="tc-prompt" htmlFor={`${titleId}-input`}>
          Type <span className="tc-word">{confirmWord}</span> to continue
        </label>
        <input
          id={`${titleId}-input`}
          ref={inputRef}
          className="input tc-input"
          type="text"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            /* Enter submits only once the word matches. No form element, on
               purpose: this dialog is dropped into pages that already have
               forms, and a nested form is invalid markup. */
            if (event.key === "Enter" && armed) {
              event.preventDefault();
              onConfirm();
            }
          }}
          placeholder={confirmWord}
          disabled={busy}
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          aria-describedby={error ? `${titleId}-error` : undefined}
        />

        {error && (
          <p className="auth-error" id={`${titleId}-error`} role="alert">
            {error}
          </p>
        )}

        <div className="modal-actions">
          <button className="btn-outline hover-text" type="button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button className="btn-danger" type="button" onClick={onConfirm} disabled={!armed}>
            {busy ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
