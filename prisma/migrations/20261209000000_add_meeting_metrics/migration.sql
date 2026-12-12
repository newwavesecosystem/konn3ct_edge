-- CreateTable
CREATE TABLE "MeetingMetrics" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "meetingInstanceId" TEXT,
    "externalMeetingId" TEXT,
    "startedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "durationSec" INTEGER,
    "peakParticipants" INTEGER NOT NULL DEFAULT 0,
    "totalJoins" INTEGER NOT NULL DEFAULT 0,
    "activeVideoPublishersMax" INTEGER NOT NULL DEFAULT 0,
    "activeAudioPublishersMax" INTEGER NOT NULL DEFAULT 0,
    "avgJoinToVideoMs" DOUBLE PRECISION,
    "p95JoinToVideoMs" DOUBLE PRECISION,
    "maxJoinToVideoMs" DOUBLE PRECISION,
    "joinSampleCount" INTEGER NOT NULL DEFAULT 0,
    "avgAudioRttMs" DOUBLE PRECISION,
    "p95AudioRttMs" DOUBLE PRECISION,
    "maxAudioRttMs" DOUBLE PRECISION,
    "avgPacketLossPct" DOUBLE PRECISION,
    "avgJitterMs" DOUBLE PRECISION,
    "abrDowngradeEvents" INTEGER NOT NULL DEFAULT 0,
    "audioFirstFallbackCount" INTEGER NOT NULL DEFAULT 0,
    "reconnectCount" INTEGER NOT NULL DEFAULT 0,
    "simulcastHighPct" DOUBLE PRECISION,
    "simulcastMediumPct" DOUBLE PRECISION,
    "simulcastLowPct" DOUBLE PRECISION,
    "relayRouterCount" INTEGER NOT NULL DEFAULT 0,
    "maxRouterConsumers" INTEGER NOT NULL DEFAULT 0,
    "pipeTransportUsed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MeetingMetrics_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MeetingMetrics_meetingInstanceId_key" ON "MeetingMetrics"("meetingInstanceId");

-- CreateIndex
CREATE INDEX "MeetingMetrics_roomId_idx" ON "MeetingMetrics"("roomId");

-- CreateIndex
CREATE INDEX "MeetingMetrics_externalMeetingId_idx" ON "MeetingMetrics"("externalMeetingId");

-- CreateIndex
CREATE INDEX "MeetingMetrics_startedAt_idx" ON "MeetingMetrics"("startedAt");

-- CreateIndex
CREATE INDEX "MeetingMetrics_createdAt_idx" ON "MeetingMetrics"("createdAt");

-- AddForeignKey
ALTER TABLE "MeetingMetrics" ADD CONSTRAINT "MeetingMetrics_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
