import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/redis', () => {
  const mockSub = {
    subscribe: vi.fn().mockResolvedValue(undefined),
    psubscribe: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
  };
  return {
    redis: {
      on: vi.fn(),
      get: vi.fn(),
      set: vi.fn(),
      setnx: vi.fn(),
      del: vi.fn(),
      exists: vi.fn(),
      keys: vi.fn(),
      incr: vi.fn(),
      publish: vi.fn().mockResolvedValue(1),
      hgetall: vi.fn(),
      hget: vi.fn(),
      hset: vi.fn(),
      hdel: vi.fn(),
      hlen: vi.fn(),
      expire: vi.fn(),
      pipeline: vi.fn(() => ({
        hset: vi.fn().mockReturnThis(),
        expire: vi.fn().mockReturnThis(),
        exec: vi.fn().mockResolvedValue([]),
      })),
    },
    duplicateRedis: vi.fn((c: any) => {
      if (c && typeof c.duplicate === 'function') {
        const dup = c.duplicate();
        if (dup && typeof dup.on === 'function') {
          dup.on('error', () => {});
        }
        return dup;
      }
      return mockSub;
    }),
  };
});

import { redis } from '../../src/redis';
import {
  getActiveRoomParticipants,
  invalidateActiveRoomParticipantsCache,
  isRoomGloballyEmpty,
  broadcastToRoom,
  computeEffectivePodCpuLoad,
} from '../../src/signaling/server';

describe('High-Scale Redis Resilience & O(N^2) Storm Prevention (10k Readiness)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateActiveRoomParticipantsCache('room-large-1');
    invalidateActiveRoomParticipantsCache('room-redis-err');
    invalidateActiveRoomParticipantsCache('room-empty-1');
    invalidateActiveRoomParticipantsCache('room-stampede-1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses O(1) HLEN in isRoomGloballyEmpty and skips HGETALL when > 5 participants remain', async () => {
    const hlenSpy = vi.spyOn(redis as any, 'hlen').mockResolvedValue(2100);
    const hgetallSpy = vi.spyOn(redis, 'hgetall');

    const empty = await isRoomGloballyEmpty('room-large-1');

    expect(empty).toBe(false);
    expect(hlenSpy).toHaveBeenCalledWith('room:room-large-1:participants');
    expect(hgetallSpy).not.toHaveBeenCalled();
  });

  it('never declares a room empty when Redis throws a transient connection error', async () => {
    vi.spyOn(redis as any, 'hlen').mockRejectedValue(new Error('Command aborted due to connection close'));
    const hgetallSpy = vi.spyOn(redis, 'hgetall');

    const empty = await isRoomGloballyEmpty('room-redis-err');

    expect(empty).toBe(false);
    expect(hgetallSpy).not.toHaveBeenCalled();
  });

  it('never declares a room empty when HLEN returns 0 but HGETALL throws during Redis disconnect', async () => {
    vi.spyOn(redis as any, 'hlen').mockResolvedValue(0);
    vi.spyOn(redis, 'get').mockResolvedValue('inst-1');
    vi.spyOn(redis, 'hgetall').mockRejectedValue(new Error('Command aborted due to connection close'));

    const empty = await isRoomGloballyEmpty('room-redis-err');

    expect(empty).toBe(false);
  });

  it('returns true from isRoomGloballyEmpty when HLEN is 0 and Redis confirms no active humans', async () => {
    vi.spyOn(redis as any, 'hlen').mockResolvedValue(0);
    vi.spyOn(redis, 'get').mockResolvedValue('inst-empty');
    vi.spyOn(redis, 'hgetall').mockResolvedValue({});

    const empty = await isRoomGloballyEmpty('room-empty-1');

    expect(empty).toBe(true);
  });

  it('coalesces concurrent getActiveRoomParticipants calls (single-flight) to prevent HGETALL cache stampedes', async () => {
    vi.spyOn(redis, 'get').mockResolvedValue('inst-stampede');
    const hgetallSpy = vi.spyOn(redis, 'hgetall').mockImplementation(async (key: string) => {
      await new Promise((r) => setTimeout(r, 15));
      if (key.endsWith(':participants')) {
        return {
          p1: JSON.stringify({
            userId: 'u1',
            participantId: 'p1',
            name: 'Alice',
            role: 'attendee',
            isMobile: false,
            isMuted: true,
            syncedAt: Date.now(),
          }),
        };
      }
      return {};
    });

    const results = await Promise.all(
      Array.from({ length: 10 }, () => getActiveRoomParticipants('room-stampede-1'))
    );

    expect(results).toHaveLength(10);
    results.forEach((r) => expect(r).toHaveLength(1));
    // 10 concurrent callers should trigger only 1 batch of 3 HGETALLs (participants, sessions, admissions), not 30
    expect(hgetallSpy).toHaveBeenCalledTimes(3);
  });

  it('does not produce an unhandled rejection when broadcastToRoom fails to publish to Redis', async () => {
    vi.spyOn(redis, 'publish').mockRejectedValue(new Error('Command aborted due to connection close'));

    expect(() => broadcastToRoom('room-large-1', { type: 'test' })).not.toThrow();
    await new Promise((r) => setTimeout(r, 10));
  });

  it('caps pod CPU load at 85% when event loop lag is healthy (<250ms), and reports >90% only when both CPU and lag are high', () => {
    // Normal load: 1000ms CPU over 5000ms wall time = 20%
    expect(computeEffectivePodCpuLoad({ user: 800_000, system: 200_000 }, 5000, 10)).toBeCloseTo(20, 1);

    // Busy pod (96% CPU) with healthy event loop (loopLagMs = 40ms) -> capped at 85% so /api/join does not 503
    expect(computeEffectivePodCpuLoad({ user: 4_000_000, system: 800_000 }, 5000, 40)).toBe(85);

    // Genuinely overloaded pod (96% CPU) with lagging event loop (loopLagMs = 400ms) -> reports 96%
    expect(computeEffectivePodCpuLoad({ user: 4_000_000, system: 800_000 }, 5000, 400)).toBeCloseTo(96, 1);
  });
});
