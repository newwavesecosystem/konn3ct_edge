import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { externalRouter } from '../../src/routes/external';

// Mock DB
vi.mock('../../src/db', () => ({
  db: {
    room: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    meetingSummary: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    transcription: {
      findFirst: vi.fn(),
    },
    recording: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock('../../src/redis', () => ({
  redis: {
    get: vi.fn(),
    set: vi.fn().mockResolvedValue('OK'),
    del: vi.fn().mockResolvedValue(1),
  },
}));

vi.mock('../../src/ai/summarizer', () => ({
  generateMeetingSummaryData: vi.fn(),
}));

// Mock logger
vi.mock('../../src/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn((...args) => console.error("LOGGER ERROR:", ...args)),
  },
}));

vi.mock('../../src/helpers/sessionResumption', () => ({
  getActiveMeetingInstanceId: vi.fn().mockResolvedValue('inst-1'),
  setMeetingInstanceWaitingRoom: vi.fn().mockResolvedValue({ settingsVersion: 2, waitingRoomEnabled: false }),
}));

import { db } from '../../src/db';

const app = express();
app.use(express.json());
app.use('/external', externalRouter);

describe('External API - /meetings/join', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should generate a unique guest_ ID for attendees to prevent WebRTC overlap', async () => {
    // Mock a valid room that allows guests
    (db.room.findUnique as any).mockResolvedValue({
      slug: 'test-room',
      guestJoinAllowed: true,
      accessPin: null,
      logoutUrl: 'https://example.com/logout'
    });

    // Mock an existing user (we want to ensure they STILL get a guest ID if they join as attendee)
    (db.user.findUnique as any).mockResolvedValue({
      id: 'existing-db-user-id',
      email: 'guest@conn3ct.com'
    });

    const response = await request(app)
      .post('/external/meetings/join')
      .set('x-api-key', process.env.EXTERNAL_API_KEY || 'test_api_key_for_vitest')
      .send({
        roomId: 'test-room',
        name: 'Guest User',
        email: 'guest@conn3ct.com',
        role: 'attendee',
        isMobile: true,
        camera: false,
        mic: true
      });

    if (response.status !== 200) console.error("Error from /meetings/join (attendee):", response.body);
    expect(response.status).toBe(200);
    expect(response.body.sessionToken).toBeDefined();

    // Verify the JWT payload
    const decoded = jwt.verify(response.body.sessionToken, process.env.JWT_SECRET!) as any;
    expect(decoded.userId).toMatch(/^guest_/);
    expect(decoded.userId).not.toBe('existing-db-user-id');
    expect(decoded.role).toBe('attendee');
    expect(decoded.isMobile).toBe(true);
    expect(decoded.camera).toBe(false);
    expect(decoded.mic).toBe(true);
  });

  it('should use the persistent DB user ID if the user is a host', async () => {
    // Mock a valid room
    (db.room.findUnique as any).mockResolvedValue({
      slug: 'test-room',
      guestJoinAllowed: true,
      accessPin: null,
    });

    // Mock an existing user who is a host
    (db.user.findUnique as any).mockResolvedValue({
      id: 'host-db-user-id',
      email: 'host@conn3ct.com'
    });

    const response = await request(app)
      .post('/external/meetings/join')
      .set('x-api-key', process.env.EXTERNAL_API_KEY || 'test_api_key_for_vitest')
      .send({
        roomId: 'test-room',
        name: 'Host User',
        email: 'host@conn3ct.com',
        role: 'host',
      });

    expect(response.status).toBe(200);
    expect(response.body.sessionToken).toBeDefined();

    // Verify the JWT payload uses the DB user ID
    const decoded = jwt.verify(response.body.sessionToken, process.env.JWT_SECRET!) as any;
    expect(decoded.userId).toBe('host-db-user-id');
    expect(decoded.role).toBe('host');
  });
});

