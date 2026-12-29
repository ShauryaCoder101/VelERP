/* Server-side pieces the expense routes share: the columns they read, the shape the screens
   get, and the checks on what a person typed. */

import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import type { ClaimRecord } from "./claims";

const claimColumns = {
  items: { orderBy: { id: "asc" } },
  attachments: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
  event: { select: { id: true, eventName: true, companyName: true, phase: true } },
  /* The claimant is carried on the claim itself so the approval screen can render
     people who have since left the company - they are no longer in /api/team, but
     the money they claimed is still owed. */
  user: { select: { id: true, name: true, email: true, status: true } },
  deletedBy: { select: { name: true } },
  updates: {
    orderBy: { createdAt: "desc" },
    select: { id: true, change: true, createdAt: true, by: { select: { name: true } } }
  }
} satisfies Prisma.ExpenseClaimInclude;

export const loadClaims = async (where: Prisma.ExpenseClaimWhereInput): Promise<ClaimRecord[]> => {
  const claims = await prisma.expenseClaim.findMany({ where, include: claimColumns, orderBy: { submittedAt: "desc" } });
  return claims.map(({ updates, attachments, deletedById, items, ...claim }) => {
    const file = ({ id, fileUrl, fileType }: (typeof attachments)[number]) => ({ id, fileUrl, fileType });
    return {
      ...claim,
      status: claim.status as ClaimRecord["status"],
      submittedAt: claim.submittedAt.toISOString(),
      updatedAt: claim.updatedAt.toISOString(),
      deletedAt: claim.deletedAt?.toISOString() ?? null,
      rejectedAt: claim.rejectedAt?.toISOString() ?? null,
      items: items.map(({ claimId, date, ...item }) => ({ ...item, date: date.toISOString() })),
      attachments: attachments.filter((a) => !a.removedAt).map(file),
      removedFiles: attachments.filter((a) => a.removedAt).map(file),
      history: updates.map((u) => ({
        id: u.id,
        at: u.createdAt.toISOString(),
        by: u.by?.name.trim() ?? null,
        change: u.change
      }))
    } as ClaimRecord;
  });
};

/** A line of the claim's history. */
export const recordClaimChange = (
  tx: Prisma.TransactionClient,
  args: { claimId: string; byId: string; change: string }
) => tx.expenseClaimUpdate.create({ data: args });

/** Holds the claim still while it is changed, so an edit and an approval cannot cross. */
export const lockClaim = (tx: Prisma.TransactionClient, id: string) =>
  tx.$queryRaw`SELECT 1 FROM "ExpenseClaim" WHERE "id" = ${id} FOR UPDATE`;

/* ── What a person typed ──────────────────────────────────── */

export type FileInput = { fileUrl: string; fileType: string };

/** The money and the day of one expense, or the sentence that says what is wrong with them. */
export const readAmountAndDate = (raw: any): { amount: number; date: Date } | { problem: string } => {
  if (!raw || typeof raw !== "object") return { problem: "One of the expenses could not be read." };
  const amount = typeof raw.amount === "number" || typeof raw.amount === "string" ? Number(raw.amount) : NaN;
  if (!Number.isFinite(amount) || amount <= 0) return { problem: "Every expense needs an amount greater than zero." };
  const date = new Date(raw.date);
  if (raw.date == null || Number.isNaN(date.getTime())) return { problem: "Every expense needs a valid date." };
  return { amount, date };
};

export const readFiles = (raw: unknown): FileInput[] | { problem: string } => {
  const files: FileInput[] = [];
  for (const file of Array.isArray(raw) ? raw : []) {
    if (!file || typeof file.fileUrl !== "string" || typeof file.fileType !== "string" || !file.fileUrl) {
      return { problem: "One of the attached files could not be read." };
    }
    files.push({ fileUrl: file.fileUrl, fileType: file.fileType });
  }
  return files;
};
