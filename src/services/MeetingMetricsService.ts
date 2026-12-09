import { db } from '../db';
import { redis } from '../redis';
import { logger } from '../logger';
import { RoomTopologyRegistry } from './RoomTopologyRegistry';

export type SpatialLayerLabel = 'high' | 'medium' | 'low';

export interface ParticipantMetricsHeartbeat {
  audioRttMs?: number | null;
  packetLossPct?: number | null;
  jitterMs?: number | null;
  spatialLayer?: SpatialLayerLabel | null;
  audioOnly?: boolean;
  networkQuality?: string | null;
}

export interface ApiLatencySummary {
  authP50: number | null;
  authP95: number | null;
  meetingCreateP50: number | null;
  meetingCreateP95: number | null;
}

export interface MeetingMetricsPayload {
  id: string | null;
  roomId: string;
  roomName: string | null;
  ownerEmail: string | null;
  meetingInstanceId: string | null;
  externalMeetingId: string | null;
  isLive: boolean;
  startedAt: string | null;
  endedAt: string | null;
  durationSec: number | null;
  updatedAt: string;
  concurrency: {
    currentParticipants: number;
    peakParticipants: number;
    totalJoins: number;
    activeVideoPublishers: number;
    activeAudioPublishers: number;
  };
  latency: {
    joinToVideoMs: {
      avg: number | null;
      p95: number | null;
      max: number | null;
      sampleCount: number;
    };
    audioRttMs: {
      avg: number | null;
      p95: number | null;
      max: number | null;
    };
    apiMs: ApiLatencySummary;
  };
  networkAndMedia: {
    avgPacketLossPct: number | null;
    avgJitterMs: number | null;
    abrDowngradeEvents: number;
    audioFirstFallbackCount: number;
    activeAudioOnlyParticipants: number;
    simulcastLayerDistribution: {
      high: number;
      medium: number;
      low: number;
    };
    simulcastLayerPercentages: {
      high: number | null;
      medium: number | null;
      low: number | null;
    };
    reconnectCount: number;
  };
  sfuCapacity: {
    primaryRouter: string | null;
    relayRouterCount: number;
    maxConsumersOnAnyRouter: number;
    pipeTransportActive: boolean;
  };
  participants?: Array<{
    participantId: string;
    audioRttMs: number | null;
    packetLossPct: number | null;
    jitterMs: number | null;
    joinToVideoMs: number | null;
    spatialLayer: SpatialLayerLabel | null;
    audioOnly: boolean;
    updatedAt: string;
  }>;
}

export interface GlobalMetricsReport {
  generatedAt: string;
  filters: {
    from: string | null;
    to: string | null;
    ownerEmail: string | null;
    includeLive: boolean;
  };
  volumeAndConcurrency: {
    totalMeetings: number;
    historicalMeetingsCount: number;
    liveMeetingsCount: number;
    avgPeakParticipants: number | null;
    maxPeakParticipants: number;
    totalJoins: number;
    avgJoinsPerMeeting: number | null;
    avgMeetingDurationSec: number | null;
    totalMeetingHours: number;
  };
  latency: {
    avgJoinToVideoMs: number | null;
    p95JoinToVideoMs: number | null;
    maxJoinToVideoMs: number | null;
    avgAudioRttMs: number | null;
    p95AudioRttMs: number | null;
    maxAudioRttMs: number | null;
    apiMs: ApiLatencySummary;
  };
  networkAndMedia: {
    avgPacketLossPct: number | null;
    avgJitterMs: number | null;
    totalAbrDowngradeEvents: number;
    avgAbrDowngradesPerMeeting: number | null;
    totalAudioFirstFallbacks: number;
    avgAudioFirstFallbacksPerMeeting: number | null;
    totalReconnects: number;
    avgReconnectsPerMeeting: number | null;
    simulcastLayerPercentages: {
      high: number | null;
      medium: number | null;
      low: number | null;
    };
  };
  sfuCapacity: {
    avgMaxRouterConsumers: number | null;
    peakRouterConsumers: number;
    meetingsUsingPipeTransport: number;
  };
}

const METRICS_TTL_SEC = 86400; // 24 hours
const MAX_SAMPLES = 2000;
const MAX_API_SAMPLES = 500;
const ACTIVE_ROOMS_SET_KEY = 'metrics:active_rooms';

function summaryKey(roomId: string): string {
  return `room:${roomId}:metrics:summary`;
}

function participantsKey(roomId: string): string {
  return `room:${roomId}:metrics:participants`;
}

function joinSamplesKey(roomId: string): string {
  return `room:${roomId}:metrics:join_samples`;
}

function rttSamplesKey(roomId: string): string {
  return `room:${roomId}:metrics:rtt_samples`;
}

function apiLatencyKey(bucket: 'auth' | 'meeting_create'): string {
  return `metrics:api:latency:${bucket}`;
}

export function round2(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(value * 100) / 100;
}

export function computePercentile(values: number[], percentile: number): number | null {
  const valid = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  if (valid.length === 1) return round2(valid[0]);
  const rank = (percentile / 100) * (valid.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) return round2(valid[lower]);
  const weight = rank - lower;
  return round2(valid[lower] + weight * (valid[upper] - valid[lower]));
}

export function computeStats(values: number[]): {
  avg: number | null;
  p95: number | null;
  max: number | null;
  count: number;
} {
  const valid = values.filter((v) => Number.isFinite(v));
  if (valid.length === 0) {
    return { avg: null, p95: null, max: null, count: 0 };
  }
  const sum = valid.reduce((acc, v) => acc + v, 0);
  const max = Math.max(...valid);
  return {
    avg: round2(sum / valid.length),
    p95: computePercentile(valid, 95),
    max: round2(max),
    count: valid.length,
  };
}