describe('External API - /meetings/create-and-join', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should create a new room with roomName when meetingSlug does not exist', async () => {
    (db.user.findUnique as any).mockResolvedValue({
      id: 'host-db-user-id',
      email: 'host@conn3ct.com'
    });
    (db.room.findUnique as any).mockResolvedValue(null);
    (db.room.create as any).mockResolvedValue({
      id: 'room-1',
      slug: 'new-slug',
      name: 'Initial Meeting Name',
      mode: 'meeting',
      recordingSetting: 'off',
      guestJoinAllowed: true,
      isWaitingRoomEnabled: true,
      maxParticipants: 100,
      maxWebinarAudience: 1000,
      maxActiveCameras: 15,
      logoutUrl: null,
    });

    const response = await request(app)
      .post('/external/meetings/create-and-join')
      .set('x-api-key', process.env.EXTERNAL_API_KEY || 'test_api_key_for_vitest')
      .send({
        name: 'Host User',
        email: 'host@conn3ct.com',
        meetingSlug: 'new-slug',
        roomName: 'Initial Meeting Name',
      });

    expect(response.status).toBe(200);
    expect(db.room.create).toHaveBeenCalledOnce();
    expect(db.room.update).not.toHaveBeenCalled();
    expect(response.body.roomName).toBe('Initial Meeting Name');
  });

  it('should update the room name when an existing meetingSlug is called with a new roomName', async () => {
    (db.user.findUnique as any).mockResolvedValue({
      id: 'host-db-user-id',
      email: 'host@conn3ct.com'
    });
    (db.room.findUnique as any).mockResolvedValue({
      id: 'room-1',
      slug: 'existing-slug',
      name: 'Old Meeting Name',
      mode: 'meeting',
      recordingSetting: 'off',
      guestJoinAllowed: true,
      isWaitingRoomEnabled: true,
      maxParticipants: 100,
      maxWebinarAudience: 1000,
      maxActiveCameras: 15,
      logoutUrl: null,
    });
    (db.room.update as any).mockResolvedValue({
      id: 'room-1',
      slug: 'existing-slug',
      name: 'Updated Meeting Name',
      mode: 'meeting',
      recordingSetting: 'off',
      guestJoinAllowed: true,
      isWaitingRoomEnabled: true,
      maxParticipants: 100,
      maxWebinarAudience: 1000,
      maxActiveCameras: 15,
      logoutUrl: null,
    });

    const response = await request(app)
      .post('/external/meetings/create-and-join')
      .set('x-api-key', process.env.EXTERNAL_API_KEY || 'test_api_key_for_vitest')
      .send({
        name: 'Host User',
        email: 'host@conn3ct.com',
        meetingSlug: 'existing-slug',
        roomName: 'Updated Meeting Name',
      });

    expect(response.status).toBe(200);
    expect(db.room.update).toHaveBeenCalledWith({
      where: { id: 'room-1' },
      data: { name: 'Updated Meeting Name' },
    });
    expect(response.body.roomName).toBe('Updated Meeting Name');

    const decoded = jwt.verify(response.body.sessionToken, process.env.JWT_SECRET!) as any;
    expect(decoded.roomName).toBe('Updated Meeting Name');
  });

  it('should persist brandingImage and meetingMaxDuration in DB on create-and-join and update them when called again with different values', async () => {
    (db.user.findUnique as any).mockResolvedValue({
      id: 'host-db-user-id',
      email: 'host@conn3ct.com'
    });
    (db.room.findUnique as any).mockResolvedValueOnce(null);
    (db.room.create as any).mockImplementation(async ({ data }: any) => ({
      id: 'room-brand-1',
      ...data,
    }));

    // 1. Initial create-and-join stores brandingImage and meetingMaxDuration in DB
    const createRes = await request(app)
      .post('/external/meetings/create-and-join')
      .set('x-api-key', process.env.EXTERNAL_API_KEY || 'test_api_key_for_vitest')
      .send({
        name: 'Host User',
        email: 'host@conn3ct.com',
        meetingSlug: 'branded-room',
        roomName: 'Branded Room',
        brandingImage: 'https://cdn.konn3ct.com/brand-v1.png',
        meetingMaxDuration: 60,
      });

    expect(createRes.status).toBe(200);
    expect(db.room.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          brandingImage: 'https://cdn.konn3ct.com/brand-v1.png',
          meetingMaxDuration: 60,
        }),
      })
    );
    expect(createRes.body.brandingImage).toBe('https://cdn.konn3ct.com/brand-v1.png');
    expect(createRes.body.meetingMaxDuration).toBe(60);

    const createDecoded = jwt.verify(createRes.body.sessionToken, process.env.JWT_SECRET!) as any;
    expect(createDecoded.brandingImage).toBe('https://cdn.konn3ct.com/brand-v1.png');
    expect(createDecoded.meetingMaxDuration).toBe(60);

    // 2. Calling create-and-join again with new brandingImage & meetingMaxDuration updates the DB row
    (db.room.findUnique as any).mockResolvedValueOnce({
      id: 'room-brand-1',
      slug: 'branded-room',
      name: 'Branded Room',
      mode: 'meeting',
      recordingSetting: 'off',
      guestJoinAllowed: true,
      isWaitingRoomEnabled: true,
      maxParticipants: 100,
      maxWebinarAudience: 1000,
      maxActiveCameras: 15,
      logoutUrl: null,
      brandingImage: 'https://cdn.konn3ct.com/brand-v1.png',
      meetingMaxDuration: 60,
    });
    (db.room.update as any).mockImplementation(async ({ data }: any) => ({
      id: 'room-brand-1',
      slug: 'branded-room',
      name: 'Branded Room',
      mode: 'meeting',
      recordingSetting: 'off',
      guestJoinAllowed: true,
      isWaitingRoomEnabled: true,
      maxParticipants: 100,
      maxWebinarAudience: 1000,
      maxActiveCameras: 15,
      logoutUrl: null,
      ...data,
    }));

    const updateRes = await request(app)
      .post('/external/meetings/create-and-join')
      .set('x-api-key', process.env.EXTERNAL_API_KEY || 'test_api_key_for_vitest')
      .send({
        name: 'Host User',
        email: 'host@conn3ct.com',
        meetingSlug: 'branded-room',
        roomName: 'Branded Room',
        brandingImage: 'https://cdn.konn3ct.com/brand-v2.png',
        meetingMaxDuration: 45,
      });

    expect(updateRes.status).toBe(200);
    expect(db.room.update).toHaveBeenCalledWith({
      where: { id: 'room-brand-1' },
      data: {
        brandingImage: 'https://cdn.konn3ct.com/brand-v2.png',
        meetingMaxDuration: 45,
      },
    });
    expect(updateRes.body.brandingImage).toBe('https://cdn.konn3ct.com/brand-v2.png');
    expect(updateRes.body.meetingMaxDuration).toBe(45);

    // 3. Subsequent /meetings/join without parameters inherits stored DB values, and updates DB when new values are supplied
    (db.room.findUnique as any).mockResolvedValueOnce({
      id: 'room-brand-1',
      slug: 'branded-room',
      name: 'Branded Room',
      guestJoinAllowed: true,
      accessPin: null,
      logoutUrl: null,
      brandingImage: 'https://cdn.konn3ct.com/brand-v2.png',
      meetingMaxDuration: 45,
    });

    const joinRes = await request(app)
      .post('/external/meetings/join')
      .set('x-api-key', process.env.EXTERNAL_API_KEY || 'test_api_key_for_vitest')
      .send({
        roomId: 'branded-room',
        name: 'Guest Attendee',
      });

    expect(joinRes.status).toBe(200);
    expect(joinRes.body.brandingImage).toBe('https://cdn.konn3ct.com/brand-v2.png');
    expect(joinRes.body.meetingMaxDuration).toBe(45);

    (db.room.findUnique as any).mockResolvedValueOnce({
      id: 'room-brand-1',
      slug: 'branded-room',
      name: 'Branded Room',
      guestJoinAllowed: true,
      accessPin: null,
      logoutUrl: null,
      brandingImage: 'https://cdn.konn3ct.com/brand-v2.png',
      meetingMaxDuration: 45,
    });

    const joinOverrideRes = await request(app)
      .post('/external/meetings/join')
      .set('x-api-key', process.env.EXTERNAL_API_KEY || 'test_api_key_for_vitest')
      .send({
        roomId: 'branded-room',
        name: 'Guest Attendee',
        brandingImage: 'https://cdn.konn3ct.com/brand-v3.png',
        meetingMaxDuration: 90,
      });

    expect(joinOverrideRes.status).toBe(200);
    expect(joinOverrideRes.body.brandingImage).toBe('https://cdn.konn3ct.com/brand-v3.png');
    expect(joinOverrideRes.body.meetingMaxDuration).toBe(90);
  });

  it('self-heals when database throws P2022 (missing Room.brandingImage column) by falling back to legacy select and Redis metadata persistence', async () => {
    const { wrapRoomDelegate } = await vi.importActual<typeof import('../../src/db')>('../../src/db');

    const p2022Error = Object.assign(
      new Error('Invalid `prisma.room.findUnique()` invocation:\n\nThe column `Room.brandingImage` does not exist in the current database.'),
      { code: 'P2022', meta: { column: 'Room.brandingImage', modelName: 'Room' } }
    );

    const mockDelegate: any = {
      findUnique: vi.fn(async (args: any) => {
        if (!args?.select || args.select.brandingImage) {
          throw p2022Error;
        }
        return {
          id: 'legacy-room-1',
          slug: 'legacy-slug',
          name: 'Legacy DB Room',
          mode: 'meeting',
          guestJoinAllowed: true,
        };
      }),
      create: vi.fn(async (args: any) => {
        if (!args?.select || 'brandingImage' in (args?.data || {})) {
          throw p2022Error;
        }
        return {
          id: 'legacy-room-1',
          slug: 'legacy-slug',
          name: args.data.name,
          mode: 'meeting',
          guestJoinAllowed: true,
        };
      }),
      update: vi.fn(async (args: any) => {
        if (!args?.select || 'brandingImage' in (args?.data || {})) {
          throw p2022Error;
        }
        return {
          id: 'legacy-room-1',
          slug: 'legacy-slug',
          name: args.data.name || 'Legacy DB Room',
          mode: 'meeting',
          guestJoinAllowed: true,
        };
      }),
    };

    wrapRoomDelegate(mockDelegate);

    // 1. create with brandingImage & meetingMaxDuration succeeds despite P2022 on unmigrated DB
    const created = await mockDelegate.create({
      data: {
        name: 'Legacy DB Room',
        slug: 'legacy-slug',
        brandingImage: 'https://cdn.konn3ct.com/fallback-logo.png',
        meetingMaxDuration: 30,
      },
    });
    expect(created.brandingImage).toBe('https://cdn.konn3ct.com/fallback-logo.png');
    expect(created.meetingMaxDuration).toBe(30);

    // 2. findUnique without select succeeds and hydrates stored brandingImage & meetingMaxDuration
    const found = await mockDelegate.findUnique({ where: { slug: 'legacy-slug' } });
    expect(found.brandingImage).toBe('https://cdn.konn3ct.com/fallback-logo.png');
    expect(found.meetingMaxDuration).toBe(30);

    // 3. update with only brandingImage / meetingMaxDuration updates metadata cleanly
    const updated = await mockDelegate.update({
      where: { id: 'legacy-room-1' },
      data: {
        brandingImage: 'https://cdn.konn3ct.com/fallback-logo-v2.png',
        meetingMaxDuration: 45,
      },
    });
    expect(updated.brandingImage).toBe('https://cdn.konn3ct.com/fallback-logo-v2.png');
    expect(updated.meetingMaxDuration).toBe(45);
  });

  it('buildRoomSettingsUpdate updates recordingSetting, maxParticipants, maxWebinarAudience, maxActiveCameras, logoutUrl, brandingImage, meetingMaxDuration, and isWaitingRoomEnabled when changed', async () => {
    const { buildRoomSettingsUpdate } = await import('../../src/routes/external');
    const existingRoom = {
      id: 'room-1',
      slug: 'existing-room-slug',
      name: 'Existing Room',
      mode: 'meeting',
      recordingSetting: 'off',
      maxParticipants: 100,
      maxWebinarAudience: 1000,
      maxActiveCameras: 15,
      logoutUrl: null,
      brandingImage: null,
      meetingMaxDuration: null,
      isWaitingRoomEnabled: true,
      guestJoinAllowed: true,
    };

    const updateData = buildRoomSettingsUpdate(existingRoom, {
      recordingSetting: 'free',
      maxParticipants: 250,
      maxWebinarAudience: 2000,
      maxActiveCameras: 25,
      logoutUrl: 'https://client.example.com/ended',
      brandingImage: 'https://client.example.com/brand.png',
      meetingMaxDuration: 90,
      isWaitingRoomEnabled: false,
    });

    expect(updateData).toEqual({
      recordingSetting: 'free',
      maxParticipants: 250,
      maxWebinarAudience: 2000,
      maxActiveCameras: 25,
      logoutUrl: 'https://client.example.com/ended',
      brandingImage: 'https://client.example.com/brand.png',
      meetingMaxDuration: 90,
      isWaitingRoomEnabled: false,
    });
  });
});

