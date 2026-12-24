"use client";

import { useCallback, useState } from "react";
import BillPreview from "./BillPreview";
import ClaimsTable from "./ClaimsTable";
import { ApprovalCell, ClaimsLine, ClaimsNotReady, RefreshLine, summaryOf, useManagedClaims } from "./ManagedClaims";

/** The expenses filed against one event, for whoever approves them. */
export default function EventClaims({ eventId }: { eventId: string }) {
  const managed = useManagedClaims(eventId);
  const { claims } = managed;
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const closePreview = useCallback(() => setPreviewUrl(null), []);

  return (
    <section className="panel" style={{ marginTop: 16 }}>
      <div className="panel-header claims-header">
        <div>
          <h2>Expense Claims</h2>
          <ClaimsLine managed={managed}>{summaryOf(claims ?? [])}</ClaimsLine>
        </div>
        <RefreshLine managed={managed} />
      </div>
      <div className="panel-body">
        {!claims ? (
          <ClaimsNotReady managed={managed} />
        ) : claims.length === 0 ? (
          <div className="empty-state">No expense claims filed for this event.</div>
        ) : (
          <ClaimsTable
            claims={claims}
            onPreview={setPreviewUrl}
            approver
            hideEvent
            status={(claim) => <ApprovalCell claim={claim} managed={managed} />}
          />
        )}
      </div>
      {previewUrl ? <BillPreview url={previewUrl} onClose={closePreview} /> : null}
    </section>
  );
}
