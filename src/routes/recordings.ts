import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { db } from '../db';
import { logger } from '../logger';
import { requireAuth, optionalAuth } from '../middleware/auth';
import { launchRecorderBot } from '../services/recorderLauncher';
import { checkRecordingAdmission } from '../services/recordingAdmission';
import { resolveSessionCorrelationId, SESSION_CORRELATION_HEADER } from '../utils/correlation';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { redis } from '../redis';
import { setRecordingControlState, getRecordingControlState } from '../helpers/recordingControl';
import { stitchRecording } from '../services/recordingStitcher';
import { getJwtSecret } from '../config/security';
import { recordingWebhookLimiter } from '../middleware/rateLimiter';

export const recordingsRouter = Router();

// Public route to view recording metadata (no media access yet)
recordingsRouter.get('/:id/public', async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const recording = await db.recording.findUnique({
      where: { id },
      include: {
        owner: { select: { name: true, email: true } },
        room: { select: { name: true, slug: true } }
      }
    }) as any;

    if (!recording) {
      return res.status(404).json({ error: 'Recording not found' });
    }

    res.status(200).json({
      title: recording.title,
      owner: recording.owner.name || recording.owner.email,
      roomName: recording.room?.name,
      isPaid: recording.isPaid,
      priceKobo: recording.priceKobo,
      createdAt: recording.createdAt
    });
  } catch (error) {
    logger.error('Error fetching public recording', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

const createRecordingSchema = z.object({
  title: z.string().min(1),
  url: z.string().url(),
  roomId: z.string().optional()
});

const updateRecordingSchema = z.object({
  title: z.string().optional(),
  isPaid: z.boolean().optional(),
  priceKobo: z.number().min(0).optional()
});

recordingsRouter.post('/', requireAuth, async (req: Request, res: Response) => {
  try {
    const { title, url, roomId } = createRecordingSchema.parse(req.body);
    const userId = req.user!.userId;

    const recording = await db.recording.create({
      data: {
        title,
        url,
        roomId,
        ownerId: userId
      }
    });

    logger.info(`Recording created: ${recording.id} by ${userId}`);
    res.status(201).json(recording);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid input', details: error.flatten().fieldErrors });
    }
    logger.error('Error creating recording', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

const startRecordingSchema = z.object({
  title: z.string().min(1),
  roomSlug: z.string().min(1),
  durationMinutes: z.number().min(1).max(120).optional()
});

const roomRecordingStartLocks = new Map<string, Promise<any>>();

async function withRoomRecordingStartLock<T>(roomId: string, fn: () => Promise<T>): Promise<T> {
  const prev = roomRecordingStartLocks.get(roomId) || Promise.resolve();
  let release!: () => void;
  const nextLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => nextLock);
  roomRecordingStartLocks.set(roomId, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (roomRecordingStartLocks.get(roomId) === chained) {
      roomRecordingStartLocks.delete(roomId);
    }
  }
}

recordingsRouter.post('/start', requireAuth, async (req: Request, res: Response) => {
  try {
    const { title, roomSlug, durationMinutes } = startRecordingSchema.parse(req.body);
    const userId = req.user!.userId;

    const room = await db.room.findUnique({ where: { slug: roomSlug } });
    if (!room) return res.status(404).json({ error: 'Room not found' });

    // Check cluster concurrency admission control (unless this room already has an active recording)
    const existingActiveForRoom = await db.recording.findFirst({
      where: { roomId: room.id, status: { in: ['starting', 'recording', 'stopping'] } }
    });
    if (!existingActiveForRoom) {
      const admission = await checkRecordingAdmission();
      if (!admission.admitted) {
        logger.warn(`[Recordings] Admission rejected for room ${room.slug}: ${admission.reason}`);
        return res.status(503).json({
          error: 'Recording service is at capacity. Please retry shortly.',
          code: 'RECORDING_CAPACITY_EXCEEDED',
          details: admission,
        });
      }
    }

    const sessionCorrelationId = resolveSessionCorrelationId(
      req.headers[SESSION_CORRELATION_HEADER],
      req.body?.sessionCorrelationId
    );

    // Serialize concurrent start attempts for the same room (in-process queue + Postgres row lock)
    const result = await withRoomRecordingStartLock(room.id, async () => {
      return db.$transaction(async (tx: any) => {
        if (typeof tx.$queryRaw === 'function') {
          try {
            await tx.$queryRaw`SELECT id FROM "Room" WHERE id = ${room.id} FOR UPDATE`;
          } catch {
            // Ignore if mocked tx does not implement $queryRaw
          }
        }
        const active = await tx.recording.findFirst({
          where: { roomId: room.id, status: { in: ['starting', 'recording', 'stopping'] } }
        });
        if (active) return { activeRecording: active };

        const newRec = await tx.recording.create({
          data: {
            title,
            url: '',
            roomId: room.id,
            ownerId: room.ownerId,
            status: 'starting',
            sessionCorrelationId,
          } as any
        });
        return { newRecording: newRec };
      });
    });

    if (result.activeRecording) {
      return res.status(200).json({ 
        status: 'already_recording', 
        recordingId: result.activeRecording.id,
        currentStatus: result.activeRecording.status
      });
    }

    const recording = result.newRecording!;
    await setRecordingControlState(recording.id, 'STARTING', 'ANY');

    const frontendDomain = process.env.NEXT_PUBLIC_FRONTEND_DOMAIN || 'meet.konn3ct.com';
    
    // Generate secure short-lived token for the bot
    const participantId = crypto.randomUUID();
    const botToken = jwt.sign(
      { role: 'recorder', purpose: 'recording_bot', roomId: room.id, roomSlug: room.slug, recordingId: recording.id, participantId },
      getJwtSecret(),
      { expiresIn: '4h' }
    );
    
    const launchResult = await launchRecorderBot({
      roomId: room.id,
      roomSlug,
      recordingId: recording.id,
      botToken,
      sessionCorrelationId,
      url: `${frontendDomain.includes('localhost') ? 'http' : 'https'}://${frontendDomain}/recording/${roomSlug}?botToken=${botToken}`
    });

    if (!launchResult.queued) {
      await setRecordingControlState(recording.id, 'STOPPED', 'ANY');
      await db.recording.update({
        where: { id: recording.id },
        data: { status: 'failed' }
      });
      return res.status(500).json({ error: launchResult.error || 'Failed to launch recorder' });
    }

    res.status(202).json({ message: 'Recording started', recordingId: recording.id });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid input', details: error.flatten().fieldErrors });
    }
    logger.error('Error starting recording', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

recordingsRouter.post('/:id/stop', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const userId = req.user!.userId;

    const recording = await db.recording.findUnique({ where: { id } });
    if (!recording || recording.ownerId !== userId) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    if (['stopping'].includes(recording.status)) {
      return res.status(200).json({ message: 'Recording already stopping', status: recording.status });
    }
    if (['processing', 'finalizing', 'transcoding', 'uploading'].includes(recording.status)) {
      return res.status(200).json({ message: 'Recording already stopped and processing', status: recording.status });
    }
    if (['completed', 'failed', 'cancelled'].includes(recording.status)) {
      return res.status(200).json({ message: 'Recording already finished', status: recording.status });
    }
    if (!['starting', 'recording'].includes(recording.status)) {
      return res.status(400).json({ error: 'Invalid state transition' });
    }

    // Set sticky STOP_REQUESTED control state via CAS
    await setRecordingControlState(id, 'STOP_REQUESTED', 'ANY');

    await db.recording.updateMany({
      where: { id, status: { in: ['starting', 'recording'] } },
      data: { status: 'stopping', endedAt: new Date() }
    });

    redis.publish(`recorder:stop:${id}`, JSON.stringify({ recordingId: id, reason: 'host_requested_stop' })).catch((e: any) => logger.error("Failed to publish stop signal", e));

    res.status(200).json({ message: 'Stop signal sent to recording bot', status: 'stopping' });
  } catch (error) {
    logger.error('Error stopping recording', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- Secure Bot Callbacks ---
recordingsRouter.post('/:id/callback/started', recordingWebhookLimiter, async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing token' });
    }
    const token = authHeader.split(' ')[1];

    let decoded: any;
    try {
      decoded = jwt.verify(token, getJwtSecret());
    } catch (err) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    if (decoded.purpose !== 'recording_bot' || decoded.recordingId !== id) {
      return res.status(403).json({ error: 'Token mismatch' });
    }

    // CAS transition: ensure we are not already stopping/stopped
    const transition = await setRecordingControlState(id, 'RECORDING', 'ANY');
    if (transition.currentState === 'STOP_REQUESTED' || transition.currentState === 'STOPPING' || transition.currentState === 'STOPPED') {
      logger.warn(`[Recording] /callback/started rejected for ${id}: current control state is ${transition.currentState}`);
      return res.status(200).json({ 
        success: false, 
        currentState: transition.currentState,
        stopRequested: true
      });
    }

    await db.recording.updateMany({
      where: { id, status: 'starting' },
      data: { status: 'recording' }
    });

    res.status(200).json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

recordingsRouter.post('/:id/segments', recordingWebhookLimiter, async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing token' });
    }
    const token = authHeader.split(' ')[1];

    let decoded: any;
    try {
      decoded = jwt.verify(token, getJwtSecret());
    } catch (err) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    if (decoded.purpose !== 'recording_bot' || decoded.recordingId !== id) {
      return res.status(403).json({ error: 'Token mismatch' });
    }

    const {
      segmentIndex,
      url,
      durationMs,
      expectedDurationMs,
      fileSize,
      status,
      storageKey,
      workerGeneration,
      recordingGeneration,
      checksum,
      failureReason,
      validationWarnings,
      startedAt,
      endedAt,
    } = req.body;
    
    if (segmentIndex === undefined) {
      return res.status(400).json({ error: 'Missing segment metadata' });
    }

    // Fence by explicit immutable segment ownership
    const ownerKey = `recording:${id}:segment:${segmentIndex}:owner`;
    const reservedOwner = await redis.get(ownerKey);
    
    if (reservedOwner) {
        const reservedGen = parseInt(reservedOwner.split(':')[1], 10);
        if (workerGeneration !== undefined && workerGeneration !== reservedGen) {
            return res.status(409).json({ error: 'Worker generation does not match immutable segment reservation.' });
        }
    } else {
        // If not explicitly reserved, fallback to the intrinsic range offset
        const implicitOwnerGen = Math.floor(segmentIndex / 10000);
        if (workerGeneration !== undefined && workerGeneration !== implicitOwnerGen && implicitOwnerGen > 0) {
            return res.status(409).json({ error: 'Worker generation does not own this segment.' });
        }
    }

    const existingSegment = await db.recordingSegment.findUnique({
      where: { recordingId_segmentIndex: { recordingId: id, segmentIndex: segmentIndex } }
    });

    if (existingSegment) {
       if (existingSegment.status === 'UPLOADED_VERIFIED' || existingSegment.status === 'uploaded') {
           if (existingSegment.checksum === checksum && existingSegment.fileSize === fileSize) {
               return res.status(200).json({ message: 'Idempotent success' });
           }
           return res.status(409).json({ error: 'Immutable segment already finalized' });
       }
    }

    const parsedStartedAt = startedAt ? new Date(startedAt) : undefined;
    const parsedEndedAt = endedAt ? new Date(endedAt) : undefined;
    const segment = await db.recordingSegment.upsert({
      where: {
        recordingId_segmentIndex: {
          recordingId: id,
          segmentIndex: segmentIndex
        }
      },
      update: {
        url,
        durationMs: durationMs || 0,
        expectedDurationMs: expectedDurationMs || undefined,
        fileSize: fileSize || 0,
        status: status || 'uploaded',
        storageKey: storageKey,
        failureReason: failureReason || undefined,
        validationWarnings: validationWarnings || undefined,
        startedAt: parsedStartedAt && !isNaN(parsedStartedAt.getTime()) ? parsedStartedAt : undefined,
        endedAt: parsedEndedAt && !isNaN(parsedEndedAt.getTime()) ? parsedEndedAt : undefined,
        workerGeneration: workerGeneration || 1,
        recordingGeneration: recordingGeneration || 1,
        uploadedAt: (status === 'uploaded' || status === 'PARTIAL') ? new Date() : undefined
      } as any,
      create: {
        recordingId: id,
        segmentIndex,
        url,
        durationMs: durationMs || 0,
        expectedDurationMs: expectedDurationMs || undefined,
        fileSize: fileSize || 0,
        status: status || 'uploaded',
        storageKey: storageKey,
        failureReason: failureReason || undefined,
        validationWarnings: validationWarnings || undefined,
        startedAt: parsedStartedAt && !isNaN(parsedStartedAt.getTime()) ? parsedStartedAt : undefined,
        endedAt: parsedEndedAt && !isNaN(parsedEndedAt.getTime()) ? parsedEndedAt : undefined,
        workerGeneration: workerGeneration || 1,
        recordingGeneration: recordingGeneration || 1,
        uploadedAt: (status === 'uploaded' || status === 'PARTIAL') ? new Date() : undefined
      } as any
    });

      // Only trigger stitching when recording is stopping/stopped AND worker lease is released AND no uploads remain pending
      const parentRec = await db.recording.findUnique({ where: { id } });
      const controlState = await redis.get(`recording:${id}:control`);
      if (parentRec && (parentRec.status === 'stopping' || parentRec.status === 'processing' || controlState === 'STOP_REQUESTED' || controlState === 'STOPPING' || controlState === 'STOPPED')) {
        const hasLease = await redis.exists(`recording:${id}:lease`);
        const pendingUploads = typeof (redis as any).scard === 'function'
          ? await (redis as any).scard(`recording:${id}:pending-uploads`).catch(() => 0)
          : 0;
        if (!hasLease && pendingUploads === 0) {
          setTimeout(() => {
            stitchRecording(id).catch(e => logger.error(`[Stitcher] Failed to stitch recording ${id}`, e));
          }, 5000);
        }
      }

      res.status(200).json({ success: true, segment });
    } catch (err) {
      logger.error('Error saving segment:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
});

recordingsRouter.post('/:id/callback/refresh-token', recordingWebhookLimiter, async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing token' });
    }
    const token = authHeader.split(' ')[1];

    let decoded: any;
    try {
      decoded = jwt.verify(token, getJwtSecret());
    } catch {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    if (decoded.purpose !== 'recording_bot' || decoded.recordingId !== id) {
      return res.status(403).json({ error: 'Token mismatch' });
    }

    const recording = await db.recording.findUnique({ where: { id } });
    if (!recording || !['starting', 'recording', 'stopping'].includes(recording.status)) {
      return res.status(409).json({ error: 'Recording is no longer active' });
    }

    const refreshedToken = jwt.sign(
      {
        role: 'recorder',
        purpose: 'recording_bot',
        roomId: decoded.roomId,
        roomSlug: decoded.roomSlug,
        recordingId: id,
        participantId: decoded.participantId,
      },
      getJwtSecret(),
      { expiresIn: '4h' }
    );

    res.status(200).json({ botToken: refreshedToken, expiresInSeconds: 14400 });
  } catch (err) {
    logger.error('Error refreshing recorder bot token:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

recordingsRouter.post('/:id/callback/status', recordingWebhookLimiter, async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing token' });
    }
    const token = authHeader.split(' ')[1];

    let decoded: any;
    try {
      decoded = jwt.verify(token, getJwtSecret());
    } catch (err) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    if (decoded.purpose !== 'recording_bot' || decoded.recordingId !== id) {
      return res.status(403).json({ error: 'Token mismatch' });
    }

    const { status, url, duration, failureReason, storageKey, storageBucket, contentType } = req.body;
    
    if (status === 'processing' || status === 'finalizing' || status === 'transcoding_queued' || status === 'transcoding' || status === 'uploading' || status === 'partial_available') {
      await db.recording.update({
        where: { id },
        data: { status }
      });
    } else if (status === 'completed') {
      await db.recording.update({
        where: { id },
        data: { status: 'completed', url, storageKey, storageBucket, contentType, duration, endedAt: new Date() }
      });
    } else if (status === 'failed') {
      await db.recording.update({
        where: { id },
        data: { status: 'failed', failureReason, endedAt: new Date() }
      });
    } else {
      return res.status(400).json({ error: 'Invalid finalized status' });
    }

    res.status(200).json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

recordingsRouter.get('/', requireAuth, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const recordings = await db.recording.findMany({
      where: { ownerId: userId }
    });

    res.status(200).json(recordings);
  } catch (error) {
    logger.error('Error fetching recordings', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

recordingsRouter.patch('/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const updates = updateRecordingSchema.parse(req.body);
    const userId = req.user!.userId;

    // Verify ownership
    const existing = await db.recording.findUnique({ where: { id } });
    if (!existing || existing.ownerId !== userId) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const recording = await db.recording.update({
      where: { id },
      data: updates
    });

    logger.info(`Recording updated: ${id} by ${userId}`);
    res.status(200).json(recording);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid input', details: error.flatten().fieldErrors });
    }
    logger.error('Error updating recording', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

import { generateSignedPlaybackUrl, sanitizeDownloadFilename } from '../services/s3SignedUrl';
import { determineRecordingAccess } from '../utils/helpers';

// Secure endpoint to get the actual media URL (Paywall Logic)
recordingsRouter.get('/:id/play', optionalAuth, async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const userId = req.user?.userId;

    const recording = await db.recording.findUnique({ where: { id } });
    if (!recording) return res.status(404).json({ error: 'Recording not found' });

    if (!['completed', 'partial', 'degraded'].includes(recording.status)) {
      return res.status(400).json({ error: 'Recording is not ready for playback' });
    }

    if (!recording.storageKey && !recording.url) {
      return res.status(404).json({ error: 'Recording file missing' });
    }

    // Is it published? Only owner/admin can access unpublished
    if (!recording.isPublished && recording.ownerId !== userId) {
      // NOTE: Admin check goes here if there's an admin role
      return res.status(403).json({ error: 'Recording is not published' });
    }

    // Use our helper to check access
    let hasPaid = false;
    if (recording.priceKobo > 0 && userId) {
      const payment = await db.paymentTransaction.findFirst({
        where: { userId, recordingId: id, status: 'success' }
      });
      hasPaid = !!payment;
    }

    const hasAccess = determineRecordingAccess(
      { ownerId: recording.ownerId, isPrivate: recording.accessType === 'private', priceKobo: recording.priceKobo },
      userId || null,
      hasPaid
    );

    if (!hasAccess) {
      return res.status(402).json({ 
        error: 'Payment required or access denied',
        priceKobo: recording.priceKobo
      });
    }

    // Generate signed URL
    const ttl = parseInt(process.env.SIGNED_RECORDING_URL_TTL_SECONDS || '3600', 10);
    let playbackUrl = recording.url; // fallback

    if (recording.storageKey) {
      playbackUrl = await generateSignedPlaybackUrl(recording.storageKey, ttl);
    } else if (!playbackUrl) {
       return res.status(500).json({ error: 'Storage key missing' });
    }

    res.status(200).json({ 
      playbackUrl,
      expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
      recordingId: recording.id,
      status: recording.status,
      accessType: recording.accessType,
      duration: recording.duration,
      expectedDurationSec: (recording as any).expectedDurationSec ?? null,
      capturedDurationSec: (recording as any).capturedDurationSec ?? recording.duration ?? null,
      coveragePercent: (recording as any).coveragePercent ?? null,
      missingIntervals: (recording as any).missingIntervals ?? [],
    });
  } catch (error) {
    logger.error('Error accessing recording media', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Comprehensive endpoint for the Playback Page
recordingsRouter.get('/:id/details', optionalAuth, async (req: Request, res: Response) => {
  try {
    const id = req.params.id as string;
    const userId = req.user?.userId;

    const recording = await db.recording.findUnique({ 
      where: { id },
      include: {
        owner: { select: { name: true, email: true } },
        room: { select: { name: true, slug: true } }
      }
    });
    if (!recording) return res.status(404).json({ error: 'Recording not found' });

    // Permissions check
    let hasAccess = false;
    if (userId && recording.ownerId === userId) {
      hasAccess = true;
    } else if (!recording.isPaid) {
      hasAccess = true;
    } else {
      if (userId) {
        const hasPaid = await db.paymentTransaction.findFirst({
          where: {
            userId,
            recordingId: id,
            status: 'success'
          }
        });
        if (hasPaid) hasAccess = true;
      }
    }

    if (!hasAccess) {
      return res.status(402).json({ 
        error: 'Payment required',
        priceKobo: recording.priceKobo
      });
    }

    // Fetch related data
    let chatMessages: any[] = [];
    let summary = null;
    let transcriptions: any[] = [];

    if (recording.roomId) {
      chatMessages = await db.chatMessage.findMany({
        where: { roomId: recording.roomId },
        orderBy: { createdAt: 'asc' }
      });

      summary = await db.meetingSummary.findFirst({
        where: { roomId: recording.roomId },
        orderBy: { createdAt: 'desc' }
      });

      if (db.transcription?.findMany) {
        transcriptions = await db.transcription.findMany({
          where: { roomId: recording.roomId },
          orderBy: { createdAt: 'asc' },
          take: 200
        });
      }
    }

    const ttl = parseInt(process.env.SIGNED_RECORDING_URL_TTL_SECONDS || '3600', 10);
    let signedUrlExpiresAt: string | null = null;
    let downloadUrl: string | null = null;
    if (recording.storageKey) {
      const downloadFilename = sanitizeDownloadFilename(recording.title, recording.id);
      const [playbackUrl, signedDownloadUrl] = await Promise.all([
        generateSignedPlaybackUrl(recording.storageKey, ttl),
        generateSignedPlaybackUrl(recording.storageKey, ttl, downloadFilename),
      ]);
      (recording as any).url = playbackUrl;
      (recording as any).downloadUrl = signedDownloadUrl;
      downloadUrl = signedDownloadUrl;
      signedUrlExpiresAt = new Date(Date.now() + ttl * 1000).toISOString();
    }

    res.status(200).json({
      recording,
      downloadUrl,
      chatMessages,
      summary,
      transcriptions,
      signedUrlExpiresAt
    });
  } catch (error) {
    logger.error('Error fetching recording details', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});