describe('External API - Meeting Insights (Minutes, Highlights, Summary & Action Points)', () => {
  const apiKey = process.env.EXTERNAL_API_KEY || 'test_api_key_for_vitest';
  const sampleRecord = {
    id: 'insight-1',
    roomId: 'room-db-1',
    meetingInstanceId: 'meeting_room-db-1_1234',
    externalMeetingId: 'ext-mtg-99',
    title: 'Q4 Product Sync',
    startedAt: new Date('2026-11-23T10:00:00.000Z'),
    endedAt: new Date('2026-11-23T10:45:00.000Z'),
    createdAt: new Date('2026-11-23T10:45:10.000Z'),
    updatedAt: new Date('2026-11-23T10:45:10.000Z'),
    minutes: '### Attendees\n- Alice\n- Bob\n### Decisions Made\n- Ship v2 on Friday.',
    highlights: ['Approved Q4 launch date', 'Zero P0 blockers remaining'],
    summary: '### Key Discussion Points\n- Reviewed launch readiness.',
    actionItems: JSON.stringify(['Alice to publish release notes by Thursday', 'Bob to run load test']),
    room: {
      id: 'room-db-1',
      slug: 'q4-product-sync',
      name: 'Q4 Product Sync',
      aiFeaturesEnabled: true,
      owner: { email: 'host@example.com' },
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('GET /insights lists past meeting insights filtered by email and externalMeetingId', async () => {
    (db.user.findUnique as any).mockResolvedValue({ id: 'user-1', email: 'host@example.com' });
    (db.meetingSummary.findMany as any).mockResolvedValue([sampleRecord]);
    (db.meetingSummary.count as any).mockResolvedValue(1);

    const res = await request(app)
      .get('/external/insights?email=host@example.com&externalMeetingId=ext-mtg-99')
      .set('x-api-key', apiKey);

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.insights).toHaveLength(1);
    expect(res.body.insights[0]).toMatchObject({
      id: 'insight-1',
      roomId: 'q4-product-sync',
      externalMeetingId: 'ext-mtg-99',
      minutes: sampleRecord.minutes,
      highlights: ['Approved Q4 launch date', 'Zero P0 blockers remaining'],
      summary: sampleRecord.summary,
      actionPoints: ['Alice to publish release notes by Thursday', 'Bob to run load test'],
    });
  });

  it('GET /insights/:insightId resolves by externalMeetingId fallback and returns full insight', async () => {
    (db.meetingSummary.findUnique as any).mockResolvedValue(null);
    (db.meetingSummary.findFirst as any).mockResolvedValue(sampleRecord);

    const res = await request(app)
      .get('/external/insights/ext-mtg-99')
      .set('x-api-key', apiKey);

    expect(res.status).toBe(200);
    expect(res.body.insight.id).toBe('insight-1');
    expect(res.body.insight.minutes).toContain('Ship v2 on Friday');
    expect(res.body.insight.highlights).toHaveLength(2);
    expect(res.body.insight.actionPoints).toHaveLength(2);
  });

  it('GET /insights/:insightId returns 403 when AI features are disabled for the room', async () => {
    (db.meetingSummary.findUnique as any).mockResolvedValue({
      ...sampleRecord,
      room: { ...sampleRecord.room, aiFeaturesEnabled: false },
    });

    const res = await request(app)
      .get('/external/insights/insight-1')
      .set('x-api-key', apiKey);

    expect(res.status).toBe(403);
  });

  it('GET /insights/:insightId/minutes, /highlights, and /summary return their respective sections', async () => {
    (db.meetingSummary.findUnique as any).mockResolvedValue(sampleRecord);

    const [minRes, hlRes, sumRes] = await Promise.all([
      request(app).get('/external/insights/insight-1/minutes').set('x-api-key', apiKey),
      request(app).get('/external/insights/insight-1/highlights').set('x-api-key', apiKey),
      request(app).get('/external/insights/insight-1/summary').set('x-api-key', apiKey),
    ]);

    expect(minRes.status).toBe(200);
    expect(minRes.body.minutes).toBe(sampleRecord.minutes);
    expect(minRes.body.summary).toBeUndefined();

    expect(hlRes.status).toBe(200);
    expect(hlRes.body.highlights).toEqual(['Approved Q4 launch date', 'Zero P0 blockers remaining']);

    expect(sumRes.status).toBe(200);
    expect(sumRes.body.summary).toBe(sampleRecord.summary);
    expect(sumRes.body.actionPoints).toEqual(['Alice to publish release notes by Thursday', 'Bob to run load test']);
  });

  it('GET /meetings/:roomId/insights?latest=true&generateIfMissing=true generates and caches insights from transcript', async () => {
    const { generateMeetingSummaryData } = await import('../../src/ai/summarizer');
    (db.room.findUnique as any).mockResolvedValue({
      id: 'room-db-1',
      slug: 'q4-product-sync',
      name: 'Q4 Product Sync',
      aiFeaturesEnabled: true,
      owner: { email: 'host@example.com' },
    });
    (db.meetingSummary.findMany as any).mockResolvedValue([]);
    (db.transcription.findFirst as any).mockResolvedValue({
      id: 'tr-1',
      roomId: 'room-db-1',
      meetingInstanceId: 'meeting_room-db-1_1234',
      externalMeetingId: 'ext-mtg-99',
      content: 'Alice: Let us launch on Friday.',
      createdAt: new Date('2026-11-23T10:45:00.000Z'),
    });
    (generateMeetingSummaryData as any).mockResolvedValue({
      summary: sampleRecord.summary,
      actionItems: sampleRecord.actionItems,
      minutes: sampleRecord.minutes,
      highlights: sampleRecord.highlights,
    });
    (db.meetingSummary.create as any).mockResolvedValue(sampleRecord);

    const res = await request(app)
      .get('/external/meetings/q4-product-sync/insights?latest=true&generateIfMissing=true')
      .set('x-api-key', apiKey);

    expect(res.status).toBe(200);
    expect(generateMeetingSummaryData).toHaveBeenCalledWith('Alice: Let us launch on Friday.');
    expect(db.meetingSummary.create).toHaveBeenCalled();
    expect(res.body.insight.minutes).toBe(sampleRecord.minutes);
    expect(res.body.insight.highlights).toEqual(sampleRecord.highlights);
    expect(res.body.insight.actionPoints).toHaveLength(2);
  });

  it('POST /meetings/create-and-join stores externalMeetingId in Redis for meeting-to-insight linking', async () => {
    const { redis } = await import('../../src/redis');
    (db.user.findUnique as any).mockResolvedValue({ id: 'host-1', email: 'host@example.com' });
    (db.room.findUnique as any).mockResolvedValue({
      id: 'room-db-1',
      slug: 'q4-product-sync',
      name: 'Q4 Product Sync',
      mode: 'meeting',
      recordingSetting: 'off',
      guestJoinAllowed: true,
      isWaitingRoomEnabled: false,
      maxParticipants: 100,
      maxWebinarAudience: 1000,
      maxActiveCameras: 15,
      logoutUrl: null,
      brandingImage: null,
      meetingMaxDuration: null,
    });

    const res = await request(app)
      .post('/external/meetings/create-and-join')
      .set('x-api-key', apiKey)
      .send({
        name: 'Host User',
        email: 'host@example.com',
        meetingSlug: 'q4-product-sync',
        externalMeetingId: 'laravel-meeting-777',
      });

    expect(res.status).toBe(200);
    expect(redis.set).toHaveBeenCalledWith('room:room-db-1:externalMeetingId', 'laravel-meeting-777', 'EX', 86400);
  });
});

describe('External API - Recordings Playback Links', () => {
  const apiKey = process.env.EXTERNAL_API_KEY || 'test_api_key_for_vitest';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('GET /meetings/:roomId/recordings includes playbackPath and playbackUrl for each recording', async () => {
    const prevDomain = process.env.NEXT_PUBLIC_FRONTEND_DOMAIN;
    process.env.NEXT_PUBLIC_FRONTEND_DOMAIN = 'meet.konn3ct.com';
    try {
      (db.room.findUnique as any).mockResolvedValue({ id: 'room-1', slug: 'weekly-sync' });
      (db.recording.findMany as any).mockResolvedValue([
        {
          id: 'rec-abc-1',
          title: 'Weekly Sync Recording',
          url: 'https://spaces.example.com/rec-abc-1.mp4',
          duration: 320,
          createdAt: new Date('2026-11-26T10:00:00.000Z'),
        },
      ]);

      const res = await request(app)
        .get('/external/meetings/weekly-sync/recordings')
        .set('x-api-key', apiKey);

      expect(res.status).toBe(200);
      expect(res.body.roomId).toBe('weekly-sync');
      expect(res.body.recordings).toHaveLength(1);
      expect(res.body.recordings[0]).toMatchObject({
        id: 'rec-abc-1',
        playbackPath: '/recordings/rec-abc-1',
        playbackUrl: 'https://meet.konn3ct.com/recordings/rec-abc-1',
      });
    } finally {
      if (prevDomain === undefined) delete process.env.NEXT_PUBLIC_FRONTEND_DOMAIN;
      else process.env.NEXT_PUBLIC_FRONTEND_DOMAIN = prevDomain;
    }
  });

  it('GET /recordings includes playbackPath and playbackUrl for each recording', async () => {
    const prevDomain = process.env.NEXT_PUBLIC_FRONTEND_DOMAIN;
    process.env.NEXT_PUBLIC_FRONTEND_DOMAIN = 'meet.konn3ct.net';
    try {
      (db.recording.findMany as any).mockResolvedValue([
        {
          id: 'rec-xyz-2',
          title: 'Town Hall',
          url: 'https://spaces.example.com/rec-xyz-2.mp4',
          duration: 1800,
          status: 'completed',
          isPaid: false,
          isPublished: true,
          accessType: 'public',
          createdAt: new Date('2026-11-26T12:00:00.000Z'),
          room: { slug: 'town-hall', name: 'Town Hall' },
          owner: { email: 'host@example.com' },
        },
      ]);

      const res = await request(app)
        .get('/external/recordings')
        .set('x-api-key', apiKey);

      expect(res.status).toBe(200);
      expect(res.body.recordings).toHaveLength(1);
      expect(res.body.recordings[0]).toMatchObject({
        id: 'rec-xyz-2',
        playbackPath: '/recordings/rec-xyz-2',
        playbackUrl: 'https://meet.konn3ct.net/recordings/rec-xyz-2',
      });
    } finally {
      if (prevDomain === undefined) delete process.env.NEXT_PUBLIC_FRONTEND_DOMAIN;
      else process.env.NEXT_PUBLIC_FRONTEND_DOMAIN = prevDomain;
    }
  });
});
