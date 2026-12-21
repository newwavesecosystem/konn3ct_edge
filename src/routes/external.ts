import { Router, Request, Response } from 'express';
import { db } from '../db';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { logger } from '../logger';
import { getJwtSecret } from '../config/security';
import { hashPin, verifyPin } from '../utils/security';
import { publicMeetingLimiter } from '../middleware/rateLimiter';
import bcrypt from 'bcryptjs';
import { redis } from '../redis';
import { getActiveMeetingInstanceId, setMeetingInstanceWaitingRoom } from '../helpers/sessionResumption';
import { generateMeetingSummaryData } from '../ai/summarizer';
import { extractAiCoverageMetadata } from '../services/meetingInsightWebhook';
import { MeetingMetricsService } from '../services/MeetingMetricsService';

const router = Router();

// Middleware to validate the API key
function requireApiKey(req: Request, res: Response, next: Function) {
  const apiKey = process.env.EXTERNAL_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: 'External API not configured' });
  }
  if (req.headers['x-api-key'] !== apiKey) {
    return res.status(401).json({ error: 'Invalid API key' });
  }
  next();
}

// Resolve a room by slug (exact match first, then case-insensitive fallback)
async function findRoomBySlug(slug: string) {
  let room = await db.room.findUnique({ where: { slug } });
  if (!room && typeof (db.room as any).findFirst === 'function') {
    room = await db.room.findFirst({
      where: { slug: { equals: slug, mode: 'insensitive' } },
    });
  }
  return room;
}

// Generate a random slug
function generateRoomSlug() {
  const adjectives = ["quick", "bright", "smart", "cool", "calm", "vibrant", "blue", "swift"];
  const nouns = ["eagle", "fox", "river", "mountain", "ocean", "sky", "forest", "star"];
  const adj = adjectives[Math.floor(Math.random() * adjectives.length)];
  const noun = nouns[Math.floor(Math.random() * nouns.length)];
  const num = Math.floor(Math.random() * 1000);
  return `${adj}-${noun}-${num}`;
}

function normalizeBrandingImage(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  return null;
}

function normalizeMeetingMaxDuration(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const parsed = parseInt(String(value), 10);
  if (isNaN(parsed) || parsed <= 0) return null;
  return parsed;
}

export function buildRoomSettingsUpdate(room: any, body: Record<string, any>): Record<string, any> {
  const updateData: Record<string, any> = {};

  if (body.roomName && typeof body.roomName === 'string' && body.roomName.trim() !== '' && room.name !== body.roomName.trim()) {
    updateData.name = body.roomName.trim();
  }

  if (body.mode !== undefined && (body.mode === 'meeting' || body.mode === 'webinar') && room.mode !== body.mode) {
    updateData.mode = body.mode;
  }

  if (body.recordingSetting !== undefined && ['off', 'free', 'paid'].includes(body.recordingSetting) && room.recordingSetting !== body.recordingSetting) {
    updateData.recordingSetting = body.recordingSetting;
  }

  if (body.maxParticipants !== undefined) {
    const parsed = parseInt(String(body.maxParticipants), 10);
    if (!isNaN(parsed) && parsed > 0 && room.maxParticipants !== parsed) {
      updateData.maxParticipants = parsed;
    }
  }

  if (body.maxWebinarAudience !== undefined) {
    const parsed = parseInt(String(body.maxWebinarAudience), 10);
    if (!isNaN(parsed) && parsed > 0 && room.maxWebinarAudience !== parsed) {
      updateData.maxWebinarAudience = parsed;
    }
  }

  if (body.maxActiveCameras !== undefined) {
    const parsed = parseInt(String(body.maxActiveCameras), 10);
    if (!isNaN(parsed) && parsed > 0 && room.maxActiveCameras !== parsed) {
      updateData.maxActiveCameras = parsed;
    }
  }

  if (body.logoutUrl !== undefined) {
    const nextLogoutUrl = body.logoutUrl || null;
    if (room.logoutUrl !== nextLogoutUrl) {
      updateData.logoutUrl = nextLogoutUrl;
    }
  }

  const parsedBrandingImage = normalizeBrandingImage(body.brandingImage);
  if (parsedBrandingImage !== undefined && room.brandingImage !== parsedBrandingImage) {
    updateData.brandingImage = parsedBrandingImage;
  }

  const parsedMaxDuration = normalizeMeetingMaxDuration(body.meetingMaxDuration);
  if (parsedMaxDuration !== undefined && room.meetingMaxDuration !== parsedMaxDuration) {
    updateData.meetingMaxDuration = parsedMaxDuration;
  }

  const effectiveMode = updateData.mode ?? room.mode;
  if (effectiveMode === 'webinar') {
    if (room.isWaitingRoomEnabled !== true) {
      updateData.isWaitingRoomEnabled = true;
    }
  } else if (body.isWaitingRoomEnabled !== undefined) {
    const nextWaitingRoom = Boolean(body.isWaitingRoomEnabled);
    if (room.isWaitingRoomEnabled !== nextWaitingRoom) {
      updateData.isWaitingRoomEnabled = nextWaitingRoom;
    }
  }

  if (body.guestJoinAllowed !== undefined && room.guestJoinAllowed !== Boolean(body.guestJoinAllowed)) {
    updateData.guestJoinAllowed = Boolean(body.guestJoinAllowed);
  }
  if (body.aiFeaturesEnabled !== undefined && room.aiFeaturesEnabled !== Boolean(body.aiFeaturesEnabled)) {
    updateData.aiFeaturesEnabled = Boolean(body.aiFeaturesEnabled);
  }
  if (body.captionsEnabled !== undefined && room.captionsEnabled !== Boolean(body.captionsEnabled)) {
    updateData.captionsEnabled = Boolean(body.captionsEnabled);
  }
  if (body.donationsEnabled !== undefined && room.donationsEnabled !== Boolean(body.donationsEnabled)) {
    updateData.donationsEnabled = Boolean(body.donationsEnabled);
  }
  if (body.persistChat !== undefined && room.persistChat !== Boolean(body.persistChat)) {
    updateData.persistChat = Boolean(body.persistChat);
  }
  if (body.networkDetectionEnabled !== undefined && room.networkDetectionEnabled !== Boolean(body.networkDetectionEnabled)) {
    updateData.networkDetectionEnabled = Boolean(body.networkDetectionEnabled);
  }

  return updateData;
}

