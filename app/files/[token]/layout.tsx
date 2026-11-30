import type { ReactNode } from "react";
import "./files.css";

/* The shared-files page has its own layout for two reasons: the CSS that is
   only ever used here is imported once rather than per render, and the metadata
   says nothing about the event. A client link lands in inboxes and chat groups
   that preview their URLs, and a title carrying a company's event name would
   put it in front of everyone in the thread. The page itself sets a real title
   once it has loaded, where only the holder of the link sees it. */

export const metadata = {
  title: "Shared files — Velocity",
  description: "Files shared with you by Velocity Brand Server Pvt. Ltd.",
  /* Nothing here should be indexed or previewed: the URL is the credential. */
  robots: { index: false, follow: false }
};

export default function SharedFilesLayout({ children }: { children: ReactNode }) {
  return children;
}
