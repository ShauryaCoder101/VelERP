-- Expenses can be edited and deleted by the person who filed them, and keep a history.
--
-- Additive: three nullable columns and one new table, so the previous build keeps working.
-- Nothing is ever removed: deleting a claim sets "deletedAt", and replacing a bill sets
-- "removedAt" on the old file.
--
-- Hand-written. Apply with `npx prisma migrate deploy`, never `migrate dev`.

ALTER TABLE "ExpenseClaim"
  ADD COLUMN "deletedAt"   TIMESTAMP(3),
  ADD COLUMN "deletedById" TEXT;

ALTER TABLE "ExpenseAttachment" ADD COLUMN "removedAt" TIMESTAMP(3);

CREATE TABLE "ExpenseClaimUpdate" (
    "id"        TEXT NOT NULL,
    "claimId"   TEXT NOT NULL,
    "change"    TEXT NOT NULL,
    "byId"      TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExpenseClaimUpdate_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ExpenseClaimUpdate_claimId_createdAt_idx" ON "ExpenseClaimUpdate"("claimId", "createdAt");

ALTER TABLE "ExpenseClaim" ADD CONSTRAINT "ExpenseClaim_deletedById_fkey"
  FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ExpenseClaimUpdate" ADD CONSTRAINT "ExpenseClaimUpdate_claimId_fkey"
  FOREIGN KEY ("claimId") REFERENCES "ExpenseClaim"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExpenseClaimUpdate" ADD CONSTRAINT "ExpenseClaimUpdate_byId_fkey"
  FOREIGN KEY ("byId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Supabase serves every public table through its own web API unless row level security is on.
-- With it on and no policy, that API gets nothing; the ERP connects as the owner and is not
-- affected.
ALTER TABLE "ExpenseClaimUpdate" ENABLE ROW LEVEL SECURITY;
