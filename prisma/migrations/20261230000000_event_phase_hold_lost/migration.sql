-- Two more phases for an event: on hold, and lost.
--
-- On its own because a new enum value cannot be used in the transaction that adds it.
-- The build before this one cannot read an event once it is in either phase, so move such
-- events to another phase before rolling back.
--
-- Hand-written. Apply with `npx prisma migrate deploy`, never `migrate dev`.
ALTER TYPE "Phase" ADD VALUE IF NOT EXISTS 'ON_HOLD';
ALTER TYPE "Phase" ADD VALUE IF NOT EXISTS 'LOST';
