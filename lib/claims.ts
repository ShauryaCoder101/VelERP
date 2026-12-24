/* What every screen that shows an expense claim agrees on: which ones count, what they
   come to, and how a change to one is put into words. */

export type ClaimStatus = "ACTIVE" | "INACTIVE";

type Counted = { deletedAt?: string | Date | null; items: { amount: number }[] };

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

/** A deleted claim stays on the lists, struck through, but is no longer money anyone is owed. */
export const countedClaims = <T extends Pick<Counted, "deletedAt">>(claims: T[]) => claims.filter((claim) => !claim.deletedAt);

export const claimsTotal = (claims: Counted[]) => countedClaims(claims).reduce((sum, claim) => sum + claimAmount(claim), 0);

export const claimStatusLabel = (claim: { status: string; deletedAt?: string | Date | null }) =>
  claim.deletedAt ? "Deleted" : claim.status === "ACTIVE" ? "Approved" : "Pending";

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

/* ── The history, in words ────────────────────────────────── */

export const APPROVED = "Approved";
export const SET_BACK = "Set back to Pending";
export const DELETED = "Deleted";
export const eventDeletedText = (eventName: string) => `Event ${eventName} was deleted. This expense was kept`;

/** Somebody corrected this claim after filing it, as opposed to it being approved or deleted. */
export const wasEdited = (history: { change: string }[]) =>
  history.some(
    ({ change }) => ![APPROVED, SET_BACK, DELETED].includes(change) && !change.endsWith("This expense was kept")
  );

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
