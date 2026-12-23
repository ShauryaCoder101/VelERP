/* Wire format for an event's upload list.
 *
 * One event can hold tens of thousands of files, and every one of them repeats
 * the same bucket host, the same uploads/<eventId>/ prefix, the same handful of
 * MIME types and the same handful of uploaders. Sent as plain objects that is
 * megabytes of duplication; factored out it is a few hundred kilobytes.
 *
 * Imported by both the route and the browser, so nothing here may touch prisma,
 * node builtins or the BigInt column — sizes arrive as `number | null`. */

export type EventUploadsWireUser = { id: string; name: string };

/* [id, urlRest, typeIndex, createdAtMs, sizeBytes, userIndex] */
export type EventUploadsWireRow = [string, string, number, number, number | null, number];

export type EventUploadsWire = {
  base: string;
  users: EventUploadsWireUser[];
  types: string[];
  rows: EventUploadsWireRow[];
};

export type EncodableEventUpload = {
  id: string;
  fileUrl: string;
  fileType: string;
  createdAt: Date | string | number;
  sizeBytes: number | null;
  user: EventUploadsWireUser;
};

export type DecodedEventUpload = {
  id: string;
  fileUrl: string;
  fileType: string;
  createdAt: string;
  sizeBytes: number | null;
  user: EventUploadsWireUser;
};

/* An event may mix S3 and R2 URLs, in which case the shared prefix is only
   "https://" or empty — the format still has to round trip exactly, so the
   prefix is taken in UTF-16 code units and then pulled back off a lone
   surrogate: splitting a pair would leave an unpaired half in `base` and
   another in `urlRest`, and base + urlRest would no longer be the same string. */
const commonPrefixLength = (a: string, b: string) => {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
  if (i > 0) {
    const previous = a.charCodeAt(i - 1);
    if (previous >= 0xd800 && previous <= 0xdbff) i -= 1;
  }
  return i;
};

export function encodeEventUploads(uploads: EncodableEventUpload[]): EventUploadsWire {
  let base = uploads.length ? uploads[0].fileUrl : "";
  for (let i = 1; i < uploads.length && base.length > 0; i += 1) {
    base = base.slice(0, commonPrefixLength(base, uploads[i].fileUrl));
  }

  const users: EventUploadsWireUser[] = [];
  const userIndexes = new Map<string, number>();
  const types: string[] = [];
  const typeIndexes = new Map<string, number>();

  const rows = uploads.map((upload): EventUploadsWireRow => {
    let userIndex = userIndexes.get(upload.user.id);
    if (userIndex === undefined) {
      userIndex = users.length;
      userIndexes.set(upload.user.id, userIndex);
      users.push({ id: upload.user.id, name: upload.user.name });
    }

    let typeIndex = typeIndexes.get(upload.fileType);
    if (typeIndex === undefined) {
      typeIndex = types.length;
      typeIndexes.set(upload.fileType, typeIndex);
      types.push(upload.fileType);
    }

    return [
      upload.id,
      upload.fileUrl.slice(base.length),
      typeIndex,
      new Date(upload.createdAt).getTime(),
      upload.sizeBytes,
      userIndex
    ];
  });

  return { base, users, types, rows };
}

const UNKNOWN_USER: EventUploadsWireUser = { id: "", name: "Unknown" };

export function decodeEventUploads(wire: EventUploadsWire): DecodedEventUpload[] {
  return wire.rows.map(([id, urlRest, typeIndex, createdAtMs, sizeBytes, userIndex]) => ({
    id,
    fileUrl: wire.base + urlRest,
    fileType: wire.types[typeIndex] ?? "",
    createdAt: new Date(createdAtMs).toISOString(),
    sizeBytes,
    user: wire.users[userIndex] ?? UNKNOWN_USER
  }));
}
