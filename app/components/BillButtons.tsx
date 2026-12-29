"use client";

import { useState, type ReactNode } from "react";
import { attachmentOpensAs, kindOfAttachment, type ClaimFileKind } from "../../lib/claim-files";
import { displayNameFromFileUrl } from "../../lib/uploadKey";

export type BillAttachment = {
  id: string;
  fileUrl: string;
  fileType: string;
};

type Props = {
  attachments: BillAttachment[];
  /* Images are shown in the page's own preview modal, so the signed URL goes
     back to whoever owns that modal rather than being rendered here. */
  onPreview: (signedUrl: string) => void;
};

const LABELS: Record<ClaimFileKind, string> = {
  image: "View",
  pdf: "View PDF",
  excel: "Excel sheet",
  zip: "Bills ZIP",
  other: "Download"
};

const ICONS: Record<ClaimFileKind, ReactNode> = {
  image: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
  ),
  pdf: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
  ),
  excel: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="9" x2="9" y2="21"/></svg>
  ),
  zip: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 8v11a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h7"/><line x1="16" y1="3" x2="16" y2="9"/><line x1="13" y1="6" x2="19" y2="6"/></svg>
  ),
  other: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
  )
};

/* displayNameFromFileUrl throws on a malformed %-escape, and this runs during render:
   one bad stored link would take down the whole claims page. */
const nameOf = (fileUrl: string) => {
  try {
    return displayNameFromFileUrl(fileUrl);
  } catch {
    return "file";
  }
};

/* An error whose message is written for the person who pressed the button. */
class CannotOpen extends Error {}

const NOT_OPENED = "Could not open that file. Please try again in a moment.";

/* One signed URL, through the batch endpoint. `download` asks the server to
   sign a Content-Disposition into the URL, which is the only way the saved file
   keeps its original name - a cross-origin <a download> attribute is ignored. */
const signOne = async (fileUrl: string, download: boolean): Promise<string> => {
  const res = await fetch("/api/uploads/view", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ urls: [fileUrl], download })
  });
  if (res.status === 401 || res.status === 403) {
    throw new CannotOpen("Your session has expired. Reload the page, sign in again and try once more.");
  }
  const signedUrl = res.ok ? (await res.json())?.signed?.[fileUrl] : null;
  if (!signedUrl) throw new CannotOpen(NOT_OPENED);
  return signedUrl;
};

const saveAs = (href: string, name: string) => {
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
};

/* Bigger than this, the browser downloads the file by itself: saving it from the page
   means holding all of it first. */
const MAX_IN_PAGE = 200 * 1024 * 1024;

/* Excel and ZIP. The page fetches the file and then saves it, rather than sending the
   browser to the signed link. A download manager takes that kind of download over and asks
   for the link again in its own way, and storage answers 403: the link is signed for a
   plain GET and nothing else. */
const download = async (fileUrl: string, onPct: (pct: number) => void) => {
  const link = await signOne(fileUrl, false);
  const stop = new AbortController();
  /* No answer at all, as when an add-on blocks the request: the browser may still manage. */
  const response = await fetch(link, { signal: stop.signal }).catch(() => null);
  if (response && !response.ok) {
    throw new CannotOpen(`That file could not be downloaded: storage answered ${response.status}. Please try again in a moment.`);
  }

  const size = Number(response?.headers.get("content-length")) || 0;
  if (!response?.body || size > MAX_IN_PAGE) {
    stop.abort();
    saveAs(await signOne(fileUrl, true), nameOf(fileUrl));
    return;
  }

  const parts: BlobPart[] = [];
  const reader = response.body.getReader();
  for (let got = 0; ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (size) onPct(Math.floor((got / size) * 100));
  }
  const saved = URL.createObjectURL(new Blob(parts, { type: response.headers.get("content-type") ?? "" }));
  saveAs(saved, nameOf(fileUrl));
  /* Not at once: the browser reads the file from this address after the click returns. */
  setTimeout(() => URL.revokeObjectURL(saved), 60_000);
};

export default function BillButtons({ attachments, onPreview }: Props) {
  /* What each attachment being opened says meanwhile, so a row of four bills does not
     grey out all four while one of them loads. */
  const [busy, setBusy] = useState<Record<string, string>>({});

  if (!attachments || attachments.length === 0) {
    return <span className="muted">—</span>;
  }

  const handleClick = async (att: BillAttachment, kind: ClaimFileKind) => {
    const mode = attachmentOpensAs(kind);

    /* The tab for a PDF is opened here, inside the click, and pointed at the
       signed URL afterwards. Opening it once the fetch resolves is no longer a
       user gesture, and popup blockers eat it. */
    const tab = mode === "tab" ? window.open("", "_blank") : null;

    const say = (text: string) => setBusy((prev) => (prev[att.id] === text ? prev : { ...prev, [att.id]: text }));
    say("Opening…");
    try {
      if (mode === "download") {
        await download(att.fileUrl, (pct) => say(`Downloading ${pct}%`));
        return;
      }
      const signedUrl = await signOne(att.fileUrl, false);
      if (mode === "preview") onPreview(signedUrl);
      else if (tab) tab.location.href = signedUrl;
      else window.open(signedUrl, "_blank");
    } catch (error) {
      if (tab) tab.close();
      alert(error instanceof CannotOpen ? error.message : NOT_OPENED);
    } finally {
      setBusy(({ [att.id]: _, ...rest }) => rest);
    }
  };

  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
      {attachments.map((att) => {
        const kind = kindOfAttachment(att.fileUrl, att.fileType);
        return (
          <button
            key={att.id}
            type="button"
            className="finance-edit-btn"
            disabled={att.id in busy}
            title={nameOf(att.fileUrl)}
            onClick={() => handleClick(att, kind)}
            style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
          >
            {ICONS[kind]}
            {busy[att.id] ?? LABELS[kind]}
          </button>
        );
      })}
    </div>
  );
}
