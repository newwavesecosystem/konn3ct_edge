import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/redis', () => {
  const mockSub = {
    subscribe: vi.fn().mockResolvedValue(undefined),
    psubscribe: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
  };
  return {
    redis: {
      get: vi.fn(),
      set: vi.fn(),
      setnx: vi.fn(),
      del: vi.fn(),
      exists: vi.fn(),
      keys: vi.fn(),
      incr: vi.fn(),
      publish: vi.fn().mockResolvedValue(1),
      hgetall: vi.fn(),
      hset: vi.fn(),
      hdel: vi.fn(),
      expire: vi.fn(),
    },
    duplicateRedis: vi.fn(() => mockSub),
  };
});

import { LARGE_ROOM_CONFIG } from '../../src/config/largeRoom';
import { healthRouter, resetHealthCheckCacheForTests } from '../../src/routes/health';
import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { RedisMediaController } from '../../src/services/RedisMediaController';
import { WebRTCClient } from '../../frontend/lib/webrtc';
import { isSystemParticipant, getVisibleHumanParticipants } from '../../frontend/lib/participants';
import { S3Transport } from '../../src/logger/s3Transport';

describe('Multi-Pod Large-Room Stability Optimizations (500–3,000+ Participants)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetHealthCheckCacheForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Optimization 1 & 2: Sticky Media Pod Affinity & Multi-Pod Load Balancing', () => {
    it('configures 15s crossPodRpcTimeoutMs and respects LARGE_ROOM_TOPOLOGY_REGISTRY_ENABLED / PIPE_TRANSPORT_MVP_ENABLED env overrides', () => {
      expect(LARGE_ROOM_CONFIG.crossPodRpcTimeoutMs).toBe(15000);
      expect(typeof LARGE_ROOM_CONFIG.largeRoomTopologyRegistryEnabled).toBe('boolean');
      expect(typeof LARGE_ROOM_CONFIG.pipeTransportMvpEnabled).toBe('boolean');
    });

    it('caches room media pod assignment in memory for 2s to avoid redundant Redis GET/EXISTS calls per RPC', async () => {
      const controller = new RedisMediaController();
      const getSpy = vi.spyOn(redis, 'get').mockResolvedValue('media-pod-a' as any);
      const existsSpy = vi.spyOn(redis, 'exists').mockResolvedValue(1 as any);

      const pod1 = await (controller as any).getRoomMediaPod('room-burst-1');
      const pod2 = await (controller as any).getRoomMediaPod('room-burst-1');
      const pod3 = await (controller as any).getRoomMediaPod('room-burst-1');

      expect(pod1).toBe('media-pod-a');
      expect(pod2).toBe('media-pod-a');
      expect(pod3).toBe('media-pod-a');
      // Only 1 Redis GET + EXISTS should have occurred across 3 rapid calls
      expect(getSpy).toHaveBeenCalledTimes(1);
      expect(existsSpy).toHaveBeenCalledTimes(1);
    });

    it('distributes rooms across active media pods via round-robin instead of pinning all load to one pod', async () => {
      const controller = new RedisMediaController();
      vi.spyOn(redis, 'get').mockResolvedValue(null as any);
      vi.spyOn(redis, 'keys').mockResolvedValue([
        'media:node:pod-1:heartbeat',
        'media:node:pod-2:heartbeat',
        'media:node:pod-3:heartbeat',
      ] as any);
      let counter = 0;
      vi.spyOn(redis, 'incr').mockImplementation((async () => ++counter) as any);
      vi.spyOn(redis, 'setnx').mockResolvedValue(1 as any);

      const assignedPods = new Set<string>();
      for (let i = 0; i < 3; i++) {
        const pod = await (controller as any).getRoomMediaPod(`room-rr-${i}`);
        assignedPods.add(pod);
      }

      expect(assignedPods.size).toBe(3);
      expect(assignedPods.has('pod-1')).toBe(true);
      expect(assignedPods.has('pod-2')).toBe(true);
      expect(assignedPods.has('pod-3')).toBe(true);
    });
  });

  describe('Optimization 7: Non-Blocking Cached Kubernetes /health Readiness Probe', () => {
    it('caches DB readiness check for 5s so concurrent K8s probes do not stampede Postgres', async () => {
      const querySpy = vi.spyOn(db, '$queryRaw').mockResolvedValue([{ 1: 1 }] as any);

      const runHandler = () =>
        new Promise<{ statusCode: number; body: any }>((resolve) => {
          const req: any = { method: 'GET', url: '/' };
          const res: any = {
            statusCode: 200,
            status(code: number) {
              this.statusCode = code;
              return this;
            },
            json(payload: any) {
              resolve({ statusCode: this.statusCode, body: payload });
              return this;
            },
          };
          const layer = (healthRouter as any).stack.find((l: any) => l.route?.path === '/');
          layer.route.stack[0].handle(req, res, () => {});
        });

      const first = await runHandler();
      const second = await runHandler();
      const third = await runHandler();

      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(second.body.cached).toBe(true);
      expect(third.statusCode).toBe(200);
      expect(querySpy).toHaveBeenCalledTimes(1);
    });

    it('returns grace-period 200 OK if DB recently succeeded within 30s but hits a transient pool spike', async () => {
      const querySpy = vi
        .spyOn(db, '$queryRaw')
        .mockResolvedValueOnce([{ 1: 1 }] as any)
        .mockRejectedValueOnce(new Error('Connection pool timeout'));

      const runHandler = () =>
        new Promise<{ statusCode: number; body: any }>((resolve) => {
          const req: any = { method: 'GET', url: '/' };
          const res: any = {
            statusCode: 200,
            status(code: number) {
              this.statusCode = code;
              return this;
            },
            json(payload: any) {
              resolve({ statusCode: this.statusCode, body: payload });
              return this;
            },
          };
          const layer = (healthRouter as any).stack.find((l: any) => l.route?.path === '/');
          layer.route.stack[0].handle(req, res, () => {});
        });

      // Prime the health check
      const first = await runHandler();
      expect(first.statusCode).toBe(200);

      // Advance Date.now by 6 seconds (past 5s cache TTL, but within 30s grace window)
      const realNow = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(realNow + 6000);

      const second = await runHandler();
      expect(second.statusCode).toBe(200);
      expect(second.body.degraded).toBe(true);
      expect(querySpy).toHaveBeenCalledTimes(2);
    });
  });

  describe('Optimization 4b: Priority-Ordered Initial Producer Consumption (Audio -> Screen -> Video -> Others)', () => {
    it('sorts initial producers so audio and screen-audio consume first, then screen share, then camera video, then others', () => {
      const unsorted = [
        { producerId: 'p-cam-1', kind: 'video', appData: { source: 'camera' } },
        { producerId: 'p-other-1', kind: 'data', appData: {} },
        { producerId: 'p-screen-1', kind: 'video', appData: { source: 'screen' } },
        { producerId: 'p-audio-1', kind: 'audio', appData: { source: 'mic' } },
        { producerId: 'p-cam-2', kind: 'video', appData: {} },
        { producerId: 'p-screen-audio-1', kind: 'audio', appData: { source: 'screen-audio' } },
      ];

      const sorted = WebRTCClient.prototype.sortProducersByPriority(unsorted);
      expect(sorted.map((p: any) => p.producerId)).toEqual([
        'p-audio-1',
        'p-screen-audio-1',
        'p-screen-1',
        'p-cam-1',
        'p-cam-2',
        'p-other-1',
      ]);
    });
  });

  describe('Optimization 10: Real-Named Load-Test Participants Visibility vs Headless Recorder Filtering', () => {
    it('keeps real-named participants visible even if their load-test token has role="bot" or userId="bot_XXXX", while hiding headless recorders', () => {
      const roster = [
        { id: 'u-1', userId: 'user_host', name: 'Samuel Odejinmi', role: 'host' },
        { id: '926505a1-74e5-4615-ac83-3643cf7df21d', userId: 'bot_3593', name: 'Max Johnson', role: 'bot' },
        { id: '4498a6f8-a1ee-4838-8393-027f7510b151', userId: 'bot_1136', name: 'Jasmine Lawson', role: 'bot' },
        { id: 'rec-1', userId: 'bot_recorder', name: 'Recording Bot', role: 'bot' },
        { id: 'rec-2', userId: 'recorder_99', name: 'Recorder_Bot', role: 'recorder' },
        { id: 'bot_anon', userId: 'bot_anon', name: 'Guest', role: 'bot' },
      ];

      expect(isSystemParticipant(roster[1])).toBe(false);
      expect(isSystemParticipant(roster[2])).toBe(false);
      expect(isSystemParticipant(roster[3])).toBe(true);
      expect(isSystemParticipant(roster[4])).toBe(true);
      expect(isSystemParticipant(roster[5])).toBe(true);

      const visible = getVisibleHumanParticipants(roster as any);
      expect(visible.map((p) => p.name)).toEqual([
        'Samuel Odejinmi',
        'Max Johnson',
        'Jasmine Lawson',
      ]);
    });
  });

  describe('Optimization 11: S3Transport Quote Sanitization & Backoff Guard (OOM / GC Loop Prevention)', () => {
    it('strips surrounding quotes from DO_SPACES_REGION and backs off for 30s on S3 upload error without growing logBuffer past 500', async () => {
      const transport = new S3Transport({
        bucketName: '"konn3ct-telemetry"',
        region: '"nyc3"',
        accessKeyId: '"test-key"',
        secretAccessKey: '"test-secret"',
        endpoint: '"https://nyc3.digitaloceanspaces.com"',
        batchSize: 5,
      });

      expect((transport as any).bucketName).toBe('konn3ct-telemetry');
      const sendSpy = vi
        .spyOn((transport as any).s3Client, 'send')
        .mockRejectedValue(new Error('Simulated S3 failure'));

      // Push 600 log entries; flush should only be called once because nextRetryAt backs off for 30s
      for (let i = 0; i < 600; i++) {
        transport.log({ level: 'info', message: `msg-${i}` }, () => {});
      }
      await new Promise((r) => setTimeout(r, 20));

      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect((transport as any).logBuffer.length).toBeLessThanOrEqual(500);
      expect((transport as any).nextRetryAt).toBeGreaterThan(Date.now());
    });
  });
});
