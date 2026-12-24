"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import "./tasks.css";

/* Escape, the backdrop and where the focus goes back to, for every dialog. One with
   something typed in it asks before it throws that away. */
export function useDialogShell({ busy, dirty, onClose }: { busy: boolean; dirty: boolean; onClose: () => void }) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    cardRef.current?.querySelector<HTMLElement>("input, textarea, select, button")?.focus();
    /* What opened the dialog may itself be gone by now, as after deleting a row. */
    return () => {
      if (previous?.isConnected) previous.focus();
      else document.querySelector("main")?.focus({ preventScroll: true });
    };
  }, []);

  const tryClose = useMemo(
    () => () => {
      if (busy) return;
      if (dirty) setAsking(true);
      else onClose();
    },
    [busy, dirty, onClose]
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") tryClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tryClose]);

  /* The question is the last thing in the card, which is out of sight on a phone. */
  useEffect(() => {
    if (asking) cardRef.current?.scrollTo({ top: cardRef.current.scrollHeight });
  }, [asking]);

  return { cardRef, asking, tryClose, keep: () => setAsking(false) };
}

export function DiscardLine({ onDiscard, onKeep }: { onDiscard: () => void; onKeep: () => void }) {
  return (
    <p className="tl-discard" role="alert">
      You have changes that are not saved.{" "}
      <button type="button" className="link-button hover-text" onClick={onDiscard}>
        Discard them
      </button>{" "}
      or{" "}
      <button type="button" className="link-button hover-text" onClick={onKeep}>
        keep editing
      </button>
      .
    </p>
  );
}
