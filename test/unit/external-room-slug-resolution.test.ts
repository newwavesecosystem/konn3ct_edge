import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const mockFindUnique = vi.fn();
const mockFindFirst = vi.fn();
const mockUserFindUnique = vi.fn();

vi.mock('../../src/db', () => ({
  db: {
    room: {
      findUnique: (...args: any[]) => mockFindUnique(...args),
      findFirst: (...args: any[]) => mockFindFirst(...args),
      update: vi.fn(),
    },
    user: {
      findUnique: (...args: any[]) => mockUserFindUnique(...args),
    },
    recording: {
      findMany: vi.fn().mockResolvedValue([]),
    },
  },
}));

vi.mock('../../src/redis', () => ({
  redis: {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue('OK'),
    hgetall: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../../src/middleware/rateLimiter', () => ({
  publicMeetingLimiter: (_req: any, _res: any, next: any) => next(),
}));

import { externalRouter } from '../../src/routes/external';

describe('External API case-insensitive room slug resolution', () => {
  const app = express();
  app.use(express.json());
  app.use('/api/external/v1', externalRouter);

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.EXTERNAL_API_KEY = 'test-api-key';
    process.env.JWT_SECRET = 'test-secret-key-for-unit-tests-1234567890';
    mockUserFindUnique.mockResolvedValue(null);
  });

  it('resolves POST /meetings/join case-insensitively when exact slug lookup misses', async () => {
    const dbRoom = {
      id: 'room-training-1',
      name: 'TRAINING',
      slug: 'training',
      ownerId: 'owner-1',
      mode: 'meeting',
      recordingSetting: 'off',
      isWaitingRoomEnabled: false,
      guestJoinAllowed: true,
      accessPin: null,
      maxParticipants: 150,
      maxWebinarAudience: 150,
      maxActiveCameras: 15,
      logoutUrl: 'https://dashboard.konn3ct.com/rooms',
      brandingImage: null,
      meetingMaxDuration: 60,
    };

    mockFindUnique.mockResolvedValueOnce(null);
    mockFindFirst.mockResolvedValueOnce(dbRoom);

    const res = await request(app)
      .post('/api/external/v1/meetings/join')
      .set('x-api-key', 'test-api-key')
      .send({
        roomId: 'Training',
        name: 'Alice',
        email: 'alice@example.com',
        role: 'attendee',
      });

    expect(res.status).toBe(200);
    expect(res.body.joinPath).toContain('/meeting/training?t=');
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: { slug: { equals: 'Training', mode: 'insensitive' } },
    });
  });
});
