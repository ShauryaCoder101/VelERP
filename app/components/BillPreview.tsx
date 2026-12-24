"use client";

import { useEffect, useRef } from "react";
import "./claims.css";

/** An image bill, shown over the page. */
export default function BillPreview({ url, onClose }: { url: string; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  /* Caught before it reaches a dialog the bill was opened from, which would close too. */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Bill" onClick={onClose}>
      <div className="modal-card claim-preview" onClick={(event) => event.stopPropagation()}>
        <div className="claim-preview-bar">
          <h3>Bill</h3>
          <div className="claim-preview-actions">
            <a href={url} target="_blank" rel="noopener noreferrer" className="btn-outline hover-text">
              Open full size
            </a>
            <a href={url} download className="btn-outline hover-text">
              Download
            </a>
            <button className="btn-outline hover-text" type="button" ref={closeRef} onClick={onClose}>
              Close
            </button>
          </div>
        </div>
        <img src={url} alt="Bill" className="claim-preview-image" />
      </div>
    </div>
  );
}
