-- Two more Event Artifacts categories: ZIP (zipped deliveries) and OTHER
-- (anything that fits none of the five existing ones).
--
-- Purely additive: ADD VALUE appends to the enum, so every existing row,
-- index and the ArtifactShare CHECK ("category" <> 'CUSTOMER_DATA') are
-- untouched, and the new values sort after CUSTOMER_DATA, matching the tab
-- order in lib/event-artifacts.ts.
--
-- Hand-written, like every migration since the history drifted. Apply with
-- `npx prisma migrate deploy` — never `migrate dev`.

ALTER TYPE "ArtifactCategory" ADD VALUE IF NOT EXISTS 'ZIP';
ALTER TYPE "ArtifactCategory" ADD VALUE IF NOT EXISTS 'OTHER';