async function syncWaitingRoomToActiveMeetingInstance(roomId: string, isWaitingRoomEnabled: boolean) {
  try {
    const activeInstanceId = await getActiveMeetingInstanceId(roomId, false);
    if (activeInstanceId) {
      await setMeetingInstanceWaitingRoom(activeInstanceId, isWaitingRoomEnabled, 'external-api');
    }
  } catch (err) {
    logger.warn('Failed to sync waitingRoomEnabled to Redis meeting instance', err);
  }
}

async function storeExternalMeetingId(roomId: string, externalMeetingId: unknown) {
  if (typeof externalMeetingId !== 'string' && typeof externalMeetingId !== 'number') return;
  const trimmed = String(externalMeetingId).trim();
  if (!trimmed) return;
  try {
    await redis.set(`room:${roomId}:externalMeetingId`, trimmed, 'EX', 86400);
  } catch (err) {
    logger.warn('Failed to store externalMeetingId in Redis', err);
  }
}

function parseActionPoints(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      }
    } catch {
      return [raw.trim()];
    }
  }
  return [];
}

function parseHighlights(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      }
    } catch {
      return [raw.trim()];
    }
  }
  return [];
}

export function formatMeetingInsight(record: any) {
  const coverage = extractAiCoverageMetadata(record.summary, record.minutes);
  return {
    id: record.id,
    roomId: record.room?.slug ?? null,
    roomName: record.room?.name ?? null,
    title: record.title || record.room?.name || null,
    ownerEmail: record.room?.owner?.email ?? null,
    meetingInstanceId: record.meetingInstanceId ?? null,
    externalMeetingId: record.externalMeetingId ?? null,
    startedAt: record.startedAt ?? null,
    endedAt: record.endedAt ?? null,
    generatedAt: record.updatedAt ?? record.createdAt ?? null,
    createdAt: record.createdAt ?? null,
    minutes: record.minutes ?? null,
    highlights: parseHighlights(record.highlights),
    summary: record.summary,
    actionPoints: parseActionPoints(record.actionItems),
    coverageStatus: coverage.coverageStatus,
    truncated: coverage.truncated,
    incompleteTranscript: coverage.incompleteTranscript,
    disclaimer: coverage.disclaimer,
  };
}

const INSIGHT_INCLUDE = {
  room: {
    select: {
      id: true,
      slug: true,
      name: true,
      aiFeaturesEnabled: true,
      owner: {
        select: {
          email: true,
        },
      },
    },
  },
};

