import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/db', () => ({
  db: {
    recording: {
      count: vi.fn(),
    },
  },
}));

vi.mock('../../src/redis', () => ({
  redis: {
    llen: vi.fn(),
    hgetall: vi.fn(),
  },
}));

vi.mock('../../src/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { db } from '../../src/db';
import { redis } from '../../src/redis';
import { checkRecordingAdmission } from '../../src/services/recordingAdmission';

describe('STD-RTC v1.2 Recording Concurrency Admission Control', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.MAX_CLUSTER_CONCURRENT_RECORDINGS;
    delete process.env.MAX_RECORDER_QUEUE_DEPTH;
  });

  it('admits a new recording when active recordings and queue are below cap', async () => {
    (db.recording.count as any).mockResolvedValue(1);
    (redis.llen as any).mockResolvedValue(0);
    (redis.hgetall as any).mockResolvedValue({
      'worker-1': JSON.stringify({
        activeBrowsers: 1,
        maxBrowsers: 2,
        memoryPct: 45,
        updatedAt: Date.now(),
      }),
    });

    const result = await checkRecordingAdmission();
    expect(result.admitted).toBe(true);
    expect(result.availableSlots).toBe(1);
  });

  it('rejects when active recordings reach cluster/worker capacity', async () => {
    (db.recording.count as any).mockResolvedValue(2);
    (redis.llen as any).mockResolvedValue(0);
    (redis.hgetall as any).mockResolvedValue({
      'worker-1': JSON.stringify({
        activeBrowsers: 2,
        maxBrowsers: 2,
        memoryPct: 60,
        updatedAt: Date.now(),
      }),
    });

    const result = await checkRecordingAdmission();
    expect(result.admitted).toBe(false);
    expect(result.reason).toContain('concurrency limit reached');
  });

  it('rejects when all live recorder workers report high memory pressure', async () => {
    (db.recording.count as any).mockResolvedValue(1);
    (redis.llen as any).mockResolvedValue(0);
    (redis.hgetall as any).mockResolvedValue({
      'worker-1': JSON.stringify({
        activeBrowsers: 1,
        maxBrowsers: 2,
        memoryPct: 86,
        updatedAt: Date.now(),
      }),
    });

    const result = await checkRecordingAdmission();
    expect(result.admitted).toBe(false);
    expect(result.reason).toContain('memory pressure');
  });

  it('rejects when recorder queue depth reaches limit', async () => {
    process.env.MAX_RECORDER_QUEUE_DEPTH = '5';
    (db.recording.count as any).mockResolvedValue(1);
    (redis.llen as any).mockResolvedValue(5);
    (redis.hgetall as any).mockResolvedValue({});

    const result = await checkRecordingAdmission();
    expect(result.admitted).toBe(false);
    expect(result.reason).toContain('queue depth');
  });
});
