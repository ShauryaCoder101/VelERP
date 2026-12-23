/* What a claim attachment IS, decided without trusting the browser.
 *
 * Browsers disagree about the MIME type of exactly the files this feature was
 * added for. A .zip arrives as application/zip, application/x-zip-compressed,
 * multipart/x-zip or "" depending on the OS and whether 7-Zip is installed; a
 * .csv is routinely application/vnd.ms-excel on Windows. The presigned PUT
 * signs the Content-Type, so the value sent to /api/uploads/presign and the
 * value on the PUT have to be the same string - and that string has to be
 * something the accountant's browser will later handle sensibly. Deriving it
 * from the extension makes it one deterministic value instead of whatever the
 * uploader's machine happened to say. */

export type ClaimFileKind = "image" | "pdf" | "excel" | "zip" | "other";

/* The extension, lowercased, without the dot. Works on a file name and on a
   stored URL alike (query strings are stripped - signed URLs carry them). */
export const extensionOf = (nameOrUrl: string) => {
  const name = (nameOrUrl.split("?")[0] ?? "").split("/").pop() ?? "";
  const at = name.lastIndexOf(".");
  if (at <= 0) return "";
  return name.slice(at + 1).toLowerCase();
};

const CONTENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  zip: "application/zip",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  csv: "text/csv"
};

const KINDS: Record<string, ClaimFileKind> = {
  pdf: "pdf",
  jpg: "image",
  jpeg: "image",
  png: "image",
  gif: "image",
  webp: "image",
  zip: "zip",
  xlsx: "excel",
  xls: "excel",
  csv: "excel"
};

/* The one content type used for BOTH the presign call and the PUT header. */
export const contentTypeFor = (fileName: string) =>
  CONTENT_TYPES[extensionOf(fileName)] ?? "application/octet-stream";

/* The two file pickers on the claims page, and what each will accept. The
   `accept` attribute is only a hint - a user can always pick "All files" - so
   every selection is re-checked against `extensions` before anything uploads. */
export const BILL_EXTENSIONS = ["pdf", "jpg", "jpeg", "png"];
export const SHEET_EXTENSIONS = ["xlsx", "xls", "csv"];
export const ZIP_EXTENSIONS = ["zip"];

export const BILL_ACCEPT = ".pdf,.jpg,.jpeg,.png";
export const SHEET_ACCEPT = ".xlsx,.xls,.csv";
export const ZIP_ACCEPT = ".zip";

/* 2 GB. Above this the upload is not worth starting: the single PUT has to hold
   the whole body and the browser tab is the thing that pays for it. */
export const MAX_CLAIM_FILE_BYTES = 2 * 1024 * 1024 * 1024;

/* null when the file is fine, otherwise the sentence to show the person. */
export const rejectClaimFile = (
  file: File,
  allowed: string[],
  label: string
): string | null => {
  const ext = extensionOf(file.name);
  if (!ext || !allowed.includes(ext)) {
    return `${label} must be a ${allowed.map((e) => `.${e}`).join(", ")} file. Pick a different file.`;
  }
  if (file.size === 0) {
    return `${file.name} is empty. Check the file and attach it again.`;
  }
  if (file.size > MAX_CLAIM_FILE_BYTES) {
    return `${file.name} is larger than 2 GB. Split it into smaller files and attach them separately.`;
  }
  return null;
};

/* What a STORED attachment is, for the approver's buttons.
 *
 * The extension of the stored URL is read first and the recorded fileType is
 * only the fallback, because the recorded type is the thing that has been
 * wrong: rows exist whose fileType is the browser's guess rather than the
 * file's, including one .xlsx currently labelled as a PDF. The URL's extension
 * came from the file name the uploader chose, so it is the better witness. */
export const kindOfAttachment = (fileUrl: string, fileType: string): ClaimFileKind => {
  const byExtension = KINDS[extensionOf(fileUrl)];
  if (byExtension) return byExtension;

  const type = (fileType || "").toLowerCase();
  if (type.startsWith("image/")) return "image";
  if (type.includes("pdf")) return "pdf";
  if (type.includes("zip") || type.includes("compressed")) return "zip";
  if (type.includes("spreadsheet") || type.includes("excel") || type.includes("csv")) return "excel";

  /* A bare fileType can also be an extension-shaped string on the oldest rows. */
  const asExtension = KINDS[type.replace(/^\./, "")];
  return asExtension ?? "other";
};

/* Excel and ZIP are saved, never rendered: a browser asked to display a ZIP
   either downloads it anyway or shows bytes. */
export const attachmentOpensAs = (kind: ClaimFileKind): "preview" | "tab" | "download" => {
  if (kind === "image") return "preview";
  if (kind === "pdf") return "tab";
  return "download";
};
