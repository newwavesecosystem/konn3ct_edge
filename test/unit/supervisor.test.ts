import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import jwt from 'jsonwebtoken';

const mocks = vi.hoisted(() => {
  return {
    lpush: vi.fn().mockResolvedValue(1),
    exists: vi.fn().mockResolvedValue(0),
    get: vi.fn(),
    set: vi.fn().mockResolvedValue('OK'),
    recordingFindMany: vi.fn(),
    recordingUpdate: vi.fn().mockResolvedValue({}),
    roomFindUnique: vi.fn(),
    segmentFindFirst: vi.fn(),
  };
});

vi.mock('ioredis', () => {
  return {
    default: function MockRedis() {
      return {
        lpush: mocks.lpush,
        exists: mocks.exists,
        get: mocks.get,
        set: mocks.set,
        on: vi.fn(),
      };
    }
  };
});

vi.mock('../../src/db', () => ({
  db: {
    recording: {
      findMany: mocks.recordingFindMany,
      update: mocks.recordingUpdate,
    },
    room: {
      findUnique: mocks.roomFindUnique,
    },
    recordingSegment: {
      findFirst: mocks.segmentFindFirst,
    },
  },
}));

vi.mock('../../src/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

describe('Recording Supervisor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NODE_ENV = 'development';
    process.env.JWT_SECRET = 'test_jwt_secret_must_be_at_least_32_characters_long';
    process.env.NEXT_PUBLIC_FRONTEND_DOMAIN = 'edge.konn3ct.net';
    mocks.recordingFindMany.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    process.env.NODE_ENV = 'test';
  });

  it('should format recovery job with valid URL and botToken containing all required fields', async () => {
    // Import after mocks
    const { startRecordingSupervisor } = await import('../../src/signaling/supervisor');

    mocks.recordingFindMany.mockResolvedValueOnce([
      { id: 'rec-123', roomId: 'room-abc', status: 'recording' }
    ]);
    mocks.exists.mockResolvedValueOnce(0); // lease expired
    mocks.get.mockImplementation(async (key: string) => {
      if (key === 'recording:rec-123:control') return 'RECORDING';
      return null;
    });
    mocks.set.mockImplementation(async (key: string) => {
      if (key === 'recording:rec-123:recovery-lock') return 'OK'; // lock acquired
      return 'OK';
    });
    mocks.roomFindUnique.mockResolvedValueOnce({ id: 'room-abc', slug: 'test-room-slug' });
    mocks.segmentFindFirst.mockResolvedValueOnce({ workerGeneration: 1 });

    vi.useFakeTimers();
    startRecordingSupervisor();
    await vi.advanceTimersByTimeAsync(15000);
    vi.clearAllTimers();
    vi.useRealTimers();

    expect(mocks.lpush).toHaveBeenCalledTimes(1);
    const [queueName, jobStr] = mocks.lpush.mock.calls[0];
    expect(queueName).toBe('recorder:queue');

    const job = JSON.parse(jobStr);
    expect(job.recordingId).toBe('rec-123');
    expect(job.roomId).toBe('room-abc');
    expect(job.roomSlug).toBe('test-room-slug');
    expect(job.workerGeneration).toBe(2);
    expect(job.nextSegmentIndex).toBe(20000);
    expect(job.url).toContain('https://edge.konn3ct.net/recording/test-room-slug?botToken=');

    // Verify token claims
    const decoded: any = jwt.verify(job.botToken, process.env.JWT_SECRET!);
    expect(decoded.role).toBe('recorder');
    expect(decoded.purpose).toBe('recording_bot');
    expect(decoded.roomId).toBe('room-abc');
    expect(decoded.roomSlug).toBe('test-room-slug');
    expect(decoded.recordingId).toBe('rec-123');
    expect(decoded.participantId).toBeDefined();

    // Verify newest-first ordering and expanded batch limit so recent recordings are never starved
    expect(mocks.recordingFindMany).toHaveBeenCalledWith({
      where: { status: { in: ['starting', 'recording'] } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  });

  it('should mark orphaned recordings (>2h old with no lease and no Redis control key) as stopping', async () => {
    const { startRecordingSupervisor } = await import('../../src/signaling/supervisor');

    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000);
    mocks.recordingFindMany.mockResolvedValueOnce([
      { id: 'rec-orphan-1', roomId: 'room-old', status: 'recording', createdAt: threeHoursAgo }
    ]);
    mocks.exists.mockResolvedValueOnce(0); // no lease
    mocks.get.mockResolvedValueOnce(null); // no control key

    vi.useFakeTimers();
    startRecordingSupervisor();
    await vi.advanceTimersByTimeAsync(15000);
    vi.clearAllTimers();
    vi.useRealTimers();

    expect(mocks.recordingUpdate).toHaveBeenCalledWith({
      where: { id: 'rec-orphan-1' },
      data: { status: 'stopping' },
    });
    expect(mocks.lpush).not.toHaveBeenCalled();
  });
});