function parseFiniteNumber(val: unknown): number | null {
  if (val === undefined || val === null || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function normalizeSpatialLayer(layer: unknown): SpatialLayerLabel | null {
  if (layer === 'high' || layer === 'medium' || layer === 'low') return layer;
  if (layer === 2 || layer === '2') return 'high';
  if (layer === 1 || layer === '1') return 'medium';
  if (layer === 0 || layer === '0') return 'low';
  return null;
}

function averageNonNull(values: Array<number | null | undefined>): number | null {
  const valid = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (valid.length === 0) return null;
  const sum = valid.reduce((acc, v) => acc + v, 0);
  return round2(sum / valid.length);
}

const METRICS_INCLUDE = {
  room: {
    select: {
      id: true,
      slug: true,
      name: true,
      owner: {
        select: {
          email: true,
        },
      },
    },
  },
};

export class MeetingMetricsService {
  /**
   * Record an API endpoint latency sample into a bounded Redis list.
   */
  public static async recordApiLatency(
    bucket: 'auth' | 'meeting_create',
    durationMs: number
  ): Promise<void> {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    const key = apiLatencyKey(bucket);
    try {
      await redis.lpush(key, String(Math.round(durationMs * 100) / 100));
      await redis.ltrim(key, 0, MAX_API_SAMPLES - 1);
      await redis.expire(key, METRICS_TTL_SEC);
    } catch (err) {
      logger.debug(`[MeetingMetrics] Failed to record API latency (${bucket}):`, err);
    }
  }

  /**
   * Read rolling API latency p50/p95 across all pods.
   */
  public static async getApiLatencySummary(): Promise<ApiLatencySummary> {
    try {
      const [authRaw, createRaw] = await Promise.all([
        redis.lrange(apiLatencyKey('auth'), 0, MAX_API_SAMPLES - 1),
        redis.lrange(apiLatencyKey('meeting_create'), 0, MAX_API_SAMPLES - 1),
      ]);
      const authVals = (authRaw || []).map(Number).filter(Number.isFinite);
      const createVals = (createRaw || []).map(Number).filter(Number.isFinite);
      return {
        authP50: computePercentile(authVals, 50),
        authP95: computePercentile(authVals, 95),
        meetingCreateP50: computePercentile(createVals, 50),
        meetingCreateP95: computePercentile(createVals, 95),
      };
    } catch {
      return {
        authP50: null,
        authP95: null,
        meetingCreateP50: null,
        meetingCreateP95: null,
      };
    }
  }

  /**
   * Update live room concurrency and peak counters.
   */
  public static async recordRoomActivity(
    roomId: string,
    params: {
      currentParticipants: number;
      activeVideoPublishers?: number;
      activeAudioPublishers?: number;
      meetingInstanceId?: string | null;
      externalMeetingId?: string | null;
      startedAtMs?: number | null;
      incrementJoinCount?: boolean;
    }
  ): Promise<void> {
    if (!roomId) return;
    const sKey = summaryKey(roomId);
    try {
      const existing = await redis.hgetall(sKey);
      const prevPeak = parseInt(existing?.peakParticipants || '0', 10) || 0;
      const prevVideoMax = parseInt(existing?.activeVideoPublishersMax || '0', 10) || 0;
      const prevAudioMax = parseInt(existing?.activeAudioPublishersMax || '0', 10) || 0;

      const nextPeak = Math.max(prevPeak, params.currentParticipants);
      const videoPubs = params.activeVideoPublishers ?? 0;
      const audioPubs = params.activeAudioPublishers ?? 0;

      const updates: Record<string, string> = {
        peakParticipants: String(nextPeak),
        activeVideoPublishers: String(videoPubs),
        activeAudioPublishers: String(audioPubs),
        activeVideoPublishersMax: String(Math.max(prevVideoMax, videoPubs)),
        activeAudioPublishersMax: String(Math.max(prevAudioMax, audioPubs)),
        updatedAtMs: String(Date.now()),
      };

      if (params.meetingInstanceId) {
        updates.meetingInstanceId = params.meetingInstanceId;
      }
      if (params.externalMeetingId) {
        updates.externalMeetingId = params.externalMeetingId;
      }
      if (params.startedAtMs && !existing?.startedAtMs) {
        updates.startedAtMs = String(params.startedAtMs);
      } else if (!existing?.startedAtMs) {
        updates.startedAtMs = String(Date.now());
      }

      await redis.hset(sKey, updates);
      if (params.incrementJoinCount) {
        await redis.hincrby(sKey, 'totalJoins', 1);
      }
      await redis.expire(sKey, METRICS_TTL_SEC);

      if (params.currentParticipants > 0) {
        await redis.sadd(ACTIVE_ROOMS_SET_KEY, roomId);
      } else {
        await redis.srem(ACTIVE_ROOMS_SET_KEY, roomId);
      }
    } catch (err) {
      logger.debug(`[MeetingMetrics] Failed to record room activity for ${roomId}:`, err);
    }
  }

  /**
   * Record a client's join-to-first-video render duration in milliseconds.
   */
  public static async recordJoinToVideo(
    roomId: string,
    participantId: string,
    joinToVideoMs: number
  ): Promise<void> {
    if (!roomId || !participantId) return;
    if (!Number.isFinite(joinToVideoMs) || joinToVideoMs < 0 || joinToVideoMs > 120000) return;

    const rounded = Math.round(joinToVideoMs * 100) / 100;
    try {
      const jKey = joinSamplesKey(roomId);
      await redis.lpush(jKey, String(rounded));
      await redis.ltrim(jKey, 0, MAX_SAMPLES - 1);
      await redis.expire(jKey, METRICS_TTL_SEC);

      const pKey = participantsKey(roomId);
      const existingRaw = await redis.hget(pKey, participantId);
      const existing = existingRaw ? JSON.parse(existingRaw) : {};
      existing.joinToVideoMs = rounded;
      existing.updatedAt = new Date().toISOString();
      await redis.hset(pKey, participantId, JSON.stringify(existing));
      await redis.expire(pKey, METRICS_TTL_SEC);

      await redis.hset(summaryKey(roomId), 'updatedAtMs', String(Date.now()));
      await redis.expire(summaryKey(roomId), METRICS_TTL_SEC);
      await redis.sadd(ACTIVE_ROOMS_SET_KEY, roomId);
    } catch (err) {
      logger.debug(`[MeetingMetrics] Failed to record joinToVideo for ${roomId}:`, err);
    }
  }

  /**
   * Record a throttled participant WebRTC metrics heartbeat (every 10-15s).
   */
  public static async recordParticipantHeartbeat(
    roomId: string,
    participantId: string,
    payload: ParticipantMetricsHeartbeat
  ): Promise<void> {
    if (!roomId || !participantId) return;
    const audioRttMs = parseFiniteNumber(payload.audioRttMs);
    const packetLossPct = parseFiniteNumber(payload.packetLossPct);
    const jitterMs = parseFiniteNumber(payload.jitterMs);
    const spatialLayer = normalizeSpatialLayer(payload.spatialLayer);
    const audioOnly = Boolean(payload.audioOnly);

    try {
      const pKey = participantsKey(roomId);
      const existingRaw = await redis.hget(pKey, participantId);
      const existing = existingRaw ? JSON.parse(existingRaw) : {};

      const nextSnapshot = {
        ...existing,
        audioRttMs: audioRttMs !== null && audioRttMs >= 0 && audioRttMs <= 30000 ? round2(audioRttMs) : (existing.audioRttMs ?? null),
        packetLossPct: packetLossPct !== null && packetLossPct >= 0 && packetLossPct <= 100 ? round2(packetLossPct) : (existing.packetLossPct ?? null),
        jitterMs: jitterMs !== null && jitterMs >= 0 && jitterMs <= 10000 ? round2(jitterMs) : (existing.jitterMs ?? null),
        spatialLayer: spatialLayer ?? existing.spatialLayer ?? null,
        audioOnly,
        updatedAt: new Date().toISOString(),
      };

      await redis.hset(pKey, participantId, JSON.stringify(nextSnapshot));
      await redis.expire(pKey, METRICS_TTL_SEC);

      const sKey = summaryKey(roomId);
      if (audioRttMs !== null && audioRttMs >= 0 && audioRttMs <= 30000) {
        const rKey = rttSamplesKey(roomId);
        await redis.lpush(rKey, String(round2(audioRttMs)));
        await redis.ltrim(rKey, 0, MAX_SAMPLES - 1);
        await redis.expire(rKey, METRICS_TTL_SEC);
      }

      if (packetLossPct !== null && packetLossPct >= 0 && packetLossPct <= 100) {
        await redis.hincrbyfloat(sKey, 'packetLossSum', packetLossPct);
        await redis.hincrby(sKey, 'packetLossCount', 1);
      }

      if (jitterMs !== null && jitterMs >= 0 && jitterMs <= 10000) {
        await redis.hincrbyfloat(sKey, 'jitterSum', jitterMs);
        await redis.hincrby(sKey, 'jitterCount', 1);
      }

      if (spatialLayer === 'high') {
        await redis.hincrby(sKey, 'simulcastHighSamples', 1);
      } else if (spatialLayer === 'medium') {
        await redis.hincrby(sKey, 'simulcastMediumSamples', 1);
      } else if (spatialLayer === 'low') {
        await redis.hincrby(sKey, 'simulcastLowSamples', 1);
      }

      await redis.hset(sKey, 'updatedAtMs', String(Date.now()));
      await redis.expire(sKey, METRICS_TTL_SEC);
      await redis.sadd(ACTIVE_ROOMS_SET_KEY, roomId);
    } catch (err) {
      logger.debug(`[MeetingMetrics] Failed to record heartbeat for ${roomId}:`, err);
    }
  }

  /**
   * Increment an event counter (ABR downgrade, audio-first fallback, reconnect).
   */
  public static async incrementEventCounter(
    roomId: string,
    event: 'abrDowngradeEvents' | 'audioFirstFallbackCount' | 'reconnectCount',
    delta = 1
  ): Promise<void> {
    if (!roomId || !Number.isFinite(delta) || delta === 0) return;
    try {
      const sKey = summaryKey(roomId);
      await redis.hincrby(sKey, event, Math.trunc(delta));
      await redis.hset(sKey, 'updatedAtMs', String(Date.now()));
      await redis.expire(sKey, METRICS_TTL_SEC);
    } catch (err) {
      logger.debug(`[MeetingMetrics] Failed to increment ${event} for ${roomId}:`, err);
    }
  }

  /**
   * Remove a participant's live metrics entry when they leave (keeps session aggregates intact).
   */
  public static async removeParticipant(roomId: string, participantId: string): Promise<void> {
    if (!roomId || !participantId) return;
    try {
      await redis.hdel(participantsKey(roomId), participantId);
    } catch {
      // ignore
    }
  }

  /**
   * Build live metrics payload from Redis + RoomTopologyRegistry.
   */
  public static async getLiveRoomMetrics(
    roomId: string,
    options: { includeParticipants?: boolean; apiMs?: ApiLatencySummary; roomMeta?: { name: string | null; ownerEmail: string | null } } = {}
  ): Promise<MeetingMetricsPayload | null> {
    if (!roomId) return null;

    try {
      const [summary, participantsHash, activeParticipantsRaw, joinRaw, rttRaw, externalIdRedis, topology] =
        await Promise.all([
          redis.hgetall(summaryKey(roomId)),
          redis.hgetall(participantsKey(roomId)),
          redis.get(`room:${roomId}:participants`),
          redis.lrange(joinSamplesKey(roomId), 0, MAX_SAMPLES - 1),
          redis.lrange(rttSamplesKey(roomId), 0, MAX_SAMPLES - 1),
          redis.get(`room:${roomId}:externalMeetingId`),
          RoomTopologyRegistry.getRoomTopology(roomId),
        ]);

      const activeParticipants: any[] = activeParticipantsRaw ? JSON.parse(activeParticipantsRaw) : [];
      const hasSummary = summary && Object.keys(summary).length > 0;

      if (!hasSummary && activeParticipants.length === 0) {
        return null;
      }

      const apiMs = options.apiMs ?? (await this.getApiLatencySummary());

      const joinValues = (joinRaw || []).map(Number).filter(Number.isFinite);
      const rttValues = (rttRaw || []).map(Number).filter(Number.isFinite);
      const joinStats = computeStats(joinValues);
      const rttStats = computeStats(rttValues);

      // Parse participant telemetry snapshots
      const participantSnapshots: NonNullable<MeetingMetricsPayload['participants']> = [];
      let liveHigh = 0;
      let liveMedium = 0;
      let liveLow = 0;
      let activeAudioOnlyParticipants = 0;

      for (const [participantId, raw] of Object.entries(participantsHash || {})) {
        try {
          const parsed = JSON.parse(String(raw));
          const layer = normalizeSpatialLayer(parsed.spatialLayer);
          if (layer === 'high') liveHigh++;
          else if (layer === 'medium') liveMedium++;
          else if (layer === 'low') liveLow++;
          if (parsed.audioOnly) activeAudioOnlyParticipants++;

          participantSnapshots.push({
            participantId,
            audioRttMs: parseFiniteNumber(parsed.audioRttMs),
            packetLossPct: parseFiniteNumber(parsed.packetLossPct),
            jitterMs: parseFiniteNumber(parsed.jitterMs),
            joinToVideoMs: parseFiniteNumber(parsed.joinToVideoMs),
            spatialLayer: layer,
            audioOnly: Boolean(parsed.audioOnly),
            updatedAt: parsed.updatedAt || new Date().toISOString(),
          });
        } catch {
          // ignore malformed participant snapshot
        }
      }

      // Also count audio-only participants from signaling state if higher
      const signalingAudioOnlyCount = activeParticipants.filter(
        (p) => p?.audioOnlyMode || p?.videoSuspendedReason === 'network'
      ).length;
      activeAudioOnlyParticipants = Math.max(activeAudioOnlyParticipants, signalingAudioOnlyCount);

      // Session-wide packet loss & jitter averages
      const lossSum = parseFiniteNumber(summary?.packetLossSum) ?? 0;
      const lossCount = parseInt(summary?.packetLossCount || '0', 10) || 0;
      const jitterSum = parseFiniteNumber(summary?.jitterSum) ?? 0;
      const jitterCount = parseInt(summary?.jitterCount || '0', 10) || 0;

      const avgPacketLossPct = lossCount > 0 ? round2(lossSum / lossCount) : null;
      const avgJitterMs = jitterCount > 0 ? round2(jitterSum / jitterCount) : null;

      // Simulcast percentages across session samples
      const highSamples = parseInt(summary?.simulcastHighSamples || '0', 10) || 0;
      const mediumSamples = parseInt(summary?.simulcastMediumSamples || '0', 10) || 0;
      const lowSamples = parseInt(summary?.simulcastLowSamples || '0', 10) || 0;
      const totalSimulcastSamples = highSamples + mediumSamples + lowSamples;

      const simulcastLayerPercentages = totalSimulcastSamples > 0
        ? {
            high: round2((highSamples / totalSimulcastSamples) * 100),
            medium: round2((mediumSamples / totalSimulcastSamples) * 100),
            low: round2((lowSamples / totalSimulcastSamples) * 100),
          }
        : { high: null, medium: null, low: null };

      // SFU topology stats
      let maxConsumersOnAnyRouter = parseInt(summary?.maxConsumersOnAnyRouter || '0', 10) || 0;
      let relayRouterCount = 0;
      let primaryRouter: string | null = null;
      let pipeTransportActive = summary?.pipeTransportActive === 'true';

      if (topology) {
        primaryRouter = topology.primaryRouterKey;
        relayRouterCount = topology.relayRouterKeys.length;
        if (relayRouterCount > 0) pipeTransportActive = true;
        for (const node of Object.values(topology.routers || {})) {
          const consumers = node?.capacity?.currentConsumerCount || 0;
          if (consumers > maxConsumersOnAnyRouter) {
            maxConsumersOnAnyRouter = consumers;
          }
        }
      }

      const currentParticipants = activeParticipants.length;
      const peakParticipants = Math.max(
        parseInt(summary?.peakParticipants || '0', 10) || 0,
        currentParticipants
      );

      const startedAtMs = parseInt(summary?.startedAtMs || '0', 10) || null;
      const updatedAtMs = parseInt(summary?.updatedAtMs || '0', 10) || Date.now();
      const durationSec = startedAtMs ? Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)) : null;

      const activeVideoPublishers = activeParticipants.filter((p) => p?.isCameraOn).length
        || (parseInt(summary?.activeVideoPublishers || '0', 10) || 0);
      const activeAudioPublishers = activeParticipants.filter((p) => p?.isMuted === false).length
        || (parseInt(summary?.activeAudioPublishers || '0', 10) || 0);

      const payload: MeetingMetricsPayload = {
        id: null,
        roomId,
        roomName: options.roomMeta?.name ?? null,
        ownerEmail: options.roomMeta?.ownerEmail ?? null,
        meetingInstanceId: summary?.meetingInstanceId || null,
        externalMeetingId: summary?.externalMeetingId || externalIdRedis || null,
        isLive: currentParticipants > 0,
        startedAt: startedAtMs ? new Date(startedAtMs).toISOString() : null,
        endedAt: null,
        durationSec,
        updatedAt: new Date(updatedAtMs).toISOString(),
        concurrency: {
          currentParticipants,
          peakParticipants,
          totalJoins: parseInt(summary?.totalJoins || '0', 10) || peakParticipants,
          activeVideoPublishers,
          activeAudioPublishers,
        },
        latency: {
          joinToVideoMs: {
            avg: joinStats.avg,
            p95: joinStats.p95,
            max: joinStats.max,
            sampleCount: joinStats.count,
          },
          audioRttMs: {
            avg: rttStats.avg,
            p95: rttStats.p95,
            max: rttStats.max,
          },
          apiMs,
        },
        networkAndMedia: {
          avgPacketLossPct,
          avgJitterMs,
          abrDowngradeEvents: parseInt(summary?.abrDowngradeEvents || '0', 10) || 0,
          audioFirstFallbackCount: parseInt(summary?.audioFirstFallbackCount || '0', 10) || 0,
          activeAudioOnlyParticipants,
          simulcastLayerDistribution: {
            high: liveHigh,
            medium: liveMedium,
            low: liveLow,
          },
          simulcastLayerPercentages,
          reconnectCount: parseInt(summary?.reconnectCount || '0', 10) || 0,
        },
        sfuCapacity: {
          primaryRouter,
          relayRouterCount,
          maxConsumersOnAnyRouter,
          pipeTransportActive,
        },
      };

      if (options.includeParticipants) {
        payload.participants = participantSnapshots;
      }

      return payload;
    } catch (err) {
      logger.warn(`[MeetingMetrics] Failed to read live metrics for ${roomId}:`, err);
      return null;
    }
  }

  /**
   * Deduplicated flush of live Redis metrics into PostgreSQL when a meeting ends.
   */
  public static async flushMeetingMetricsToDb(
    roomSlugOrId: string,
    options: {
      meetingInstanceId?: string | null;
      externalMeetingId?: string | null;
      startedAtMs?: number | null;
      endedAtMs?: number;
    } = {}
  ): Promise<any | null> {
    if (!roomSlugOrId) return null;

    const lockKey = `room:${roomSlugOrId}:metrics_flush_lock`;
    let lockAcquired = true;
    try {
      const lockRes = await redis.set(lockKey, `${process.pid}:${Date.now()}`, 'PX', 60000, 'NX');
      lockAcquired = lockRes === 'OK';
    } catch {
      lockAcquired = true;
    }

    if (!lockAcquired) {
      logger.info(`[MeetingMetrics] Skipping duplicate metrics flush for room ${roomSlugOrId}`);
      return null;
    }

    try {
      const summary = await redis.hgetall(summaryKey(roomSlugOrId));
      const live = await this.getLiveRoomMetrics(roomSlugOrId);
      if (!live && (!summary || Object.keys(summary).length === 0)) {
        await redis.srem(ACTIVE_ROOMS_SET_KEY, roomSlugOrId);
        return null;
      }

      const roomRecord = await db.room.findFirst({
        where: { OR: [{ slug: roomSlugOrId }, { id: roomSlugOrId }] },
        select: { id: true, slug: true },
      });
      if (!roomRecord) {
        logger.warn(`[MeetingMetrics] Room not found during flush: ${roomSlugOrId}`);
        await redis.srem(ACTIVE_ROOMS_SET_KEY, roomSlugOrId);
        return null;
      }

      const meetingInstanceId = options.meetingInstanceId || live?.meetingInstanceId || summary?.meetingInstanceId || null;
      const externalMeetingId = options.externalMeetingId || live?.externalMeetingId || summary?.externalMeetingId || null;

      const startedAtMs =
        options.startedAtMs ||
        (live?.startedAt ? new Date(live.startedAt).getTime() : null) ||
        (parseInt(summary?.startedAtMs || '0', 10) || null);
      const endedAtMs = options.endedAtMs ?? Date.now();
      const durationSec = startedAtMs ? Math.max(0, Math.floor((endedAtMs - startedAtMs) / 1000)) : null;

      const data = {
        roomId: roomRecord.id,
        meetingInstanceId,
        externalMeetingId,
        startedAt: startedAtMs ? new Date(startedAtMs) : null,
        endedAt: new Date(endedAtMs),
        durationSec,
        peakParticipants: live?.concurrency.peakParticipants ?? 0,
        totalJoins: live?.concurrency.totalJoins ?? 0,
        activeVideoPublishersMax: parseInt(summary?.activeVideoPublishersMax || '0', 10) || live?.concurrency.activeVideoPublishers || 0,
        activeAudioPublishersMax: parseInt(summary?.activeAudioPublishersMax || '0', 10) || live?.concurrency.activeAudioPublishers || 0,
        avgJoinToVideoMs: live?.latency.joinToVideoMs.avg ?? null,
        p95JoinToVideoMs: live?.latency.joinToVideoMs.p95 ?? null,
        maxJoinToVideoMs: live?.latency.joinToVideoMs.max ?? null,
        joinSampleCount: live?.latency.joinToVideoMs.sampleCount ?? 0,
        avgAudioRttMs: live?.latency.audioRttMs.avg ?? null,
        p95AudioRttMs: live?.latency.audioRttMs.p95 ?? null,
        maxAudioRttMs: live?.latency.audioRttMs.max ?? null,
        avgPacketLossPct: live?.networkAndMedia.avgPacketLossPct ?? null,
        avgJitterMs: live?.networkAndMedia.avgJitterMs ?? null,
        abrDowngradeEvents: live?.networkAndMedia.abrDowngradeEvents ?? 0,
        audioFirstFallbackCount: live?.networkAndMedia.audioFirstFallbackCount ?? 0,
        reconnectCount: live?.networkAndMedia.reconnectCount ?? 0,
        simulcastHighPct: live?.networkAndMedia.simulcastLayerPercentages.high ?? null,
        simulcastMediumPct: live?.networkAndMedia.simulcastLayerPercentages.medium ?? null,
        simulcastLowPct: live?.networkAndMedia.simulcastLayerPercentages.low ?? null,
        relayRouterCount: live?.sfuCapacity.relayRouterCount ?? 0,
        maxRouterConsumers: live?.sfuCapacity.maxConsumersOnAnyRouter ?? 0,
        pipeTransportUsed: live?.sfuCapacity.pipeTransportActive ?? false,
      };

      let saved;
      if (meetingInstanceId) {
        saved = await db.meetingMetrics.upsert({
          where: { meetingInstanceId },
          create: data,
          update: data,
        });
      } else {
        saved = await db.meetingMetrics.create({ data });
      }

      // Clean up ephemeral live metrics keys
      await Promise.all([
        redis.del(summaryKey(roomSlugOrId)),
        redis.del(participantsKey(roomSlugOrId)),
        redis.del(joinSamplesKey(roomSlugOrId)),
        redis.del(rttSamplesKey(roomSlugOrId)),
        redis.srem(ACTIVE_ROOMS_SET_KEY, roomSlugOrId),
      ]);

      logger.info(`[MeetingMetrics] Persisted metrics snapshot ${saved.id} for room ${roomSlugOrId}`);
      return saved;
    } catch (err) {
      logger.error(`[MeetingMetrics] Failed to flush metrics for room ${roomSlugOrId}:`, err);
      return null;
    }
  }

  /**
   * Format a persisted Prisma MeetingMetrics record into the API response shape.
   */
  public static formatPersistedRecord(
    record: any,
    apiMs: ApiLatencySummary = { authP50: null, authP95: null, meetingCreateP50: null, meetingCreateP95: null }
  ): MeetingMetricsPayload {
    return {
      id: record.id,
      roomId: record.room?.slug ?? record.roomId,
      roomName: record.room?.name ?? null,
      ownerEmail: record.room?.owner?.email ?? null,
      meetingInstanceId: record.meetingInstanceId ?? null,
      externalMeetingId: record.externalMeetingId ?? null,
      isLive: false,
      startedAt: record.startedAt ? new Date(record.startedAt).toISOString() : null,
      endedAt: record.endedAt ? new Date(record.endedAt).toISOString() : null,
      durationSec: record.durationSec ?? null,
      updatedAt: (record.updatedAt || record.createdAt || new Date()).toISOString(),
      concurrency: {
        currentParticipants: 0,
        peakParticipants: record.peakParticipants ?? 0,
        totalJoins: record.totalJoins ?? 0,
        activeVideoPublishers: record.activeVideoPublishersMax ?? 0,
        activeAudioPublishers: record.activeAudioPublishersMax ?? 0,
      },
      latency: {
        joinToVideoMs: {
          avg: record.avgJoinToVideoMs ?? null,
          p95: record.p95JoinToVideoMs ?? null,
          max: record.maxJoinToVideoMs ?? null,
          sampleCount: record.joinSampleCount ?? 0,
        },
        audioRttMs: {
          avg: record.avgAudioRttMs ?? null,
          p95: record.p95AudioRttMs ?? null,
          max: record.maxAudioRttMs ?? null,
        },
        apiMs,
      },
      networkAndMedia: {
        avgPacketLossPct: record.avgPacketLossPct ?? null,
        avgJitterMs: record.avgJitterMs ?? null,
        abrDowngradeEvents: record.abrDowngradeEvents ?? 0,
        audioFirstFallbackCount: record.audioFirstFallbackCount ?? 0,
        activeAudioOnlyParticipants: 0,
        simulcastLayerDistribution: { high: 0, medium: 0, low: 0 },
        simulcastLayerPercentages: {
          high: record.simulcastHighPct ?? null,
          medium: record.simulcastMediumPct ?? null,
          low: record.simulcastLowPct ?? null,
        },
        reconnectCount: record.reconnectCount ?? 0,
      },
      sfuCapacity: {
        primaryRouter: null,
        relayRouterCount: record.relayRouterCount ?? 0,
        maxConsumersOnAnyRouter: record.maxRouterConsumers ?? 0,
        pipeTransportActive: Boolean(record.pipeTransportUsed),
      },
    };
  }

  /**
   * Fetch live or latest persisted metrics for a room (optionally filtered by instance/external ID).
   */
  public static async getRoomMetrics(
    roomIdentifier: string,
    options: {
      meetingInstanceId?: string;
      externalMeetingId?: string;
      includeParticipants?: boolean;
    } = {}
  ): Promise<MeetingMetricsPayload | null> {
    const room = await db.room.findFirst({
      where: { OR: [{ slug: roomIdentifier }, { id: roomIdentifier }] },
      select: {
        id: true,
        slug: true,
        name: true,
        owner: { select: { email: true } },
      },
    });

    const slug = room?.slug ?? roomIdentifier;
    const apiMs = await this.getApiLatencySummary();

    // Check live metrics first
    const live = await this.getLiveRoomMetrics(slug, {
      includeParticipants: options.includeParticipants,
      apiMs,
      roomMeta: room ? { name: room.name, ownerEmail: room.owner?.email ?? null } : undefined,
    });

    const matchesFilter = (m: { meetingInstanceId: string | null; externalMeetingId: string | null }) => {
      if (options.meetingInstanceId && m.meetingInstanceId !== options.meetingInstanceId) return false;
      if (options.externalMeetingId && m.externalMeetingId !== options.externalMeetingId) return false;
      return true;
    };

    if (live && live.isLive && matchesFilter(live)) {
      return live;
    }

    // Fall back to persisted historical record
    const where: any = {};
    if (room) {
      where.roomId = room.id;
    }
    if (options.meetingInstanceId) {
      where.meetingInstanceId = options.meetingInstanceId;
    }
    if (options.externalMeetingId) {
      where.externalMeetingId = options.externalMeetingId;
    }

    if (Object.keys(where).length === 0) {
      return live;
    }

    const persisted = await db.meetingMetrics.findFirst({
      where,
      include: METRICS_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });

    if (persisted) {
      return this.formatPersistedRecord(persisted, apiMs);
    }

    // If no persisted record exists yet, return live Redis metrics if available (e.g., recently ended before flush)
    if (live && matchesFilter(live)) {
      return live;
    }

    return null;
  }

  /**
   * Fetch paginated historical metrics sessions for a room.
   */
  public static async getRoomMetricsHistory(
    roomIdentifier: string,
    options: {
      externalMeetingId?: string;
      from?: Date;
      to?: Date;
      limit?: number;
      offset?: number;
    } = {}
  ): Promise<{ total: number; items: MeetingMetricsPayload[] } | null> {
    const room = await db.room.findFirst({
      where: { OR: [{ slug: roomIdentifier }, { id: roomIdentifier }] },
      select: { id: true, slug: true },
    });
    if (!room) return null;

    const where: any = { roomId: room.id };
    if (options.externalMeetingId) where.externalMeetingId = options.externalMeetingId;
    if (options.from || options.to) {
      where.createdAt = {};
      if (options.from) where.createdAt.gte = options.from;
      if (options.to) where.createdAt.lte = options.to;
    }

    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const offset = Math.max(options.offset ?? 0, 0);

    const [total, records, apiMs] = await Promise.all([
      db.meetingMetrics.count({ where }),
      db.meetingMetrics.findMany({
        where,
        include: METRICS_INCLUDE,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      this.getApiLatencySummary(),
    ]);

    return {
      total,
      items: records.map((r) => this.formatPersistedRecord(r, apiMs)),
    };
  }

  /**
   * Global cross-meeting average report combining persisted Postgres sessions
   * and (optionally) currently live Redis sessions.
   */
  public static async getGlobalMetricsReport(
    options: {
      from?: Date;
      to?: Date;
      ownerEmail?: string;
      includeLive?: boolean;
    } = {}
  ): Promise<GlobalMetricsReport> {
    const includeLive = options.includeLive ?? true;
    const where: any = {};

    if (options.from || options.to) {
      where.createdAt = {};
      if (options.from) where.createdAt.gte = options.from;
      if (options.to) where.createdAt.lte = options.to;
    }
    if (options.ownerEmail) {
      where.room = {
        owner: {
          email: options.ownerEmail.trim().toLowerCase(),
        },
      };
    }

    const [historicalRecords, apiMs] = await Promise.all([
      db.meetingMetrics.findMany({
        where,
        include: METRICS_INCLUDE,
      }),
      this.getApiLatencySummary(),
    ]);

    const liveSessions: MeetingMetricsPayload[] = [];
    if (includeLive) {
      try {
        const activeSlugs = await redis.smembers(ACTIVE_ROOMS_SET_KEY);
        if (activeSlugs && activeSlugs.length > 0) {
          const rooms = await db.room.findMany({
            where: { slug: { in: activeSlugs } },
            select: { slug: true, name: true, owner: { select: { email: true } } },
          });
          const roomMap = new Map(rooms.map((r) => [r.slug, r]));

          for (const slug of activeSlugs) {
            const roomMeta = roomMap.get(slug);
            if (options.ownerEmail) {
              const ownerMail = roomMeta?.owner?.email?.toLowerCase();
              if (ownerMail !== options.ownerEmail.trim().toLowerCase()) continue;
            }
            const live = await this.getLiveRoomMetrics(slug, {
              apiMs,
              roomMeta: roomMeta ? { name: roomMeta.name, ownerEmail: roomMeta.owner?.email ?? null } : undefined,
            });
            if (!live || !live.isLive) continue;
            if (options.from && live.startedAt && new Date(live.startedAt) < options.from) continue;
            if (options.to && live.startedAt && new Date(live.startedAt) > options.to) continue;
            liveSessions.push(live);
          }
        }
      } catch (err) {
        logger.warn('[MeetingMetrics] Failed to load live rooms for global report:', err);
      }
    }

    // Normalize both historical and live sessions into a uniform list for accurate cross-meeting aggregation
    const allSessions = [
      ...historicalRecords.map((r) => this.formatPersistedRecord(r, apiMs)),
      ...liveSessions,
    ];

    const totalMeetings = allSessions.length;
    const peakList = allSessions.map((s) => s.concurrency.peakParticipants);
    const totalJoins = allSessions.reduce((acc, s) => acc + s.concurrency.totalJoins, 0);
    const durationList = allSessions
      .map((s) => s.durationSec)
      .filter((d): d is number => typeof d === 'number' && Number.isFinite(d));
    const totalDurationSec = durationList.reduce((acc, d) => acc + d, 0);

    const joinAvgValues = allSessions.map((s) => s.latency.joinToVideoMs.avg);
    const joinP95Values = allSessions
      .map((s) => s.latency.joinToVideoMs.p95)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const joinMaxValues = allSessions
      .map((s) => s.latency.joinToVideoMs.max)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

    const rttAvgValues = allSessions.map((s) => s.latency.audioRttMs.avg);
    const rttP95Values = allSessions
      .map((s) => s.latency.audioRttMs.p95)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const rttMaxValues = allSessions
      .map((s) => s.latency.audioRttMs.max)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

    const totalAbrDowngradeEvents = allSessions.reduce((acc, s) => acc + s.networkAndMedia.abrDowngradeEvents, 0);
    const totalAudioFirstFallbacks = allSessions.reduce((acc, s) => acc + s.networkAndMedia.audioFirstFallbackCount, 0);
    const totalReconnects = allSessions.reduce((acc, s) => acc + s.networkAndMedia.reconnectCount, 0);

    const routerConsumers = allSessions.map((s) => s.sfuCapacity.maxConsumersOnAnyRouter);
    const meetingsUsingPipeTransport = allSessions.filter((s) => s.sfuCapacity.pipeTransportActive).length;

    return {
      generatedAt: new Date().toISOString(),
      filters: {
        from: options.from ? options.from.toISOString() : null,
        to: options.to ? options.to.toISOString() : null,
        ownerEmail: options.ownerEmail ?? null,
        includeLive,
      },
      volumeAndConcurrency: {
        totalMeetings,
        historicalMeetingsCount: historicalRecords.length,
        liveMeetingsCount: liveSessions.length,
        avgPeakParticipants: totalMeetings > 0 ? round2(peakList.reduce((a, b) => a + b, 0) / totalMeetings) : null,
        maxPeakParticipants: peakList.length > 0 ? Math.max(...peakList) : 0,
        totalJoins,
        avgJoinsPerMeeting: totalMeetings > 0 ? round2(totalJoins / totalMeetings) : null,
        avgMeetingDurationSec: durationList.length > 0 ? round2(totalDurationSec / durationList.length) : null,
        totalMeetingHours: round2(totalDurationSec / 3600) ?? 0,
      },
      latency: {
        avgJoinToVideoMs: averageNonNull(joinAvgValues),
        p95JoinToVideoMs: computePercentile(joinP95Values, 95),
        maxJoinToVideoMs: joinMaxValues.length > 0 ? round2(Math.max(...joinMaxValues)) : null,
        avgAudioRttMs: averageNonNull(rttAvgValues),
        p95AudioRttMs: computePercentile(rttP95Values, 95),
        maxAudioRttMs: rttMaxValues.length > 0 ? round2(Math.max(...rttMaxValues)) : null,
        apiMs,
      },
      networkAndMedia: {
        avgPacketLossPct: averageNonNull(allSessions.map((s) => s.networkAndMedia.avgPacketLossPct)),
        avgJitterMs: averageNonNull(allSessions.map((s) => s.networkAndMedia.avgJitterMs)),
        totalAbrDowngradeEvents,
        avgAbrDowngradesPerMeeting: totalMeetings > 0 ? round2(totalAbrDowngradeEvents / totalMeetings) : null,
        totalAudioFirstFallbacks,
        avgAudioFirstFallbacksPerMeeting: totalMeetings > 0 ? round2(totalAudioFirstFallbacks / totalMeetings) : null,
        totalReconnects,
        avgReconnectsPerMeeting: totalMeetings > 0 ? round2(totalReconnects / totalMeetings) : null,
        simulcastLayerPercentages: {
          high: averageNonNull(allSessions.map((s) => s.networkAndMedia.simulcastLayerPercentages.high)),
          medium: averageNonNull(allSessions.map((s) => s.networkAndMedia.simulcastLayerPercentages.medium)),
          low: averageNonNull(allSessions.map((s) => s.networkAndMedia.simulcastLayerPercentages.low)),
        },
      },
      sfuCapacity: {
        avgMaxRouterConsumers: totalMeetings > 0 ? round2(routerConsumers.reduce((a, b) => a + b, 0) / totalMeetings) : null,
        peakRouterConsumers: routerConsumers.length > 0 ? Math.max(...routerConsumers) : 0,
        meetingsUsingPipeTransport,
      },
    };
  }
}
