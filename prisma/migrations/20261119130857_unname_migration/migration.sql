-- AlterTable
ALTER TABLE "PaymentTransaction" ADD COLUMN     "payerEmail" TEXT,
ADD COLUMN     "provider" TEXT NOT NULL DEFAULT 'paystack',
ADD COLUMN     "providerReference" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "verifiedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Plan" ADD COLUMN     "durationDays" INTEGER NOT NULL DEFAULT 30;

-- AlterTable
ALTER TABLE "Recording" ADD COLUMN     "accessType" TEXT NOT NULL DEFAULT 'private',
ADD COLUMN     "contentType" TEXT,
ADD COLUMN     "failureReason" TEXT,
ADD COLUMN     "isPublished" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "publishedAt" TIMESTAMP(3),
ADD COLUMN     "storageBucket" TEXT,
ADD COLUMN     "storageKey" TEXT,
ALTER COLUMN "url" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Room" ADD COLUMN     "logoutUrl" TEXT,
ADD COLUMN     "networkDetectionEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "networkMonitorIntervalMs" INTEGER NOT NULL DEFAULT 2000,
ADD COLUMN     "networkWindowSize" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "persistChat" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "poorNetworkJitterMs" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "poorNetworkLossPercent" DOUBLE PRECISION NOT NULL DEFAULT 8.0,
ADD COLUMN     "poorNetworkRttMs" INTEGER NOT NULL DEFAULT 300;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "expoPushToken" TEXT,
ADD COLUMN     "webPushSubscription" TEXT;

-- CreateTable
CREATE TABLE "RecordingSegment" (
    "id" TEXT NOT NULL,
    "recordingId" TEXT NOT NULL,
    "segmentIndex" INTEGER NOT NULL,
    "recordingGeneration" INTEGER NOT NULL DEFAULT 1,
    "workerGeneration" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "storageKey" TEXT,
    "url" TEXT,
    "fileSize" INTEGER,
    "checksum" TEXT,
    "failureReason" TEXT,
    "uploadedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecordingSegment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MeetingQA" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "userId" TEXT,
    "authorName" TEXT NOT NULL,
    "isAnonymous" BOOLEAN NOT NULL DEFAULT false,
    "question" TEXT NOT NULL,
    "upvotes" INTEGER NOT NULL DEFAULT 0,
    "voterIds" JSONB NOT NULL DEFAULT '[]',
    "isAnswered" BOOLEAN NOT NULL DEFAULT false,
    "answerText" TEXT,
    "answeredBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MeetingQA_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MeetingFeedback" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "feedback" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MeetingFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "userId" TEXT,
    "roomId" TEXT,
    "details" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RecordingSegment_recordingId_idx" ON "RecordingSegment"("recordingId");

-- CreateIndex
CREATE UNIQUE INDEX "RecordingSegment_recordingId_segmentIndex_key" ON "RecordingSegment"("recordingId", "segmentIndex");

-- CreateIndex
CREATE INDEX "MeetingQA_roomId_idx" ON "MeetingQA"("roomId");

-- CreateIndex
CREATE INDEX "MeetingFeedback_roomId_idx" ON "MeetingFeedback"("roomId");

-- AddForeignKey
ALTER TABLE "RecordingSegment" ADD CONSTRAINT "RecordingSegment_recordingId_fkey" FOREIGN KEY ("recordingId") REFERENCES "Recording"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MeetingQA" ADD CONSTRAINT "MeetingQA_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MeetingFeedback" ADD CONSTRAINT "MeetingFeedback_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
