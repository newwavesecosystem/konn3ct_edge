import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import { roomsRouter } from '../../src/routes/rooms';

// Mock DB
vi.mock('../../src/db', () => ({
  db: {
    room: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    meetingFeedback: {
      create: vi.fn(),
    },
    // Mock other required parts for requireAuth, though our endpoint is before it
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    }
  },
}));

// Mock logger
vi.mock('../../src/logger', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
  },
}));

// Mock auth middleware so it doesn't fail on requireAuth routes
vi.mock('../../src/middleware/auth', () => ({
  requireAuth: (req: any, res: any, next: any) => {
    req.user = { userId: 'user-1' };
    next();
  },
}));

import { db } from '../../src/db';

const app = express();
app.use(express.json());
app.use('/rooms', roomsRouter);

describe('Rooms API - /rooms/:slug/feedback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should successfully submit feedback for a valid room', async () => {
    const mockRoom = { id: 'room-1', slug: 'test-room' };
    const mockFeedback = { id: 'fb-1', roomId: 'room-1', rating: 5, feedback: 'Great!' };

    (db.room.findUnique as any).mockResolvedValue(mockRoom);
    (db.meetingFeedback.create as any).mockResolvedValue(mockFeedback);

    const response = await request(app)
      .post('/rooms/test-room/feedback')
      .send({
        rating: 5,
        feedback: 'Great!'
      });

    expect(response.status).toBe(201);
    expect(response.body.message).toBe('Feedback submitted');
    expect(response.body.feedback).toEqual(mockFeedback);
    
    // Ensure the DB was called with correct data
    expect(db.meetingFeedback.create).toHaveBeenCalledWith({
      data: {
        roomId: 'room-1',
        rating: 5,
        feedback: 'Great!',
      }
    });
  });

  it('should return 400 if rating is invalid (out of bounds)', async () => {
    const response = await request(app)
      .post('/rooms/test-room/feedback')
      .send({
        rating: 6 // Max is 5
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('Invalid input');
    expect(db.room.findUnique).not.toHaveBeenCalled();
    expect(db.meetingFeedback.create).not.toHaveBeenCalled();
  });

  it('should persist custom large-room and DB capacity caps on POST /rooms and PATCH /rooms/:id', async () => {
    (db.room.findUnique as any).mockResolvedValueOnce(null);
    (db.room.create as any).mockImplementation(async ({ data }: any) => ({ id: 'room-scale-1', ...data }));

    const createRes = await request(app)
      .post('/rooms')
      .send({
        name: '20k Townhall Room',
        mode: 'webinar',
        maxParticipants: 5000,
        maxWebinarAudience: 20000,
        largeRoomMode: 'large_webinar',
        largeRoomEnabled: true,
        maxActiveVideoPublishers: 25,
        maxActiveAudioPublishers: 100,
        maxScreenShares: 3,
        maxViewersPerRelayRouter: 1000,
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.maxParticipants).toBe(5000);
    expect(createRes.body.maxWebinarAudience).toBe(20000);
    expect(createRes.body.largeRoomMode).toBe('large_webinar');
    expect(createRes.body.largeRoomEnabled).toBe(true);
    expect(createRes.body.maxActiveVideoPublishers).toBe(25);
    expect(createRes.body.maxActiveAudioPublishers).toBe(100);
    expect(createRes.body.maxScreenShares).toBe(3);
    expect(createRes.body.maxViewersPerRelayRouter).toBe(1000);

    (db.room.findUnique as any).mockResolvedValueOnce({ id: 'room-scale-1', ownerId: 'user-1' });
    (db.room.update as any).mockImplementation(async ({ data }: any) => ({ id: 'room-scale-1', ...data }));

    const patchRes = await request(app)
      .patch('/rooms/room-scale-1')
      .send({
        maxParticipants: 10000,
        maxActiveVideoPublishers: 40,
        largeRoomMode: 'large_interactive',
      });

    expect(patchRes.status).toBe(200);
    expect(patchRes.body.maxParticipants).toBe(10000);
    expect(patchRes.body.maxActiveVideoPublishers).toBe(40);
    expect(patchRes.body.largeRoomMode).toBe('large_interactive');
  });

  it('should return 400 if rating is missing', async () => {
    const response = await request(app)
      .post('/rooms/test-room/feedback')
      .send({
        feedback: 'No rating given'
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('Invalid input');
  });

  it('should return 404 if room is not found', async () => {
    (db.room.findUnique as any).mockResolvedValue(null);

    const response = await request(app)
      .post('/rooms/invalid-room/feedback')
      .send({
        rating: 4
      });

    expect(response.status).toBe(404);
    expect(response.body.error).toBe('Room not found');
    expect(db.meetingFeedback.create).not.toHaveBeenCalled();
  });

  it('should persist custom large-room and DB capacity caps on POST /rooms and PATCH /rooms/:id', async () => {
    (db.room.findUnique as any).mockResolvedValueOnce(null);
    (db.room.create as any).mockImplementation(async ({ data }: any) => ({ id: 'room-scale-1', ...data }));

    const createRes = await request(app)
      .post('/rooms')
      .send({
        name: '20k Townhall Room',
        mode: 'webinar',
        maxParticipants: 5000,
        maxWebinarAudience: 20000,
        largeRoomMode: 'large_webinar',
        largeRoomEnabled: true,
        maxActiveVideoPublishers: 25,
        maxActiveAudioPublishers: 100,
        maxScreenShares: 3,
        maxViewersPerRelayRouter: 1000,
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.maxParticipants).toBe(5000);
    expect(createRes.body.maxWebinarAudience).toBe(20000);
    expect(createRes.body.largeRoomMode).toBe('large_webinar');
    expect(createRes.body.largeRoomEnabled).toBe(true);
    expect(createRes.body.maxActiveVideoPublishers).toBe(25);
    expect(createRes.body.maxActiveAudioPublishers).toBe(100);
    expect(createRes.body.maxScreenShares).toBe(3);
    expect(createRes.body.maxViewersPerRelayRouter).toBe(1000);

    (db.room.findUnique as any).mockResolvedValueOnce({ id: 'room-scale-1', ownerId: 'user-1' });
    (db.room.update as any).mockImplementation(async ({ data }: any) => ({ id: 'room-scale-1', ...data }));

    const patchRes = await request(app)
      .patch('/rooms/room-scale-1')
      .send({
        maxParticipants: 10000,
        maxActiveVideoPublishers: 40,
        largeRoomMode: 'large_interactive',
      });

    expect(patchRes.status).toBe(200);
    expect(patchRes.body.maxParticipants).toBe(10000);
    expect(patchRes.body.maxActiveVideoPublishers).toBe(40);
    expect(patchRes.body.largeRoomMode).toBe('large_interactive');
  });

  it('should resolve GET /rooms/:slug case-insensitively and return canonical slug', async () => {
    const mockRoom = { id: 'room-ispon', slug: 'ISPON', name: 'ISPON Meeting' };
    (db.room.findUnique as any).mockResolvedValueOnce(null);
    ((db.room as any).findFirst as any).mockResolvedValueOnce(mockRoom);

    const response = await request(app).get('/rooms/ispon');

    expect(response.status).toBe(200);
    expect(response.body.slug).toBe('ISPON');
    expect((db.room as any).findFirst).toHaveBeenCalledWith({
      where: { slug: { equals: 'ispon', mode: 'insensitive' } },
      include: { owner: { select: { name: true, email: true } } },
    });
  });

  it('should return 404 on GET /rooms/:slug when neither exact nor case-insensitive match exists', async () => {
    (db.room.findUnique as any).mockResolvedValueOnce(null);
    ((db.room as any).findFirst as any).mockResolvedValueOnce(null);

    const response = await request(app).get('/rooms/does-not-exist');

    expect(response.status).toBe(404);
    expect(response.body.error).toBe('Room not found');
  });

  it('should resolve POST /rooms/:slug/feedback case-insensitively', async () => {
    const mockRoom = { id: 'room-ispon', slug: 'ISPON' };
    const mockFeedback = { id: 'fb-2', roomId: 'room-ispon', rating: 5, feedback: 'Smooth!' };
    (db.room.findUnique as any).mockResolvedValueOnce(null);
    ((db.room as any).findFirst as any).mockResolvedValueOnce(mockRoom);
    (db.meetingFeedback.create as any).mockResolvedValueOnce(mockFeedback);

    const response = await request(app)
      .post('/rooms/ispon/feedback')
      .send({ rating: 5, feedback: 'Smooth!' });

    expect(response.status).toBe(201);
    expect(response.body.feedback).toEqual(mockFeedback);
  });
});