async function findInsightByIdentifier(identifier: string) {
  let record = await db.meetingSummary.findUnique({
    where: { id: identifier },
    include: INSIGHT_INCLUDE,
  });

  if (!record) {
    record = await db.meetingSummary.findFirst({
      where: {
        OR: [
          { meetingInstanceId: identifier },
          { externalMeetingId: identifier },
        ],
      },
      include: INSIGHT_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
  }

  return record;
}

router.use(requireApiKey);

// 1. Create Meeting
router.post('/meetings', async (req, res) => {
  try {
    const {
      name,
      ownerEmail,
      isWaitingRoomEnabled,
      mode = 'meeting',          // "meeting" | "webinar"
      recordingSetting = 'off',  // "off" | "free" | "paid"
      guestJoinAllowed = true,
      accessPin,
      logoutUrl,
      maxParticipants,
      maxWebinarAudience,
      maxActiveCameras,
      brandingImage,
      meetingMaxDuration,
      externalMeetingId,
    } = req.body;

    const finalEmail = ownerEmail || "api_guest@conn3ct.com";
    const roomName = name || "API Created Meeting";
    const parsedBrandingImage = normalizeBrandingImage(brandingImage);
    const parsedMaxDuration = normalizeMeetingMaxDuration(meetingMaxDuration);

    // Lookup or create owner
    let owner = await db.user.findUnique({ where: { email: finalEmail } });
    if (!owner) {
      const randomPassword = crypto.randomUUID();
      const passwordHash = await bcrypt.hash(randomPassword, 10);
      owner = await db.user.create({
        data: {
          email: finalEmail,
          name: finalEmail.split('@')[0],
          passwordHash
        }
      });
    }

    const roomSlug = generateRoomSlug();

    // Webinar mode automatically enables the waiting room
    const finalWaitingRoom = mode === 'webinar' ? true : (isWaitingRoomEnabled !== false);

    // Create room in database
    const room = await db.room.create({
      data: {
        name: roomName,
        slug: roomSlug,
        ownerId: owner.id,
        isWaitingRoomEnabled: finalWaitingRoom,
        mode,
        recordingSetting,
        guestJoinAllowed,
        accessPin: accessPin ? await hashPin(accessPin) : null,
        logoutUrl: logoutUrl || null,
        maxParticipants: maxParticipants ? parseInt(maxParticipants, 10) : 100,
        maxWebinarAudience: maxWebinarAudience ? parseInt(maxWebinarAudience, 10) : 1000,
        maxActiveCameras: maxActiveCameras ? parseInt(maxActiveCameras, 10) : 15,
        ...(parsedBrandingImage !== undefined ? { brandingImage: parsedBrandingImage } : {}),
        ...(parsedMaxDuration !== undefined ? { meetingMaxDuration: parsedMaxDuration } : {}),
      }
    });

    if (externalMeetingId) {
      await storeExternalMeetingId(room.id, externalMeetingId);
    }

    res.json({
      roomId: room.slug,
      mode: room.mode,
      recordingSetting: room.recordingSetting,
      guestJoinAllowed: room.guestJoinAllowed,
      isWaitingRoomEnabled: room.isWaitingRoomEnabled,
      logoutUrl: room.logoutUrl,
      maxParticipants: room.maxParticipants,
      maxWebinarAudience: room.maxWebinarAudience,
      maxActiveCameras: room.maxActiveCameras,
      brandingImage: room.brandingImage ?? null,
      meetingMaxDuration: room.meetingMaxDuration ?? null,
      message: "Meeting created successfully"
    });
  } catch (error) {
    logger.error("External API /meetings error:", error);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// 2. Generate Join Token
router.post('/meetings/join', publicMeetingLimiter, async (req, res) => {
  try {
    const {
      roomId,
      name,
      email,
      role,
      isMobile,
      camera,
      mic,
      pin,
      brandingImage,
      meetingMaxDuration,
      externalMeetingId,
    } = req.body;

    if (!roomId) {
      return res.status(400).json({ error: "Missing roomId" });
    }
    if (!name || name.trim() === "") {
      return res.status(400).json({ error: "Missing name" });
    }

    // Verify room exists in DB (case-insensitive fallback)
    let room = await findRoomBySlug(roomId);
    if (!room) {
      return res.status(404).json({ error: "Room not found" });
    }

    // Enforce Access PIN if the room requires one
    if (room.accessPin) {
      const pinValid = await verifyPin(pin, room.accessPin);
      if (!pinValid) {
        return res.status(403).json({ error: "Invalid or missing access PIN" });
      }
    }

    // Enforce guest join policy
    if (!room.guestJoinAllowed && role !== 'host') {
      return res.status(403).json({ error: "Guest join is not allowed for this room" });
    }

    const joinUpdateData = buildRoomSettingsUpdate(room, req.body);
    if (Object.keys(joinUpdateData).length > 0) {
      room = await db.room.update({
        where: { id: room.id },
        data: joinUpdateData
      });
      if (joinUpdateData.isWaitingRoomEnabled !== undefined) {
        await syncWaitingRoomToActiveMeetingInstance(room.id, room.isWaitingRoomEnabled);
      }
    }

    const trustedRole = role || "attendee";
    const finalEmail = email?.trim() || "guest@conn3ct.com";

    // Lookup or create joining user to assign them a proper DB userId
    let userId: string;
    const user = await db.user.findUnique({ where: { email: finalEmail } });
    
    if (user && trustedRole === 'host') {
      userId = user.id;
    } else {
      // Always generate a unique ID for attendees to ensure multiple people using 
      // the same email do not overlap in the WebRTC SFU.
      userId = `guest_${crypto.randomUUID().replace(/-/g, '').substring(0, 10)}`;
    }

    const sessionData = {
      userId,
      roomId: room.slug,
      roomName: room.name,
      mode: room.mode,
      name: name.trim(),
      email: finalEmail,
      role: trustedRole,
      isMobile: !!isMobile,
      camera: camera !== false,
      mic: mic !== false,
      recordingSetting: room.recordingSetting,
      isWaitingRoomEnabled: room.isWaitingRoomEnabled,
      maxParticipants: room.maxParticipants,
      maxWebinarAudience: room.maxWebinarAudience,
      maxActiveCameras: room.maxActiveCameras,
      logoutUrl: room.logoutUrl,
      brandingImage: room.brandingImage ?? null,
      meetingMaxDuration: room.meetingMaxDuration ?? null,
    };

    const sessionToken = jwt.sign(sessionData, getJwtSecret(), { expiresIn: "6h" });
    const joinPath = `/meeting/${room.slug}?t=${sessionToken}`;

    res.json({
      sessionToken,
      joinPath,
      mode: room.mode,
      recordingSetting: room.recordingSetting,
      isWaitingRoomEnabled: room.isWaitingRoomEnabled,
      maxParticipants: room.maxParticipants,
      maxWebinarAudience: room.maxWebinarAudience,
      maxActiveCameras: room.maxActiveCameras,
      logoutUrl: room.logoutUrl,
      brandingImage: room.brandingImage ?? null,
      meetingMaxDuration: room.meetingMaxDuration ?? null,
      message: "Join token generated successfully"
    });
  } catch (error) {
    logger.error("External API /meetings/join error:", error);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// 3. Create and Join
router.post('/meetings/create-and-join', async (req, res) => {
  try {
    const {
      name,
      email,
      role,
      isMobile,
      camera,
      mic,
      roomName,
      meetingSlug,
      mode = 'meeting',
      recordingSetting = 'off',
      guestJoinAllowed = true,
      accessPin,
      logoutUrl,
      maxParticipants,
      maxWebinarAudience,
      maxActiveCameras,
      aiFeaturesEnabled,
      captionsEnabled,
      donationsEnabled,
      persistChat,
      networkDetectionEnabled,
      brandingImage,
      meetingMaxDuration,
      externalMeetingId,
    } = req.body;

    if (!name || name.trim() === "") {
      return res.status(400).json({ error: "Missing name" });
    }

    const trustedRole = role || "host";
    const finalEmail = email?.trim() || "host@conn3ct.com";
    const finalRoomName = roomName || "API Created Meeting";
    const parsedBrandingImage = normalizeBrandingImage(brandingImage);
    const parsedMaxDuration = normalizeMeetingMaxDuration(meetingMaxDuration);

    // Lookup or create owner
    let owner = await db.user.findUnique({ where: { email: finalEmail } });
    if (!owner) {
      const randomPassword = crypto.randomUUID();
      const passwordHash = await bcrypt.hash(randomPassword, 10);
      owner = await db.user.create({
        data: {
          email: finalEmail,
          name: name.trim(),
          passwordHash
        }
      });
    }

    let room = null;
    let finalSlug = meetingSlug;

    if (finalSlug) {
      room = await findRoomBySlug(finalSlug);
    } else {
      finalSlug = generateRoomSlug();
    }

    if (!room) {
      // Webinar mode automatically enables the waiting room
      const isWaitingRoomEnabled = mode === 'webinar' ? true : (req.body.isWaitingRoomEnabled !== undefined ? Boolean(req.body.isWaitingRoomEnabled) : true);

      room = await db.room.create({
        data: {
          name: finalRoomName,
          slug: finalSlug,
          ownerId: owner.id,
          isWaitingRoomEnabled,
          mode,
          recordingSetting,
          guestJoinAllowed,
          accessPin: accessPin ? await hashPin(accessPin) : null,
          logoutUrl: logoutUrl || null,
          maxParticipants: maxParticipants ? parseInt(maxParticipants, 10) : 100,
          maxWebinarAudience: maxWebinarAudience ? parseInt(maxWebinarAudience, 10) : 1000,
          maxActiveCameras: maxActiveCameras ? parseInt(maxActiveCameras, 10) : 15,
          aiFeaturesEnabled: aiFeaturesEnabled !== undefined ? aiFeaturesEnabled : true,
          captionsEnabled: captionsEnabled !== undefined ? captionsEnabled : true,
          donationsEnabled: donationsEnabled !== undefined ? donationsEnabled : true,
          persistChat: persistChat !== undefined ? persistChat : true,
          networkDetectionEnabled: networkDetectionEnabled !== undefined ? networkDetectionEnabled : true,
          ...(parsedBrandingImage !== undefined ? { brandingImage: parsedBrandingImage } : {}),
          ...(parsedMaxDuration !== undefined ? { meetingMaxDuration: parsedMaxDuration } : {}),
        }
      });
    } else {
      const updateData = buildRoomSettingsUpdate(room, req.body);
      if (Object.keys(updateData).length > 0) {
        room = await db.room.update({
          where: { id: room.id },
          data: updateData
        });
        if (updateData.isWaitingRoomEnabled !== undefined) {
          await syncWaitingRoomToActiveMeetingInstance(room.id, room.isWaitingRoomEnabled);
        }
      }
    }

    if (externalMeetingId) {
      await storeExternalMeetingId(room.id, externalMeetingId);
    }

    const sessionData = {
      userId: owner.id,
      roomId: room.slug,
      roomName: room.name,
      mode: room.mode,
      name: name.trim(),
      email: finalEmail,
      role: trustedRole,
      isMobile: !!isMobile,
      camera: camera !== false,
      mic: mic !== false,
      recordingSetting: room.recordingSetting,
      isWaitingRoomEnabled: room.isWaitingRoomEnabled,
      maxParticipants: room.maxParticipants,
      maxWebinarAudience: room.maxWebinarAudience,
      maxActiveCameras: room.maxActiveCameras,
      logoutUrl: room.logoutUrl,
      brandingImage: room.brandingImage ?? null,
      meetingMaxDuration: room.meetingMaxDuration ?? null,
    };

    const sessionToken = jwt.sign(sessionData, getJwtSecret(), { expiresIn: "6h" });
    const joinPath = `/meeting/${room.slug}?t=${sessionToken}`;

    res.json({
      roomId: room.slug,
      roomName: room.name,
      mode: room.mode,
      recordingSetting: room.recordingSetting,
      guestJoinAllowed: room.guestJoinAllowed,
      isWaitingRoomEnabled: room.isWaitingRoomEnabled,
      logoutUrl: room.logoutUrl,
      maxParticipants: room.maxParticipants,
      maxWebinarAudience: room.maxWebinarAudience,
      maxActiveCameras: room.maxActiveCameras,
      brandingImage: room.brandingImage ?? null,
      meetingMaxDuration: room.meetingMaxDuration ?? null,
      sessionToken,
      joinPath,
      message: "Meeting created and host token generated successfully"
    });
  } catch (error) {
    logger.error("External API /meetings/create-and-join error:", error);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// 4. Meeting Status
router.get('/meetings/:roomId/status', async (req, res) => {
  try {
    const roomId = req.params.roomId;
    if (!roomId) {
      return res.status(400).json({ error: "Missing roomId parameter" });
    }

    let participantsStr = null;
    try {
      participantsStr = await redis.get(`room:${roomId}:participants`);
    } catch (e) {
      logger.warn("Failed to get room status from Redis", e);
      return res.status(503).json({ error: "Status service unavailable" });
    }

    if (!participantsStr) {
      return res.json({
        isRunning: false,
        participantCount: 0,
        participants: []
      });
    }

    const participants = JSON.parse(participantsStr);
    
    res.json({
      isRunning: true,
      participantCount: participants.length,
      participants
    });

  } catch (error) {
    logger.error("External API /status error:", error);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

function buildRecordingPlaybackLinks(recordingId: string) {
  const rawDomain = (process.env.NEXT_PUBLIC_FRONTEND_DOMAIN || process.env.FRONTEND_URL || 'meet.konn3ct.com').trim();
  const baseUrl = /^https?:\/\//i.test(rawDomain)
    ? rawDomain.replace(/\/+$/, '')
    : `${rawDomain.includes('localhost') || rawDomain.startsWith('127.0.0.1') ? 'http' : 'https'}://${rawDomain.replace(/\/+$/, '')}`;
  const playbackPath = `/recordings/${recordingId}`;
  return {
    playbackPath,
    playbackUrl: `${baseUrl}${playbackPath}`,
  };
}

// 5. Room Recordings
router.get('/meetings/:roomId/recordings', async (req, res) => {
  try {
    const roomId = req.params.roomId;
    if (!roomId) {
      return res.status(400).json({ error: "Missing roomId parameter" });
    }

    const room = await findRoomBySlug(roomId);
    if (!room) {
      return res.status(404).json({ error: "Room not found" });
    }

    const recordings = await db.recording.findMany({
      where: { roomId: room.id, status: { in: ['completed', 'partial', 'degraded'] } },
      select: {
        id: true,
        title: true,
        url: true,
        status: true,
        duration: true,
        expectedDurationSec: true,
        capturedDurationSec: true,
        coveragePercent: true,
        missingIntervals: true,
        createdAt: true,
      } as any,
      orderBy: { createdAt: 'desc' }
    });

    res.json({
      roomId: room.slug,
      recordings: recordings.map((rec: any) => ({
        ...rec,
        ...buildRecordingPlaybackLinks(rec.id),
      }))
    });
  } catch (error) {
    logger.error("External API /recordings error:", error);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// 6. Global Recordings (Fetch all recordings, optionally filter by various params)
router.get('/recordings', async (req, res) => {
  try {
    const { 
      email, 
      roomSlug, 
      status, 
      accessType, 
      isPaid, 
      isPublished,
      limit = '50', 
      offset = '0' 
    } = req.query;

    const whereClause: any = {};

    // Defaults to playable statuses ('completed', 'partial', 'degraded') unless explicitly requested otherwise
    if (status && status !== 'all') {
      whereClause.status = String(status);
    } else if (!status) {
      whereClause.status = { in: ['completed', 'partial', 'degraded'] };
    }

    if (email) {
      const user = await db.user.findUnique({ where: { email: String(email) } });
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }
      whereClause.ownerId = user.id;
    }

    if (roomSlug) {
      const room = await findRoomBySlug(String(roomSlug));
      if (!room) {
        return res.status(404).json({ error: "Room not found" });
      }
      whereClause.roomId = room.id;
    }

    if (accessType) {
      whereClause.accessType = String(accessType);
    }

    if (isPaid !== undefined) {
      whereClause.isPaid = isPaid === 'true';
    }

    if (isPublished !== undefined) {
      whereClause.isPublished = isPublished === 'true';
    }

    const recordings = await db.recording.findMany({
      where: whereClause,
      select: {
        id: true,
        title: true,
        url: true,
        duration: true,
        status: true,
        isPaid: true,
        isPublished: true,
        accessType: true,
        createdAt: true,
        room: {
          select: {
            slug: true,
            name: true
          }
        },
        owner: {
          select: {
            email: true
          }
        }
      },
      orderBy: { createdAt: 'desc' },
      take: parseInt(String(limit), 10),
      skip: parseInt(String(offset), 10)
    });

    res.json({
      recordings: recordings.map((rec: any) => ({
        ...rec,
        ...buildRecordingPlaybackLinks(rec.id),
      }))
    });
  } catch (error) {
    logger.error("External API /recordings error:", error);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// 7. Global Meeting Insights (List past meetings' minutes, highlights, summary & action points)
router.get('/insights', async (req, res) => {
  try {
    const {
      email,
      roomSlug,
      externalMeetingId,
      meetingInstanceId,
      limit = '50',
      offset = '0',
    } = req.query;

    const parsedLimit = Math.min(Math.max(parseInt(String(limit), 10) || 50, 1), 100);
    const parsedOffset = Math.max(parseInt(String(offset), 10) || 0, 0);

    const whereClause: any = {
      room: {
        aiFeaturesEnabled: { not: false },
      },
    };

    if (email) {
      const user = await db.user.findUnique({ where: { email: String(email) } });
      if (!user) {
        return res.status(404).json({ error: 'User not found' });
      }
      whereClause.room.ownerId = user.id;
    }

    if (roomSlug) {
      const room = await findRoomBySlug(String(roomSlug));
      if (!room) {
        return res.status(404).json({ error: 'Room not found' });
      }
      if (room.aiFeaturesEnabled === false) {
        return res.status(403).json({ error: 'AI features are disabled for this room.' });
      }
      whereClause.roomId = room.id;
    }

    if (externalMeetingId) {
      whereClause.externalMeetingId = String(externalMeetingId);
    }

    if (meetingInstanceId) {
      whereClause.meetingInstanceId = String(meetingInstanceId);
    }

    const [records, total] = await Promise.all([
      db.meetingSummary.findMany({
        where: whereClause,
        include: INSIGHT_INCLUDE,
        orderBy: { createdAt: 'desc' },
        take: parsedLimit,
        skip: parsedOffset,
      }),
      db.meetingSummary.count({ where: whereClause }),
    ]);

    res.json({
      insights: records.map(formatMeetingInsight),
      total,
      limit: parsedLimit,
      offset: parsedOffset,
    });
  } catch (error) {
    logger.error('External API /insights error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// 8. Fetch Specific Meeting Insights by insight ID, meetingInstanceId, or externalMeetingId
router.get('/insights/:insightId', async (req, res) => {
  try {
    const insightId = req.params.insightId;
    if (!insightId) {
      return res.status(400).json({ error: 'Missing insightId parameter' });
    }

    const record = await findInsightByIdentifier(insightId);
    if (!record) {
      return res.status(404).json({ error: 'Meeting insights not found' });
    }

    if (record.room?.aiFeaturesEnabled === false) {
      return res.status(403).json({ error: 'AI features are disabled for this room.' });
    }

    res.json({
      insight: formatMeetingInsight(record),
    });
  } catch (error) {
    logger.error('External API /insights/:insightId error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// 9. Fetch Minutes of Meeting for a Specific Meeting
router.get('/insights/:insightId/minutes', async (req, res) => {
  try {
    const record = await findInsightByIdentifier(req.params.insightId);
    if (!record) {
      return res.status(404).json({ error: 'Meeting insights not found' });
    }
    if (record.room?.aiFeaturesEnabled === false) {
      return res.status(403).json({ error: 'AI features are disabled for this room.' });
    }

    const formatted = formatMeetingInsight(record);
    res.json({
      id: formatted.id,
      roomId: formatted.roomId,
      roomName: formatted.roomName,
      title: formatted.title,
      meetingInstanceId: formatted.meetingInstanceId,
      externalMeetingId: formatted.externalMeetingId,
      startedAt: formatted.startedAt,
      endedAt: formatted.endedAt,
      generatedAt: formatted.generatedAt,
      minutes: formatted.minutes,
    });
  } catch (error) {
    logger.error('External API /insights/:insightId/minutes error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// 10. Fetch Meeting Highlights for a Specific Meeting
router.get('/insights/:insightId/highlights', async (req, res) => {
  try {
    const record = await findInsightByIdentifier(req.params.insightId);
    if (!record) {
      return res.status(404).json({ error: 'Meeting insights not found' });
    }
    if (record.room?.aiFeaturesEnabled === false) {
      return res.status(403).json({ error: 'AI features are disabled for this room.' });
    }

    const formatted = formatMeetingInsight(record);
    res.json({
      id: formatted.id,
      roomId: formatted.roomId,
      roomName: formatted.roomName,
      title: formatted.title,
      meetingInstanceId: formatted.meetingInstanceId,
      externalMeetingId: formatted.externalMeetingId,
      startedAt: formatted.startedAt,
      endedAt: formatted.endedAt,
      generatedAt: formatted.generatedAt,
      highlights: formatted.highlights,
    });
  } catch (error) {
    logger.error('External API /insights/:insightId/highlights error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// 11. Fetch Meeting Summary & Action Points for a Specific Meeting
router.get('/insights/:insightId/summary', async (req, res) => {
  try {
    const record = await findInsightByIdentifier(req.params.insightId);
    if (!record) {
      return res.status(404).json({ error: 'Meeting insights not found' });
    }
    if (record.room?.aiFeaturesEnabled === false) {
      return res.status(403).json({ error: 'AI features are disabled for this room.' });
    }

    const formatted = formatMeetingInsight(record);
    res.json({
      id: formatted.id,
      roomId: formatted.roomId,
      roomName: formatted.roomName,
      title: formatted.title,
      meetingInstanceId: formatted.meetingInstanceId,
      externalMeetingId: formatted.externalMeetingId,
      startedAt: formatted.startedAt,
      endedAt: formatted.endedAt,
      generatedAt: formatted.generatedAt,
      summary: formatted.summary,
      actionPoints: formatted.actionPoints,
    });
  } catch (error) {
    logger.error('External API /insights/:insightId/summary error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// 12. Room-scoped Meeting Insights (all sessions for a room, or latest session with optional on-demand generation)
router.get('/meetings/:roomId/insights', async (req, res) => {
  try {
    const roomId = req.params.roomId;
    if (!roomId) {
      return res.status(400).json({ error: 'Missing roomId parameter' });
    }

    const { latest, generateIfMissing, limit = '50', offset = '0' } = req.query;
    const wantLatest = latest === 'true';
    const shouldGenerate = generateIfMissing === 'true';
    const parsedLimit = Math.min(Math.max(parseInt(String(limit), 10) || 50, 1), 100);
    const parsedOffset = Math.max(parseInt(String(offset), 10) || 0, 0);

    const room = await db.room.findUnique({
      where: { slug: roomId },
      include: { owner: { select: { email: true } } },
    });
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }

    if (room.aiFeaturesEnabled === false) {
      return res.status(403).json({ error: 'AI features are disabled for this room.' });
    }

    let records = await db.meetingSummary.findMany({
      where: { roomId: room.id },
      include: INSIGHT_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: wantLatest ? 1 : parsedLimit,
      skip: wantLatest ? 0 : parsedOffset,
    });

    if (shouldGenerate && (records.length === 0 || !records[0].minutes)) {
      const latestTranscription = await db.transcription.findFirst({
        where: { roomId: room.id },
        orderBy: { createdAt: 'desc' },
      });

      if (latestTranscription) {
        const generated = await generateMeetingSummaryData(latestTranscription.content);
        if (generated.summary !== 'Summary could not be generated.') {
          const saved = records[0]
            ? await db.meetingSummary.update({
                where: { id: records[0].id },
                data: {
                  summary: generated.summary,
                  actionItems: generated.actionItems,
                  minutes: generated.minutes || null,
                  highlights: generated.highlights,
                },
                include: INSIGHT_INCLUDE,
              })
            : await db.meetingSummary.create({
                data: {
                  roomId: room.id,
                  meetingInstanceId: latestTranscription.meetingInstanceId || null,
                  externalMeetingId: latestTranscription.externalMeetingId || null,
                  title: room.name,
                  summary: generated.summary,
                  actionItems: generated.actionItems,
                  minutes: generated.minutes || null,
                  highlights: generated.highlights,
                  endedAt: latestTranscription.createdAt,
                },
                include: INSIGHT_INCLUDE,
              });
          records = [saved, ...records.slice(1)];
        }
      }
    }

    if (wantLatest) {
      if (records.length === 0) {
        return res.status(404).json({ error: 'No meeting insights found for this room' });
      }
      return res.json({
        roomId: room.slug,
        roomName: room.name,
        insight: formatMeetingInsight(records[0]),
      });
    }

    const total = await db.meetingSummary.count({ where: { roomId: room.id } });
    res.json({
      roomId: room.slug,
      roomName: room.name,
      insights: records.map(formatMeetingInsight),
      total,
      limit: parsedLimit,
      offset: parsedOffset,
    });
  } catch (error) {
    logger.error('External API /meetings/:roomId/insights error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

function parseOptionalDateQuery(raw: unknown): Date | undefined | 'invalid' {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const parsed = new Date(String(raw));
  if (Number.isNaN(parsed.getTime())) return 'invalid';
  return parsed;
}

// 11. Global Real-Time & Historical Meeting Metrics Report
router.get('/metrics/global', async (req, res) => {
  try {
    const from = parseOptionalDateQuery(req.query.from);
    const to = parseOptionalDateQuery(req.query.to);
    if (from === 'invalid' || to === 'invalid') {
      return res.status(400).json({ error: 'Invalid date format for from/to query parameter' });
    }

    const ownerEmail = typeof req.query.ownerEmail === 'string' && req.query.ownerEmail.trim()
      ? req.query.ownerEmail.trim()
      : undefined;
    const includeLive = req.query.includeLive !== 'false' && req.query.includeLive !== '0';

    const report = await MeetingMetricsService.getGlobalMetricsReport({
      from,
      to,
      ownerEmail,
      includeLive,
    });

    return res.json(report);
  } catch (error) {
    logger.error('External API /metrics/global error:', error);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
});

// 12. Room Real-Time / Latest Session Meeting Metrics
router.get('/meetings/:roomId/metrics', async (req, res) => {
  try {
    const roomId = req.params.roomId;
    if (!roomId) {
      return res.status(400).json({ error: 'Missing roomId parameter' });
    }

    const meetingInstanceId = typeof req.query.meetingInstanceId === 'string' && req.query.meetingInstanceId.trim()
      ? req.query.meetingInstanceId.trim()
      : undefined;
    const externalMeetingId = typeof req.query.externalMeetingId === 'string' && req.query.externalMeetingId.trim()
      ? req.query.externalMeetingId.trim()
      : undefined;
    const includeParticipants = req.query.includeParticipants === 'true' || req.query.includeParticipants === '1';

    const metrics = await MeetingMetricsService.getRoomMetrics(roomId, {
      meetingInstanceId,
      externalMeetingId,
      includeParticipants,
    });

    if (!metrics) {
      return res.status(404).json({ error: 'No meeting metrics found for this room' });
    }

    return res.json(metrics);
  } catch (error) {
    logger.error('External API /meetings/:roomId/metrics error:', error);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
});

// 13. Room Historical Meeting Metrics Sessions
router.get('/meetings/:roomId/metrics/history', async (req, res) => {
  try {
    const roomId = req.params.roomId;
    if (!roomId) {
      return res.status(400).json({ error: 'Missing roomId parameter' });
    }

    const from = parseOptionalDateQuery(req.query.from);
    const to = parseOptionalDateQuery(req.query.to);
    if (from === 'invalid' || to === 'invalid') {
      return res.status(400).json({ error: 'Invalid date format for from/to query parameter' });
    }

    const externalMeetingId = typeof req.query.externalMeetingId === 'string' && req.query.externalMeetingId.trim()
      ? req.query.externalMeetingId.trim()
      : undefined;
    const limit = req.query.limit !== undefined ? parseInt(String(req.query.limit), 10) : 20;
    const offset = req.query.offset !== undefined ? parseInt(String(req.query.offset), 10) : 0;

    const result = await MeetingMetricsService.getRoomMetricsHistory(roomId, {
      externalMeetingId,
      from,
      to,
      limit: Number.isNaN(limit) ? 20 : limit,
      offset: Number.isNaN(offset) ? 0 : offset,
    });

    if (!result) {
      return res.status(404).json({ error: 'Room not found' });
    }

    return res.json({
      roomId,
      metrics: result.items,
      total: result.total,
      limit: Math.min(Math.max(Number.isNaN(limit) ? 20 : limit, 1), 100),
      offset: Math.max(Number.isNaN(offset) ? 0 : offset, 0),
    });
  } catch (error) {
    logger.error('External API /meetings/:roomId/metrics/history error:', error);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
});

export { router as externalRouter };
