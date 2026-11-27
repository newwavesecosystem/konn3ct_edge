import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import jwt from 'jsonwebtoken';

const { mockRedisGet } = vi.hoisted(() => ({
  mockRedisGet: vi.fn().mockResolvedValue(null),
}));

vi.mock('ioredis', () => {
  return {
    default: class MockRedis {
      on = vi.fn();
      get = mockRedisGet;
    },
  };
});

import { POST } from '../route';

function makeRequest(body: Record<string, any>) {
  return {
    json: async () => body,
    headers: new Headers(),
    nextUrl: new URL('http://localhost:3001/api/join'),
    cookies: { get: () => undefined },
  } as any;
}

describe('POST /api/join', () => {
  const originalEnv = process.env;
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = {
      ...originalEnv,
      JWT_SECRET: 'test-secret-key-at-least-32-chars-long',
      BACKEND_URL: 'http://backend.test:3000',
    };
  });

  afterEach(() => {
    process.env = originalEnv;
    global.fetch = originalFetch;
  });

  it('returns 404 when backend reports the room does not exist', async () => {
    const sessionToken = jwt.sign(
      { userId: 'guest_1', roomId: 'nonexistent-room', name: 'Guest', email: 'guest@test.com', role: 'attendee' },
      process.env.JWT_SECRET!
    );
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: async () => ({ error: 'Room not found' }),
    } as any);

    const res = await POST(makeRequest({ roomId: 'nonexistent-room', sessionToken }));
    const data = await res.json();

    expect(res.status).toBe(404);
    expect(data.error).toBe('Meeting room not found');
  });

  it('uses canonical room slug from backend for JWT and Redis capacity check', async () => {
    const sessionToken = jwt.sign(
      { userId: 'guest_2', roomId: 'ispon', name: 'Guest 2', email: 'guest2@test.com', role: 'attendee' },
      process.env.JWT_SECRET!
    );
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        slug: 'ISPON',
        guestJoinAllowed: true,
        isWaitingRoomEnabled: false,
      }),
    } as any);

    const res = await POST(makeRequest({ roomId: 'ispon', sessionToken }));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.token).toBeTruthy();

    const decoded = jwt.verify(data.token, process.env.JWT_SECRET!) as any;
    expect(decoded.roomId).toBe('ISPON');
    expect(mockRedisGet).toHaveBeenCalledWith('room:ISPON:pod');
  });

  it('forwards webinar mode from backend room into the minted JWT', async () => {
    const sessionToken = jwt.sign(
      { userId: 'guest_webinar', roomId: 'webinar-1', name: 'Viewer', email: 'v@test.com', role: 'attendee', mode: 'webinar' },
      process.env.JWT_SECRET!
    );
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        slug: 'webinar-1',
        mode: 'webinar',
        maxWebinarAudience: 1000,
        guestJoinAllowed: true,
        isWaitingRoomEnabled: true,
      }),
    } as any);

    const res = await POST(makeRequest({ roomId: 'webinar-1', sessionToken }));
    const data = await res.json();

    expect(res.status).toBe(200);
    const decoded = jwt.verify(data.token, process.env.JWT_SECRET!) as any;
    expect(decoded.mode).toBe('webinar');
    expect(decoded.maxWebinarAudience).toBe(1000);
    expect(decoded.isWaitingRoomEnabled).toBe(true);
  });
});
