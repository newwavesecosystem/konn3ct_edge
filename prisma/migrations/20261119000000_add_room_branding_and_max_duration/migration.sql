-- AlterTable
ALTER TABLE "Room" ADD COLUMN IF NOT EXISTS "brandingImage" TEXT,
ADD COLUMN IF NOT EXISTS "meetingMaxDuration" INTEGER;
