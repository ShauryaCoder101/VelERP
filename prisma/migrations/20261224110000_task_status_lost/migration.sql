-- "Lost" as a status on the daily task list.
--
-- On its own because a new enum value cannot be used in the transaction that adds it.
-- The build before this one cannot read a task once it is marked Lost.
ALTER TYPE "TaskStatus" ADD VALUE IF NOT EXISTS 'LOST';
