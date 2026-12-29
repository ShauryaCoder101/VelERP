/* What every screen that shows an expense claim agrees on: which ones count, what they
   come to, and how a change to one is put into words. */

export type ClaimStatus = "ACTIVE" | "INACTIVE";

/** What an approver can choose. The first two are the stored status, so a tab opened before
    rejection existed still sends a value this understands. */
export type ClaimDecision = "INACTIVE" | "ACTIVE" | "REJECTED";

type Counted = { deletedAt?: string | Date | null; rejectedAt?: string | Date | null; items: { amount: number }[] };

export type ClaimFile = { id: string; fileUrl: string; fileType: string };

export type ClaimHistoryEntry = { id: string; at: string; by: string | null; change: string };

/** One claim, as GET /api/expense-claims sends it. */
export type ClaimRecord = {
  id: string;
  userId: string;
  status: ClaimStatus;
  submittedAt: string;
  /** Sent back with an edit or an approval, which is refused if the claim has changed since. */
  updatedAt: string;
  deletedAt: string | null;
  deletedBy: { name: string } | null;
  /** Set when the claim was rejected; cleared when it is approved, set back to Pending, or edited. */
  rejectedAt: string | null;
  eventId: string | null;
  event: { id: string; eventName: string; companyName: string; phase: string } | null;
  user: { id: string; name: string; email: string; status: "ACTIVE" | "INACTIVE" };
  items: { id: string; eventName: string; location: string; type: string; date: string; amount: number }[];
  attachments: ClaimFile[];
  /** Bills taken off the claim in an edit, still on record. */
  removedFiles: ClaimFile[];
  /** Newest first. */
  history: ClaimHistoryEntry[];
};

/** Most files one claim can carry. */
export const MAX_CLAIM_FILES = 10;

export const claimAmount = (claim: Pick<Counted, "items">) => claim.items.reduce((sum, item) => sum + item.amount, 0);

/** A deleted or rejected claim stays on the lists, but is no longer money anyone is owed. */
export const countedClaims = <T extends Pick<Counted, "deletedAt" | "rejectedAt">>(claims: T[]) =>
  claims.filter((claim) => !claim.deletedAt && !claim.rejectedAt);

/** What the counted claims come to: nobody is owed a deleted or a rejected one. */
export const claimsTotal = (claims: Counted[]) => countedClaims(claims).reduce((sum, claim) => sum + claimAmount(claim), 0);

export const claimStatusLabel = (claim: { status: string; deletedAt?: string | Date | null; rejectedAt?: string | Date | null }) =>
  claim.deletedAt ? "Deleted" : claim.rejectedAt ? "Rejected" : claim.status === "ACTIVE" ? "Approved" : "Pending";

export type ClaimBucket = "pending" | "approved" | "rejected" | "deleted";

/** Deleting a rejected claim is still a deletion, so that wins. */
export const claimBucket = (claim: ClaimRecord): ClaimBucket =>
  claim.deletedAt ? "deleted" : claim.rejectedAt ? "rejected" : claim.status === "ACTIVE" ? "approved" : "pending";

/** The event a claim is against, falling back to the name stored on the item. */
export const claimEventName = (claim: ClaimRecord) =>
  claim.event?.eventName || claim.items.find((item) => item.eventName.trim())?.eventName.trim() || "—";

/** The short number people quote for a claim. */
export const claimRef = (claim: { id: string }) => claim.id.slice(0, 8).toUpperCase();

export const rupees = (amount: number) =>
  `₹${amount.toLocaleString("en-IN", {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2
  })}`;

/** An expense's date is a calendar day stored as midnight UTC. */
export const claimDay = (date: string | Date) =>
  new Date(date).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

/** The day in India on which something was filed, changed or deleted. */
export const stampDay = (at: string | Date) =>
  new Date(at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });

export const stampTime = (at: string | Date) =>
  new Date(at).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });

/** Everything about a claim that a search box looks through. */
export const claimText = (claim: ClaimRecord) =>
  [
    claimRef(claim),
    claim.user.name,
    claim.user.email,
    claimEventName(claim),
    claim.event?.companyName ?? "",
    ...claim.items.map((item) => `${item.type} ${item.location} ${item.amount} ${rupees(item.amount)} ${claimDay(item.date)}`),
    claimAmount(claim),
    rupees(claimAmount(claim))
  ].join(" ");

/** Every word typed has to be there, in any order. */
export const hasWords = (text: string, typed: string) => {
  const within = text.toLowerCase();
  return typed
    .toLowerCase()
    .split(/\s+/)
    .every((word) => within.includes(word));
};

