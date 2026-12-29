import type { Prisma } from "@prisma/client";
import { prisma } from "../../../../lib/db";
import {
  APPROVED,
  DELETED,
  MAX_CLAIM_FILES,
  REJECTED,
  SENT_AGAIN,
  SET_BACK,
  describeEdit,
  wasEdited,
  type ClaimDecision
} from "../../../../lib/claims";
import { loadClaims, lockClaim, readAmountAndDate, readFiles, recordClaimChange } from "../../../../lib/claim-store";
import { getRequestUser, requireMinLevel } from "../../../../lib/rbac-server";
import { displayNameFromFileUrl } from "../../../../lib/uploadKey";

type Context = { params: Promise<{ id: string }> };

/** Why a change was refused: thrown inside a transaction so nothing of it is kept. */
class Refused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const refuse = (status: number, error: string) => Response.json({ error }, { status });

const GONE = "This expense does not exist any more.";
const NOT_YOURS = "Only the person who filed an expense can change it.";
const IS_APPROVED = "This expense is approved, so it cannot be changed. Ask the accountant to set it back to Pending first.";
const STALE = "This expense was changed after you opened it. Reload the page to see it as it is now.";

const readBody = async (request: Request): Promise<Record<string, any> | null> => {
  const body = await request.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? body : null;
};

/** Runs the change, and answers with the claim as it now stands. */
const change = async (id: string, work: (tx: Prisma.TransactionClient) => Promise<void>) => {
  try {
    await prisma.$transaction(work);
    const [claim] = await loadClaims({ id });
    return claim ? Response.json(claim) : refuse(404, GONE);
  } catch (error: any) {
    if (error instanceof Refused) return refuse(error.status, error.message);
    console.error("expense claim change failed", error);
    return refuse(500, "The change could not be saved. Please try again.");
  }
};

/* Approving, and taking an approval back. */
export async function PATCH(request: Request, context: Context) {
  const { id: userId, role } = await getRequestUser(request);
  if (!userId || (!requireMinLevel(role, 2) && role !== "Accountant")) {
    return new Response("Forbidden", { status: 403 });
  }

  const { id } = await context.params;
  const body = await readBody(request);
  const decision: ClaimDecision = body?.status;
  if (decision !== "ACTIVE" && decision !== "INACTIVE" && decision !== "REJECTED") {
    return refuse(400, "Choose Pending, Approved or Rejected.");
  }

  return change(id, async (tx) => {
    await lockClaim(tx, id);
    const claim = await tx.expenseClaim.findUnique({
      where: { id },
      select: { status: true, updatedAt: true, deletedAt: true, rejectedAt: true, updates: { select: { change: true } } }
    });
    if (!claim) throw new Refused(404, GONE);
    if (claim.deletedAt) throw new Refused(409, "This expense was deleted, so its status cannot change.");
    /* Rejected is stored as INACTIVE with a date, so the status alone does not say what the
       claim is now: setting a rejected one back to Pending is a change, not a no-op. */
    const now: ClaimDecision = claim.rejectedAt ? "REJECTED" : claim.status === "ACTIVE" ? "ACTIVE" : "INACTIVE";
    if (now === decision) return;
    /* The approver must be approving the amount they saw. A page opened before claims could be
       edited does not say what it saw, so it may only approve one that never was. */
    const current = body!.seen === undefined ? !wasEdited(claim.updates) : body!.seen === claim.updatedAt.toISOString();
    if (!current) throw new Refused(409, STALE);

    await tx.expenseClaim.update({
      where: { id },
      data: {
        status: decision === "ACTIVE" ? "ACTIVE" : "INACTIVE",
        rejectedAt: decision === "REJECTED" ? new Date() : null
      }
    });
    const said = decision === "ACTIVE" ? APPROVED : decision === "REJECTED" ? REJECTED : SET_BACK;
    await recordClaimChange(tx, { claimId: id, byId: userId, change: said });
  });
}

