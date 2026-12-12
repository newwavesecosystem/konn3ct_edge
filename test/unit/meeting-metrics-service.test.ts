import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  MeetingMetricsService,
  computePercentile,
  computeStats,
} from '../../src/services/MeetingMetricsService';
import { RoomTopologyRegistry } from '../../src/services/RoomTopologyRegistry';
import { db } from '../../src/db';
import { redis } from '../../src/redis';

describe('MeetingMetricsService', () => {
  const roomSlug = 'metrics-unit-test-room';

  beforeEach(async () => {
    vi.restoreAllMocks();
    await Promise.all([
      redis.del(`room:${roomSlug}:metrics:summary`),
      redis.del(`room:${roomSlug}:metrics:participants`),
      redis.del(`room:${roomSlug}:metrics:join_samples`),
      redis.del(`room:${roomSlug}:metrics:rtt_samples`),
      redis.del(`room:${roomSlug}:metrics_flush_lock`),
      redis.del(`room:${roomSlug}:participants`),
      redis.del(`room:${roomSlug}:externalMeetingId`),
      redis.del('metrics:active_rooms'),
      redis.del('metrics:api:latency:auth'),
      redis.del('metrics:api:latency:meeting_create'),
    ]);
  });

  it('computes percentiles and summary stats accurately', () => {
    expect(computePercentile([], 95)).toBeNull();
    expect(computePercentile([420], 95)).toBe(420);
    expect(computePercentile([100, 200, 300, 400, 500], 50)).toBe(300);
    expect(computePercentile([100, 200, 300, 400, 500], 95)).toBe(480);

    const stats = computeStats([200, 400, 600, 800, 1000]);
    expect(stats).toEqual({
      avg: 600,
      p95: 960,
      max: 1000,
      count: 5,
    });
  });

  it('aggregates live Redis metrics, API latency, and SFU topology accurately', async () => {
    vi.spyOn(RoomTopologyRegistry, 'getRoomTopology').mockResolvedValue({
      roomId: roomSlug,
      topologyEpoch: 2,
      primaryRouterKey: 'media-pod-1:router-a',
      relayRouterKeys: ['media-pod-2:router-b'],
      participantRouterMap: {},
      producerRouterMap: {},
      routers: {
        'media-pod-1:router-a': {
          routerKey: 'media-pod-1:router-a',
          routerId: 'router-a',
          mediaPodId: 'media-pod-1',
          role: 'primary',
          capacity: {
            currentViewerCount: 120,
            currentConsumerCount: 480,
            estimatedConsumerCount: 480,
            maxViewers: 500,
            maxConsumers: 500,
          },
          createdAt: Date.now(),
        },
        'media-pod-2:router-b': {
          routerKey: 'media-pod-2:router-b',
          routerId: 'router-b',
          mediaPodId: 'media-pod-2',
          role: 'relay',
          capacity: {
            currentViewerCount: 50,
            currentConsumerCount: 210,
            estimatedConsumerCount: 210,
            maxViewers: 500,
            maxConsumers: 500,
          },
          createdAt: Date.now(),
        },
      },
      updatedAt: Date.now(),
    });

    await redis.set(
      `room:${roomSlug}:participants`,
      JSON.stringify([
        { participantId: 'p1', isCameraOn: true, isMuted: false },
        { participantId: 'p2', isCameraOn: false, isMuted: true, audioOnlyMode: true },
      ])
    );

    await MeetingMetricsService.recordApiLatency('auth', 40);
    await MeetingMetricsService.recordApiLatency('auth', 80);
    await MeetingMetricsService.recordApiLatency('meeting_create', 120);

    await MeetingMetricsService.recordRoomActivity(roomSlug, {
      currentParticipants: 2,
      activeVideoPublishers: 1,
      activeAudioPublishers: 1,
      meetingInstanceId: 'mi-live-1',
      externalMeetingId: 'ext-100',
      startedAtMs: Date.now() - 60_000,
      incrementJoinCount: true,
    });
    await MeetingMetricsService.recordRoomActivity(roomSlug, {
      currentParticipants: 5,
      activeVideoPublishers: 2,
      activeAudioPublishers: 3,
      incrementJoinCount: true,
    });

    await MeetingMetricsService.recordJoinToVideo(roomSlug, 'p1', 500);
    await MeetingMetricsService.recordJoinToVideo(roomSlug, 'p2', 900);

    await MeetingMetricsService.recordParticipantHeartbeat(roomSlug, 'p1', {
      audioRttMs: 60,
      packetLossPct: 1.0,
      jitterMs: 10,
      spatialLayer: 'high',
      audioOnly: false,
    });
    await MeetingMetricsService.recordParticipantHeartbeat(roomSlug, 'p2', {
      audioRttMs: 140,
      packetLossPct: 9.0,
      jitterMs: 30,
      spatialLayer: 'low',
      audioOnly: true,
    });

    await MeetingMetricsService.incrementEventCounter(roomSlug, 'abrDowngradeEvents', 2);
    await MeetingMetricsService.incrementEventCounter(roomSlug, 'audioFirstFallbackCount', 1);
    await MeetingMetricsService.incrementEventCounter(roomSlug, 'reconnectCount', 1);

    const live = await MeetingMetricsService.getLiveRoomMetrics(roomSlug, {
      includeParticipants: true,
      roomMeta: { name: 'Standup', ownerEmail: 'host@konn3ct.com' },
    });

    expect(live).not.toBeNull();
    expect(live!.isLive).toBe(true);
    expect(live!.meetingInstanceId).toBe('mi-live-1');
    expect(live!.externalMeetingId).toBe('ext-100');
    expect(live!.concurrency.currentParticipants).toBe(2);
    expect(live!.concurrency.peakParticipants).toBe(5);
    expect(live!.concurrency.totalJoins).toBe(2);
    expect(live!.latency.joinToVideoMs.avg).toBe(700);
    expect(live!.latency.joinToVideoMs.max).toBe(900);
    expect(live!.latency.joinToVideoMs.sampleCount).toBe(2);
    expect(live!.latency.audioRttMs.avg).toBe(100);
    expect(live!.latency.audioRttMs.max).toBe(140);
    expect(live!.latency.apiMs.authP50).toBe(60);
    expect(live!.latency.apiMs.meetingCreateP50).toBe(120);
    expect(live!.networkAndMedia.avgPacketLossPct).toBe(5);
    expect(live!.networkAndMedia.avgJitterMs).toBe(20);
    expect(live!.networkAndMedia.abrDowngradeEvents).toBe(2);
    expect(live!.networkAndMedia.audioFirstFallbackCount).toBe(1);
    expect(live!.networkAndMedia.reconnectCount).toBe(1);
    expect(live!.networkAndMedia.simulcastLayerDistribution).toEqual({ high: 1, medium: 0, low: 1 });
    expect(live!.networkAndMedia.simulcastLayerPercentages).toEqual({ high: 50, medium: 0, low: 50 });
    expect(live!.sfuCapacity).toEqual({
      primaryRouter: 'media-pod-1:router-a',
      relayRouterCount: 1,
      maxConsumersOnAnyRouter: 480,
      pipeTransportActive: true,
    });
    expect(live!.participants).toHaveLength(2);
  });

  it('deduplicates end_meeting flush across concurrent pods and cleans up Redis', async () => {
    vi.spyOn(RoomTopologyRegistry, 'getRoomTopology').mockResolvedValue(null);
    await MeetingMetricsService.recordRoomActivity(roomSlug, {
      currentParticipants: 10,
      meetingInstanceId: 'mi-dedupe-1',
      externalMeetingId: 'ext-dedupe-1',
      startedAtMs: Date.now() - 120_000,
    });
    await MeetingMetricsService.recordJoinToVideo(roomSlug, 'p1', 650);

    const findRoomSpy = vi.spyOn(db.room, 'findFirst').mockResolvedValue({
      id: 'room-db-1',
      slug: roomSlug,
    } as any);
    const upsertSpy = vi.spyOn(db.meetingMetrics, 'upsert').mockResolvedValue({
      id: 'mm-1',
      roomId: 'room-db-1',
      meetingInstanceId: 'mi-dedupe-1',
    } as any);

    const results = await Promise.all([
      MeetingMetricsService.flushMeetingMetricsToDb(roomSlug, { meetingInstanceId: 'mi-dedupe-1' }),
      MeetingMetricsService.flushMeetingMetricsToDb(roomSlug, { meetingInstanceId: 'mi-dedupe-1' }),
      MeetingMetricsService.flushMeetingMetricsToDb(roomSlug, { meetingInstanceId: 'mi-dedupe-1' }),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    expect(findRoomSpy).toHaveBeenCalledTimes(1);

    const remainingSummary = await redis.hgetall(`room:${roomSlug}:metrics:summary`);
    expect(Object.keys(remainingSummary || {})).toHaveLength(0);
  });

  it('computes global average report merging historical Postgres and live Redis meetings', async () => {
    vi.spyOn(RoomTopologyRegistry, 'getRoomTopology').mockResolvedValue(null);

    // 1 live room in Redis
    await redis.set(
      `room:${roomSlug}:participants`,
      JSON.stringify([{ participantId: 'p1', isCameraOn: true, isMuted: false }])
    );
    await MeetingMetricsService.recordRoomActivity(roomSlug, {
      currentParticipants: 10,
      meetingInstanceId: 'mi-live-global',
      startedAtMs: Date.now() - 1800_000, // 30 min
      incrementJoinCount: true,
    });
    await MeetingMetricsService.recordJoinToVideo(roomSlug, 'p1', 400);
    await MeetingMetricsService.recordParticipantHeartbeat(roomSlug, 'p1', {
      audioRttMs: 60,
      packetLossPct: 2,
      jitterMs: 10,
      spatialLayer: 'high',
    });

    vi.spyOn(db.room, 'findMany').mockResolvedValue([
      { slug: roomSlug, name: 'Live Room', owner: { email: 'host@konn3ct.com' } },
    ] as any);

    // 2 historical meetings in Postgres
    vi.spyOn(db.meetingMetrics, 'findMany').mockResolvedValue([
      {
        id: 'hist-1',
        roomId: 'r1',
        meetingInstanceId: 'mi-1',
        externalMeetingId: 'ext-1',
        startedAt: new Date('2026-12-08T10:00:00Z'),
        endedAt: new Date('2026-12-08T11:00:00Z'),
        durationSec: 3600,
        peakParticipants: 20,
        totalJoins: 25,
        avgJoinToVideoMs: 600,
        p95JoinToVideoMs: 800,
        maxJoinToVideoMs: 1000,
        joinSampleCount: 25,
        avgAudioRttMs: 80,
        p95AudioRttMs: 120,
        maxAudioRttMs: 160,
        avgPacketLossPct: 1,
        avgJitterMs: 14,
        abrDowngradeEvents: 2,
        audioFirstFallbackCount: 1,
        reconnectCount: 3,
        simulcastHighPct: 70,
        simulcastMediumPct: 20,
        simulcastLowPct: 10,
        relayRouterCount: 0,
        maxRouterConsumers: 60,
        pipeTransportUsed: false,
        createdAt: new Date('2026-12-08T11:00:00Z'),
        updatedAt: new Date('2026-12-08T11:00:00Z'),
        room: { slug: 'hist-room-1', name: 'Hist 1', owner: { email: 'host@konn3ct.com' } },
      },
      {
        id: 'hist-2',
        roomId: 'r2',
        meetingInstanceId: 'mi-2',
        externalMeetingId: 'ext-2',
        startedAt: new Date('2026-12-08T12:00:00Z'),
        endedAt: new Date('2026-12-08T13:00:00Z'),
        durationSec: 3600,
        peakParticipants: 30,
        totalJoins: 35,
        avgJoinToVideoMs: 800,
        p95JoinToVideoMs: 1000,
        maxJoinToVideoMs: 1200,
        joinSampleCount: 35,
        avgAudioRttMs: 100,
        p95AudioRttMs: 140,
        maxAudioRttMs: 180,
        avgPacketLossPct: 3,
        avgJitterMs: 18,
        abrDowngradeEvents: 4,
        audioFirstFallbackCount: 2,
        reconnectCount: 0,
        simulcastHighPct: 50,
        simulcastMediumPct: 30,
        simulcastLowPct: 20,
        relayRouterCount: 1,
        maxRouterConsumers: 520,
        pipeTransportUsed: true,
        createdAt: new Date('2026-12-08T13:00:00Z'),
        updatedAt: new Date('2026-12-08T13:00:00Z'),
        room: { slug: 'hist-room-2', name: 'Hist 2', owner: { email: 'host@konn3ct.com' } },
      },
    ] as any);

    const report = await MeetingMetricsService.getGlobalMetricsReport({ includeLive: true });

    expect(report.volumeAndConcurrency.totalMeetings).toBe(3);
    expect(report.volumeAndConcurrency.historicalMeetingsCount).toBe(2);
    expect(report.volumeAndConcurrency.liveMeetingsCount).toBe(1);
    expect(report.volumeAndConcurrency.avgPeakParticipants).toBe(20); // (20 + 30 + 10) / 3
    expect(report.volumeAndConcurrency.maxPeakParticipants).toBe(30);
    expect(report.latency.avgJoinToVideoMs).toBe(600); // (600 + 800 + 400) / 3
    expect(report.latency.avgAudioRttMs).toBe(80); // (80 + 100 + 60) / 3
    expect(report.networkAndMedia.avgPacketLossPct).toBe(2); // (1 + 3 + 2) / 3
    expect(report.networkAndMedia.totalAbrDowngradeEvents).toBe(6);
    expect(report.networkAndMedia.avgAbrDowngradesPerMeeting).toBe(2);
    expect(report.networkAndMedia.totalAudioFirstFallbacks).toBe(3);
    expect(report.sfuCapacity.peakRouterConsumers).toBe(520);
    expect(report.sfuCapacity.meetingsUsingPipeTransport).toBe(1);
  });
});
