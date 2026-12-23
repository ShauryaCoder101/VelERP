-- The daily task list, replacing the team's task spreadsheet.
--
-- Additive: new columns and three new tables. The one loosened rule is
-- "Task"."assignedTo", which becomes optional because the people on a task now live in
-- "TaskAssignee". The column itself stays, so the previous build keeps working.
--
-- Hand-written, like every migration since the history drifted. Apply with
-- `npx prisma migrate deploy`, never `migrate dev`.

CREATE TYPE "TaskStatus" AS ENUM ('TBD', 'WAITING_CLIENT', 'COMPLETED', 'OTHER');
CREATE TYPE "TaskDigestStatus" AS ENUM ('SENDING', 'SENT', 'FAILED');

ALTER TABLE "Task"
  ADD COLUMN "number"      SERIAL NOT NULL,
  ADD COLUMN "eventId"     TEXT,
  ADD COLUMN "eventLabel"  TEXT,
  ADD COLUMN "startDate"   DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Kolkata'::text))::date,
  ADD COLUMN "status"      "TaskStatus" NOT NULL DEFAULT 'TBD',
  ADD COLUMN "reappearOn"  DATE,
  ADD COLUMN "closedOn"    DATE,
  ADD COLUMN "deletedAt"   TIMESTAMP(3),
  ADD COLUMN "deletedById" TEXT,
  ALTER COLUMN "assignedTo" DROP NOT NULL;

CREATE UNIQUE INDEX "Task_number_key" ON "Task"("number");
CREATE INDEX "Task_deletedAt_closedOn_idx" ON "Task"("deletedAt", "closedOn");
CREATE INDEX "Task_eventId_idx" ON "Task"("eventId");

CREATE TABLE "TaskAssignee" (
    "taskId"   TEXT NOT NULL,
    "userId"   TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TaskAssignee_pkey" PRIMARY KEY ("taskId", "userId")
);
CREATE INDEX "TaskAssignee_userId_idx" ON "TaskAssignee"("userId");

CREATE TABLE "TaskUpdate" (
    "id"         TEXT NOT NULL,
    "taskId"     TEXT NOT NULL,
    "day"        DATE NOT NULL,
    "status"     "TaskStatus",
    "note"       TEXT,
    "reappearOn" DATE,
    "change"     TEXT,
    "byId"       TEXT,
    "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskUpdate_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "TaskUpdate_taskId_createdAt_idx" ON "TaskUpdate"("taskId", "createdAt");

CREATE TABLE "TaskDigest" (
    "day"       DATE NOT NULL,
    "userId"    TEXT NOT NULL,
    "status"    "TaskDigestStatus" NOT NULL DEFAULT 'SENDING',
    "taskCount" INTEGER NOT NULL,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskDigest_pkey" PRIMARY KEY ("day", "userId")
);

-- SET NULL: a task outlives its event. The delete route copies the event's name to
-- "eventLabel" first, so the list still says what the task was for.
ALTER TABLE "Task" ADD CONSTRAINT "Task_eventId_fkey"
  FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Task" ADD CONSTRAINT "Task_deletedById_fkey"
  FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TaskAssignee" ADD CONSTRAINT "TaskAssignee_taskId_fkey"
  FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TaskAssignee" ADD CONSTRAINT "TaskAssignee_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TaskUpdate" ADD CONSTRAINT "TaskUpdate_taskId_fkey"
  FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TaskUpdate" ADD CONSTRAINT "TaskUpdate_byId_fkey"
  FOREIGN KEY ("byId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TaskDigest" ADD CONSTRAINT "TaskDigest_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Tasks assigned before this keep their person.
INSERT INTO "TaskAssignee" ("taskId", "userId")
SELECT "id", "assignedTo" FROM "Task" WHERE "assignedTo" IS NOT NULL;

-- Supabase serves every public table through its own web API unless row level security is on.
-- With it on and no policy, that API gets nothing; the ERP connects as the owner and is not
-- affected.
ALTER TABLE "Task" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TaskAssignee" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TaskUpdate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TaskDigest" ENABLE ROW LEVEL SECURITY;