/* The person who filed an expense corrects it. */
export async function PUT(request: Request, context: Context) {
  const { id: userId } = await getRequestUser(request);
  if (!userId) return new Response("Forbidden", { status: 403 });

  const { id } = await context.params;
  const body = await readBody(request);
  if (!body || !Array.isArray(body.items)) return refuse(400, "The change could not be read. Please try again.");

  const typed = new Map<string, { location: string; type: string; date: Date; amount: number }>();
  for (const raw of body.items) {
    const read = readAmountAndDate(raw);
    if ("problem" in read) return refuse(400, read.problem);
    typed.set(String(raw.id), { ...read, location: String(raw.location ?? "").trim(), type: String(raw.type ?? "").trim() });
  }
  const files = readFiles(body.addFiles);
  if ("problem" in files) return refuse(400, files.problem);
  const removeIds: unknown[] = Array.isArray(body.removeFileIds) ? body.removeFileIds : [];
  const eventId: string | null = typeof body.eventId === "string" && body.eventId ? body.eventId : null;

  return change(id, async (tx) => {
    await lockClaim(tx, id);
    const claim = await tx.expenseClaim.findUnique({
      where: { id },
      include: {
        items: { orderBy: { id: "asc" } },
        attachments: { where: { removedAt: null } },
        event: { select: { eventName: true } }
      }
    });
    if (!claim) throw new Refused(404, GONE);
    if (claim.userId !== userId) throw new Refused(403, NOT_YOURS);
    if (claim.deletedAt) throw new Refused(409, "This expense was deleted, so it cannot be changed.");
    if (claim.items.length !== typed.size || claim.items.some((item) => !typed.has(item.id))) throw new Refused(409, STALE);

    const stale = body.seen !== claim.updatedAt.toISOString();

    const eventFrom = claim.event?.eventName ?? claim.items[0]?.eventName ?? "no event";
    let eventTo = eventFrom;
    if (eventId !== claim.eventId) {
      const event = eventId ? await tx.event.findUnique({ where: { id: eventId }, select: { eventName: true } }) : null;
      /* The event was deleted while the claim was open for editing. */
      if (!event && stale) throw new Refused(409, STALE);
      if (!event) throw new Refused(400, "Choose the event this expense is for.");
      eventTo = event.eventName;
    }

    const after = claim.items.map((item) => ({ id: item.id, ...typed.get(item.id)! }));
    const removed = claim.attachments.filter((file) => removeIds.includes(file.id));
    /* A file already on the claim is a repeat of a save whose answer was lost. */
    const added = files.filter((file) => !claim.attachments.some((have) => have.fileUrl === file.fileUrl));
    if (claim.attachments.length - removed.length + added.length > MAX_CLAIM_FILES) {
      throw new Refused(400, `A claim can carry at most ${MAX_CLAIM_FILES} files.`);
    }

    const words = describeEdit({
      eventFrom,
      eventTo,
      before: claim.items,
      after,
      added: added.map((file) => nameOf(file.fileUrl)),
      removed: removed.map((file) => nameOf(file.fileUrl))
    });
    const moved = eventId !== claim.eventId;
    if (!words && !moved) return;

    if (claim.status === "ACTIVE") throw new Refused(409, IS_APPROVED);
    if (stale) throw new Refused(409, STALE);

    for (const item of after) {
      const { id: itemId, ...values } = item;
      await tx.expenseItem.update({ where: { id: itemId }, data: { ...values, ...(moved ? { eventName: eventTo } : {}) } });
    }
    if (removed.length) {
      await tx.expenseAttachment.updateMany({
        where: { id: { in: removed.map((file) => file.id) } },
        data: { removedAt: new Date() }
      });
    }
    if (added.length) await tx.expenseAttachment.createMany({ data: added.map((file) => ({ claimId: id, ...file })) });
    /* Always written, even when only an item changed: updatedAt is what an approver's
       screen is checked against. Correcting a rejected claim puts it back up for approval. */
    await tx.expenseClaim.update({ where: { id }, data: { eventId, rejectedAt: null, updatedAt: new Date() } });
    const said = words || `Event changed to ${eventTo}`;
    await recordClaimChange(tx, { claimId: id, byId: userId, change: claim.rejectedAt ? said + SENT_AGAIN : said });
  });
}

/* Struck through, not removed: the claim stays on every list and leaves every total. */
export async function DELETE(request: Request, context: Context) {
  const { id: userId } = await getRequestUser(request);
  if (!userId) return new Response("Forbidden", { status: 403 });

  const { id } = await context.params;
  return change(id, async (tx) => {
    await lockClaim(tx, id);
    const claim = await tx.expenseClaim.findUnique({ where: { id }, select: { userId: true, status: true, deletedAt: true } });
    if (!claim) throw new Refused(404, GONE);
    if (claim.userId !== userId) throw new Refused(403, "Only the person who filed an expense can delete it.");
    if (claim.deletedAt) return;
    if (claim.status === "ACTIVE") {
      throw new Refused(409, "This expense is approved, so it cannot be deleted. Ask the accountant to set it back to Pending first.");
    }
    await tx.expenseClaim.update({ where: { id }, data: { deletedAt: new Date(), deletedById: userId } });
    await recordClaimChange(tx, { claimId: id, byId: userId, change: DELETED });
  });
}

/* A stored link with a broken %-escape must not stop the edit. */
function nameOf(fileUrl: string) {
  try {
    return displayNameFromFileUrl(fileUrl);
  } catch {
    return "a file";
  }
}
