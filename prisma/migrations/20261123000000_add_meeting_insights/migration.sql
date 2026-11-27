-- DropIndex
DROP INDEX IF EXISTS "MeetingSummary_roomId_key";

-- AlterTable
ALTER TABLE "Transcription"
ADD COLUMN     "meetingInstanceId" TEXT,
ADD COLUMN     "externalMeetingId" TEXT;

-- AlterTable
ALTER TABLE "MeetingSummary"
ADD COLUMN     "meetingInstanceId" TEXT,
ADD COLUMN     "externalMeetingId" TEXT,
ADD COLUMN     "title" TEXT,
ADD COLUMN     "startedAt" TIMESTAMP(3),
ADD COLUMN     "endedAt" TIMESTAMP(3),
ADD COLUMN     "minutes" TEXT,
ADD COLUMN     "highlights" JSONB,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE INDEX "Transcription_meetingInstanceId_idx" ON "Transcription"("meetingInstanceId");

-- CreateIndex
CREATE INDEX "Transcription_externalMeetingId_idx" ON "Transcription"("externalMeetingId");

-- CreateIndex
CREATE UNIQUE INDEX "MeetingSummary_meetingInstanceId_key" ON "MeetingSummary"("meetingInstanceId");

-- CreateIndex
CREATE INDEX "MeetingSummary_roomId_idx" ON "MeetingSummary"("roomId");

-- CreateIndex
CREATE INDEX "MeetingSummary_externalMeetingId_idx" ON "MeetingSummary"("externalMeetingId");

-- CreateIndex
CREATE INDEX "MeetingSummary_createdAt_idx" ON "MeetingSummary"("createdAt");
