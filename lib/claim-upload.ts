/* Putting a claim's bill into storage. Shared by the claim form and the edit dialog, which
   both need the same presign + PUT and the same progress reporting. */

import { contentTypeFor } from "./claim-files";

export type Uploaded = { fileUrl: string; fileType: string };

/* The PUT, over XMLHttpRequest rather than fetch, purely for upload progress:
   a 600 MB bills ZIP on an Indian office connection is minutes of a button that
   would otherwise just say "Uploading…".

   The Content-Type header must be byte-for-byte the fileType sent to presign -
   it is signed into the URL, and storage answers a mismatch with 403. */
export const putWithProgress = (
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

/* Presign + PUT. fileSize is deliberately NOT sent: declaring it switches
   anything over 16 MB to the multipart endpoint, whose CORS setup on the
   documents bucket has never been verified, and a bills ZIP is routinely
   bigger than that. */
export const uploadClaimFile = async (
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
