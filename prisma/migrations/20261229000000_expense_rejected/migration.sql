-- An expense claim can be rejected: the accountant sends it back as not payable.
--
-- A rejected claim is status INACTIVE with "rejectedAt" set. The shared Status enum is also
-- users' and vendors', so rejection gets a column of its own rather than a new value there.
--
-- Additive: one nullable column, so the previous build keeps working.
--
-- Hand-written. Apply with `npx prisma migrate deploy`, never `migrate dev`.

ALTER TABLE "ExpenseClaim" ADD COLUMN "rejectedAt" TIMESTAMP(3);
