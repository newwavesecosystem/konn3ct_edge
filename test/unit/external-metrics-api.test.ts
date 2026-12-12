import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { externalRouter } from '../../src/routes/external';
import { MeetingMetricsService } from '../../src/services/MeetingMetricsService';

describe('External API — Real-Time & Global Meeting Metrics Endpoints', () => {
  const app = express();
  app.use(express.json());
  app.use('/api/external/v1', externalRouter);

  const API_KEY = 'test-external-metrics-key';

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.EXTERNAL_API_KEY = API_KEY;
  });

  it('rejects requests without valid x-api-key', async () => {
    const res = await request(app).get('/api/external/v1/metrics/global');
    expect(res.status).toBe(401);
  });

  it('returns live or latest room metrics from GET /meetings/:roomId/metrics', async () => {
    const mockPayload = {
      id: null,
      roomId: 'standup-meeting',
      roomName: 'Standup Meeting',
      ownerEmail: 'host@konn3ct.com',
      meetingInstanceId: 'mi-1',
      externalMeetingId: 'ext-1',
      isLive: true,
      startedAt: '2026-12-09T10:00:00.000Z',
      endedAt: null,
      durationSec: 600,
      updatedAt: '2026-12-09T10:10:00.000Z',
      concurrency: { currentParticipants: 12, peakParticipants: 15, totalJoins: 16, activeVideoPublishers: 4, activeAudioPublishers: 6 },
      latency: {
        joinToVideoMs: { avg: 540, p95: 760, max: 890, sampleCount: 15 },
        audioRttMs: { avg: 72, p95: 118, max: 145 },
        apiMs: { authP50: 30, authP95: 85, meetingCreateP50: 42, meetingCreateP95: 125 },
      },
      networkAndMedia: {
        avgPacketLossPct: 0.8,
        avgJitterMs: 11.2,
        abrDowngradeEvents: 1,
        audioFirstFallbackCount: 0,
        activeAudioOnlyParticipants: 0,
        simulcastLayerDistribution: { high: 10, medium: 2, low: 0 },
        simulcastLayerPercentages: { high: 83.33, medium: 16.67, low: 0 },
        reconnectCount: 0,
      },
      sfuCapacity: {
        primaryRouter: 'media-pod-1:r0',
        relayRouterCount: 0,
        maxConsumersOnAnyRouter: 48,
        pipeTransportActive: false,
      },
    };

    const spy = vi.spyOn(MeetingMetricsService, 'getRoomMetrics').mockResolvedValue(mockPayload);

    const res = await request(app)
      .get('/api/external/v1/meetings/standup-meeting/metrics?externalMeetingId=ext-1&includeParticipants=true')
      .set('x-api-key', API_KEY);

    expect(res.status).toBe(200);
    expect(res.body.roomId).toBe('standup-meeting');
    expect(res.body.isLive).toBe(true);
    expect(res.body.latency.joinToVideoMs.avg).toBe(540);
    expect(spy).toHaveBeenCalledWith('standup-meeting', {
      meetingInstanceId: undefined,
      externalMeetingId: 'ext-1',
      includeParticipants: true,
    });
  });

  it('returns 404 when no metrics exist for a room', async () => {
    vi.spyOn(MeetingMetricsService, 'getRoomMetrics').mockResolvedValue(null);

    const res = await request(app)
      .get('/api/external/v1/meetings/missing-room/metrics')
      .set('x-api-key', API_KEY);

    expect(res.status).toBe(404);
  });

  it('returns paginated historical sessions from GET /meetings/:roomId/metrics/history', async () => {
    const spy = vi.spyOn(MeetingMetricsService, 'getRoomMetricsHistory').mockResolvedValue({
      total: 1,
      items: [{ roomId: 'standup-meeting', isLive: false } as any],
    });

    const res = await request(app)
      .get('/api/external/v1/meetings/standup-meeting/metrics/history?limit=10&offset=5')
      .set('x-api-key', API_KEY);

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.limit).toBe(10);
    expect(res.body.offset).toBe(5);
    expect(spy).toHaveBeenCalled();
  });

  it('validates invalid from/to dates on global and history endpoints', async () => {
    const res1 = await request(app)
      .get('/api/external/v1/metrics/global?from=not-a-date')
      .set('x-api-key', API_KEY);
    expect(res1.status).toBe(400);

    const res2 = await request(app)
      .get('/api/external/v1/meetings/standup-meeting/metrics/history?to=invalid')
      .set('x-api-key', API_KEY);
    expect(res2.status).toBe(400);
  });

  it('returns global average metrics report from GET /metrics/global', async () => {
    const spy = vi.spyOn(MeetingMetricsService, 'getGlobalMetricsReport').mockResolvedValue({
      generatedAt: '2026-12-09T14:00:00.000Z',
      filters: { from: null, to: null, ownerEmail: 'host@konn3ct.com', includeLive: false },
      volumeAndConcurrency: {
        totalMeetings: 12,
        historicalMeetingsCount: 12,
        liveMeetingsCount: 0,
        avgPeakParticipants: 24.5,
        maxPeakParticipants: 120,
        totalJoins: 310,
        avgJoinsPerMeeting: 25.83,
        avgMeetingDurationSec: 2700,
        totalMeetingHours: 9,
      },
      latency: {
        avgJoinToVideoMs: 615,
        p95JoinToVideoMs: 840,
        maxJoinToVideoMs: 1120,
        avgAudioRttMs: 82,
        p95AudioRttMs: 130,
        maxAudioRttMs: 195,
        apiMs: { authP50: 28, authP95: 90, meetingCreateP50: 44, meetingCreateP95: 135 },
      },
      networkAndMedia: {
        avgPacketLossPct: 1.4,
        avgJitterMs: 15.2,
        totalAbrDowngradeEvents: 18,
        avgAbrDowngradesPerMeeting: 1.5,
        totalAudioFirstFallbacks: 4,
        avgAudioFirstFallbacksPerMeeting: 0.33,
        totalReconnects: 7,
        avgReconnectsPerMeeting: 0.58,
        simulcastLayerPercentages: { high: 68, medium: 22, low: 10 },
      },
      sfuCapacity: {
        avgMaxRouterConsumers: 95,
        peakRouterConsumers: 480,
        meetingsUsingPipeTransport: 2,
      },
    });

    const res = await request(app)
      .get('/api/external/v1/metrics/global?ownerEmail=host@konn3ct.com&includeLive=false')
      .set('x-api-key', API_KEY);

    expect(res.status).toBe(200);
    expect(res.body.volumeAndConcurrency.totalMeetings).toBe(12);
    expect(res.body.latency.avgJoinToVideoMs).toBe(615);
    expect(spy).toHaveBeenCalledWith({
      from: undefined,
      to: undefined,
      ownerEmail: 'host@konn3ct.com',
      includeLive: false,
    });
  });
});