/* ── The history, in words ────────────────────────────────── */

export const APPROVED = "Approved";
export const SET_BACK = "Set back to Pending";
export const REJECTED = "Rejected";
export const DELETED = "Deleted";
/** Appended to the edit a filer makes to a rejected claim, which puts it back up for approval. */
export const SENT_AGAIN = ". Sent for approval again";
const EVENT_GONE = " was deleted. This expense was kept";
export const eventDeletedText = (eventName: string) => `Event ${eventName}${EVENT_GONE}`;

export type ChangeKind = "filed" | "edited" | "approved" | "back" | "rejected" | "deleted" | "event";

export const changeKind = (change: string): ChangeKind => {
  if (change === APPROVED) return "approved";
  if (change === SET_BACK) return "back";
  if (change === REJECTED) return "rejected";
  if (change === DELETED) return "deleted";
  return change.endsWith(EVENT_GONE) ? "event" : "edited";
};

/** Somebody corrected this claim after filing it, as opposed to it being approved or deleted. */
export const wasEdited = (history: { change: string }[]) => history.some(({ change }) => changeKind(change) === "edited");

export type ClaimChange = { id: string; at: string; by: string; kind: ChangeKind; change: string; claim: ClaimRecord };

/** Everything that has happened to any of these claims, newest first. Filing one has no line
    of its own in the history, so it is read off the claim. */
export const claimChanges = (claims: ClaimRecord[]): ClaimChange[] =>
  claims
    .flatMap((claim): ClaimChange[] => [
      ...claim.history.map(({ id, at, by, change }) => ({ id, at, by: by ?? "Someone", kind: changeKind(change), change, claim })),
      { id: `${claim.id}-filed`, at: claim.submittedAt, by: claim.user.name, kind: "filed", change: "Filed", claim }
    ])
    .sort((a, b) => b.at.localeCompare(a.at));

/** Who approved or rejected a claim and when, for whichever of the two it now is. The newest
    matching line, so an older "Approved" never shows for a claim that is now rejected or the
    other way round. Null for a claim decided before changes were recorded. */
export const decisionOf = (claim: ClaimRecord) => {
  const bucket = claimBucket(claim);
  const word = bucket === "rejected" ? REJECTED : bucket === "approved" ? APPROVED : null;
  return word ? claim.history.find((entry) => entry.change === word) ?? null : null;
};

type ItemValues = { id: string; location: string; type: string; date: Date; amount: number };

const orNothing = (text: string) => (text.trim() ? `"${text.trim()}"` : "nothing");

/** "Amount changed from ₹500 to ₹650. Date changed from …", or "" when nothing is different. */
export const describeEdit = (args: {
  eventFrom: string;
  eventTo: string;
  before: ItemValues[];
  after: ItemValues[];
  added: string[];
  removed: string[];
}) => {
  const said: string[] = [];
  if (args.eventFrom !== args.eventTo) said.push(`Event changed from ${args.eventFrom} to ${args.eventTo}`);
  args.before.forEach((was, index) => {
    const now = args.after.find((item) => item.id === was.id);
    if (!now) return;
    const which = args.before.length > 1 ? ` of expense ${index + 1}` : "";
    if (was.amount !== now.amount) said.push(`Amount${which} changed from ${rupees(was.amount)} to ${rupees(now.amount)}`);
    if (claimDay(was.date) !== claimDay(now.date)) {
      said.push(`Date${which} changed from ${claimDay(was.date)} to ${claimDay(now.date)}`);
    }
    if (was.type.trim() !== now.type.trim()) said.push(`Type${which} changed from ${orNothing(was.type)} to ${orNothing(now.type)}`);
    if (was.location.trim() !== now.location.trim()) {
      said.push(`Location${which} changed from ${orNothing(was.location)} to ${orNothing(now.location)}`);
    }
  });
  for (const name of args.removed) said.push(`Removed the file ${name}`);
  for (const name of args.added) said.push(`Added the file ${name}`);
  return said.join(". ");
};

/** What to tell the person when a change to a claim was refused. The sign-in check answers in plain text. */
export const claimProblem = async (response: Response, otherwise: string) => {
  const body = await response.json().catch(() => null);
  if (typeof body?.error === "string" && body.error) return body.error as string;
  return response.status === 401 || response.status === 403
    ? "Your session has expired. Reload the page, sign in again and try once more."
    : otherwise;
};
