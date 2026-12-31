import { startRecordingSupervisor } from './supervisor';
import { WebSocketServer, WebSocket } from 'ws';
import { IncomingMessage, Server } from 'http';
import { URL } from 'url';
import jwt from 'jsonwebtoken';
import { logger } from '../logger';
import { db } from '../db';
// In local dev, use embedded LocalMediaController to avoid Redis RPC round-trip issues.
// In production, use RedisMediaController for multi-pod architecture.
import { localMediaController } from '../services/LocalMediaController';
import { redisMediaController } from '../services/RedisMediaController';
import 'dotenv/config';
const mediaController = (process.env.USE_LOCAL_MEDIA === 'true' || !process.env.POD_ID) ? localMediaController : redisMediaController;
console.log('>>> [MEDIA_CONTROLLER_SELECTED]:', mediaController === localMediaController ? 'LOCAL_MEDIA_CONTROLLER' : 'REDIS_MEDIA_CONTROLLER', 'USE_LOCAL_MEDIA:', process.env.USE_LOCAL_MEDIA, 'POD_ID:', process.env.POD_ID);
import os from 'os';
import { redis, duplicateRedis } from '../redis';
import crypto from 'crypto';
import { generateMeetingSummaryData, generateCatchUpSummary } from '../ai/summarizer';
import { dispatchMeetingSummaryReadyWebhook } from '../services/meetingInsightWebhook';
import { translateToMultipleLanguages } from '../services/translationService';
import { transcriberEvents } from '../media/transcriber';
import { launchRecorderBot } from '../services/recorderLauncher';
import { MeetingMetricsService } from '../services/MeetingMetricsService';
import { getOrLoadRoomHistory, appendChatToCache, refreshPollsCache, refreshQaCache, refreshNoteCache, invalidateRoomHistoryCache } from './historyCache';
import { monitorEventLoopDelay, PerformanceObserver } from 'perf_hooks';
import { LARGE_ROOM_CONFIG, LargeRoomMode, LargeRoomSettings, validateLargeRoomConfig } from '../config/largeRoom';
import {
  isLargeRoomMode,
  canParticipantPublishAudio,
  canParticipantPublishVideo,
  canParticipantShareScreen,
  canPromoteParticipantToSpeaker,
  getLargeRoomCapacityState,
} from '../helpers/largeRoomHelpers';
import { 
  canParticipantShareScreenAdvanced,
  setScreenSharePolicyMode,
  setParticipantScreenSharePermissionCommand,
  getParticipantIdentityKey,
  getRoomPermissions,
  getParticipantScreenSharePermission
} from '../helpers/roomPermissions';
import {
  AdmissionRecord,
  SessionLease,
  generateResumeToken,
  hashResumeToken,
  rotateResumeToken,
  verifyResumeToken,
  getActiveMeetingInstanceId,
  getOrCreateMeetingStartedAt,
  closeActiveMeetingInstance,
  setMeetingAdmission,
  getMeetingAdmission,
  updateMeetingAdmissionRole,
  acquireSessionLease,
  releaseSessionLease,
  getSessionLease,
  getMeetingInstanceSettings,
  setMeetingInstanceWaitingRoom,
} from '../helpers/sessionResumption';
import { setRecordingControlState } from '../helpers/recordingControl';
import {
  registerConsumerKeyframeStream,
  unregisterConsumerKeyframeStream,
  clearRoomKeyframeRateLimits,
  acquireKeyframeSlot,
  finalizeKeyframeSlot,
} from '../helpers/keyframeRateLimiter';
import {
  markConsumerRecentlyClosed,
  isRecentlyClosedConsumer,
} from './consumer-close-tracker';

// --- Event Loop & GC Telemetry ---
if (process.env.NODE_ENV !== 'test') {
  const eventLoopMonitor = monitorEventLoopDelay({ resolution: 10 });
  eventLoopMonitor.enable();

  const elInterval = setInterval(() => {
    logger.info(`[Telemetry] Event Loop Delay: Mean=${(eventLoopMonitor.mean / 1e6).toFixed(2)}ms, P50=${(eventLoopMonitor.percentile(50) / 1e6).toFixed(2)}ms, P95=${(eventLoopMonitor.percentile(95) / 1e6).toFixed(2)}ms, P99=${(eventLoopMonitor.percentile(99) / 1e6).toFixed(2)}ms, Max=${(eventLoopMonitor.max / 1e6).toFixed(2)}ms`);
    eventLoopMonitor.reset();
  }, 5000);
  elInterval.unref();

  const gcObserver = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      // Only log significant GC pauses (>= 50ms) at info level to avoid GC->log->GC feedback loops
      if (entry.duration >= 50) {
        logger.info(`[Telemetry] GC Pause: ${entry.duration.toFixed(2)}ms`);
      }
    }
  });
  try {
    gcObserver.observe({ entryTypes: ['gc'] });
  } catch (e) {
    // Ignore if gc is not supported
  }
}

const consumeBursts = new Map<string, number[]>();

if (process.env.NODE_ENV !== 'test') {
  const burstInterval = setInterval(() => {
    for (const [burstRoomId, timestamps] of consumeBursts.entries()) {
      if (timestamps.length === 0) continue;
      
      // Sort timestamps to ensure chronologial order
      timestamps.sort((a, b) => a - b);
      
      const firstTime = timestamps[0];
      const distribution = { '0-10ms': 0, '10-20ms': 0, '20-30ms': 0, '30-40ms': 0, '40-50ms': 0, '50ms+': 0 };
      for (const t of timestamps) {
        const diff = t - firstTime;
        if (diff <= 10) distribution['0-10ms']++;
        else if (diff <= 20) distribution['10-20ms']++;
        else if (diff <= 30) distribution['20-30ms']++;
        else if (diff <= 40) distribution['30-40ms']++;
        else if (diff <= 50) distribution['40-50ms']++;
        else distribution['50ms+']++;
      }
      
      logger.info(`[Telemetry] WebSocket Burst for room ${burstRoomId}: Total consumes=${timestamps.length}, Distribution=${JSON.stringify(distribution)}`);
    }
    consumeBursts.clear();
  }, 5000);
  burstInterval.unref();
}
import { validateSecurityConfig, getJwtSecret, getTurnSecret } from '../config/security';
import { generateTurnCredentials, checkTurnRefreshRateLimit } from '../services/TurnCredentialService';

// Fail-closed startup security validation for critical cryptographic secrets (>= 32 chars)
validateSecurityConfig();

redis.on("error", (e: any) => logger.error('Redis connection error', e));

const PING_RATE_LIMIT_SCRIPT = `
local senderKey = KEYS[1]
local targetKey = KEYS[2]
local nowMs = tonumber(ARGV[1])

local targetLastPing = redis.call('GET', targetKey)
if targetLastPing then
    local remaining = 10000 - (nowMs - tonumber(targetLastPing))
    if remaining > 0 then
        return { 0, 'TARGET_COOLDOWN', remaining, -1 }
    end
end

local count = redis.call('INCR', senderKey)
if count == 1 then
    redis.call('EXPIRE', senderKey, 60)
end

if count > 10 then
    return { 0, 'SENDER_MINUTE_LIMIT', -1, count }
end

redis.call('SET', targetKey, nowMs, 'PX', 10000)
return { 1, 'ALLOWED', -1, count }
`;

const COMPARE_AND_DELETE_SCRIPT = `
local sessionKey = KEYS[1]
local connectionId = ARGV[1]
local sessionGen = ARGV[2]

local current = redis.call('GET', sessionKey)
if not current then return 0 end

local data = cjson.decode(current)
if data.connectionId == connectionId and tostring(data.sessionGeneration) == tostring(sessionGen) then
    redis.call('DEL', sessionKey)
    return 1
end
return 0
`;

const redisSubscriber = duplicateRedis(redis);
redisSubscriber.on("error", (e: any) => logger.error('Redis subscriber connection error', e));

redisSubscriber.subscribe('recorder:completed').catch((e: any) => logger.error('Failed to subscribe to recorder:completed', e));
redisSubscriber.subscribe('streamer:status').catch((e: any) => logger.error('Failed to subscribe to streamer:status', e));
redisSubscriber.subscribe(`signaling:targeted:${process.env.POD_ID || 'pod-1'}`).catch((e: any) => logger.error('Failed to subscribe to targeted signaling', e));
redisSubscriber.subscribe('signaling:room:broadcast').catch((e: any) => logger.error('Failed to subscribe to signaling:room:broadcast', e));

redisSubscriber.on('message', async (channel: string, message: string) => {
  if (channel === 'recorder:completed') {
    try {
      const data = JSON.parse(message);
      // Update room or recording entry
      // For now, we will create a new recording record for the room
      const room = await db.room.findUnique({ where: { id: data.roomId } });
      if (room) {
        if (data.recordingId) {
          await db.recording.update({
            where: { id: data.recordingId },
            data: {
              url: data.recordingUrl,
              status: 'completed'
            }
          });
        } else {
          await db.recording.create({
            data: {
              ownerId: room.ownerId,
              title: `${room.name} Recording`,
              roomId: data.roomId,
              url: data.recordingUrl,
              status: 'completed',
              duration: 0,
            }
          });
        }
        logger.info(`Saved recording ${data.recordingUrl} to DB for room ${data.roomId}`);
      }
      
      // Notify active users in the room that recording has stopped and is fully ready
      broadcastToRoom(data.roomId, { type: 'recording_stopped', recordingId: data.recordingId, url: data.recordingUrl });
      broadcastToRoom(data.roomId, { type: 'recording_ready', url: data.recordingUrl });
      logger.info(`Recording completed for room ${data.roomId}`);
    } catch (e) {
      logger.error('Failed to process recorder:completed message', e);
    }
  } else if (channel === 'streamer:status') {
    try {
      const data = JSON.parse(message);
      if (data.streamId && data.status) {
        await db.liveStream.update({
          where: { id: data.streamId },
          data: { 
            status: data.status,
            ...(data.status === 'stopped' || data.status === 'failed' ? { endedAt: new Date() } : {})
          }
        });
        logger.info(`Updated stream ${data.streamId} status to ${data.status}`);
      }
    } catch (e) {
      logger.error('Failed to process streamer:status message', e);
    }
  } else if (channel.startsWith('signaling:targeted:')) {
    try {
      const data = JSON.parse(message);
      if (data.type === 'PARTICIPANT_PING') {
        const { roomId, targetIdentityKey, targetSessionGeneration, pingId, senderRole, senderDisplayName, sentAt, expiresAt } = data;
        const roomClients = rooms.get(roomId);
        if (roomClients) {
          // Find the client with this identityKey
          let targetClient: Client | undefined;
          for (const c of roomClients.values()) {
            if (getParticipantIdentityKey(c.userId) === targetIdentityKey) {
              targetClient = c;
              break;
            }
          }
          if (targetClient && targetClient.sessionGeneration === targetSessionGeneration && targetClient.ws.readyState === WebSocket.OPEN) {
            targetClient.ws.send(JSON.stringify({
              type: 'PARTICIPANT_PING',
              pingId,
              roomId,
              senderRole,
              senderDisplayName,
              sentAt
            }));
          } else {
            logger.warn(`Stale or offline target session for ping ${pingId}`);
          }
        }
      } else if (data.type === 'PING_STATUS') {
        const { roomId, senderIdentityKey, pingId, status } = data;
        const roomClients = rooms.get(roomId);
        if (roomClients) {
          for (const c of roomClients.values()) {
            if (getParticipantIdentityKey(c.userId) === senderIdentityKey && c.ws.readyState === WebSocket.OPEN) {
              c.ws.send(JSON.stringify({
                type: 'PING_STATUS',
                pingId,
                status
              }));
              break;
            }
          }
        }
      }
    } catch(e) {
      logger.error('Failed to process targeted message', e);
    }
  } else if (channel === 'signaling:room:broadcast') {
    try {
      const data = JSON.parse(message);
      if (data.message?.type === 'room_settings_updated' && data.message.settings) {
        roomSettingsMap.set(data.roomId, data.message.settings);
      }
      // We use internalBroadcastToRoom so we don't re-publish to redis.
      if (data.command) {
        processAdminCommand(data);
      } else if (data.isHostOnly) {
        internalBroadcastToHosts(data.roomId, data.message);
      } else if (data.targetUserId) {
        internalSendPrivateMessage(data.roomId, data.targetUserId, data.message);
      } else {
        internalBroadcastToRoom(data.roomId, data.message, data.excludeParticipantId);
      }
    } catch(e) {
      logger.error('Failed to process room broadcast message', e);
    }
  }
});

const POD_ID = process.env.POD_ID || 'pod-1';

interface Client {
  ws: WebSocket;
  userId: string;
  email: string;
  name: string;
  roomId: string;
  roomSlug: string;
  role: string;
  status: 'waiting' | 'active';
  transports: string[];
  isMobile: boolean;
  networkQuality?: 'good' | 'poor' | 'bad' | 'unknown';
  audioOnlyMode?: boolean;
  videoSuspendedReason?: 'network';
  isCameraOn?: boolean;
  cameraStateRev?: number;
  isMuted: boolean;
  isHandRaised?: boolean;
  handRaisedAt?: number | null;
  meetingInstanceId?: string;
  resumeToken?: string;
  sessionGeneration?: number;
  admissionGeneration?: number;
  sessionStateVersion?: number;
  connectionId?: string;
  maxActiveCameras?: number;
  preempted?: boolean;
  maxParticipants?: number;
  roomCreatedDate: Date;
  isBot?: boolean;
  cleanupStarted?: boolean;
  participantId: string;
  micExemption?: boolean;
  lastPingAt?: number;
  lastPongAt?: number;
}

export const rooms = new Map<string, Map<string, Client>>();

const disconnectTimeouts = new Map<string, NodeJS.Timeout>();
const consumerOwners = new Map<string, Client>();
const roomECinema = new Map<string, string | null>();
const roomECinemaState = new Map<string, { action: 'play' | 'pause', time: number, serverTime: number }>();
export const roomTranscripts = new Map<string, Array<{ name: string, text: string, timestamp: number }>>();
const roomAdmissions = new Map<string, Set<string>>();

export const MAX_GLOBAL_PINNED_PARTICIPANTS = 6;

interface PinnedParticipantEntry {
  userId: string;
  participantId: string;
  pinnedAt: number;
  pinnedBy: string;
}

const roomPinnedCache = new Map<string, PinnedParticipantEntry[]>();

async function getPinnedParticipants(roomId: string): Promise<PinnedParticipantEntry[]> {
  try {
    const raw = await redis.get(`room:${roomId}:pinned`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        roomPinnedCache.set(roomId, parsed);
        return parsed;
      }
    }
  } catch (e) {
    logger.warn(`[Pin] Failed to read pinned participants for room ${roomId}:`, e);
  }
  return roomPinnedCache.get(roomId) || [];
}

async function setPinnedParticipants(roomId: string, list: PinnedParticipantEntry[]): Promise<void> {
  const trimmed = list.slice(0, MAX_GLOBAL_PINNED_PARTICIPANTS);
  roomPinnedCache.set(roomId, trimmed);
  try {
    if (trimmed.length === 0) {
      await redis.del(`room:${roomId}:pinned`);
    } else {
      await redis.set(`room:${roomId}:pinned`, JSON.stringify(trimmed), 'EX', 86400);
    }
  } catch (e) {
    logger.warn(`[Pin] Failed to persist pinned participants for room ${roomId}:`, e);
  }
}

async function prunePinnedParticipant(roomId: string, userId?: string, participantId?: string): Promise<void> {
  if (!userId && !participantId) return;
  const current = await getPinnedParticipants(roomId);
  if (current.length === 0) return;
  const next = current.filter(
    (entry) =>
      !(
        (participantId && entry.participantId === participantId) ||
        (userId && entry.userId === userId)
      )
  );
  if (next.length !== current.length) {
    await setPinnedParticipants(roomId, next);
    broadcastToRoom(roomId, {
      type: 'pinned_participants_updated',
      pinnedParticipants: next,
      action: 'auto_unpin',
      targetUserId: userId,
      targetParticipantId: participantId,
    });
  }
}
const sfuConsumeMismatchLogged = new Set<string>();
const clientAdaptationEpochs = new Map<string, number>();

/**
 * Immediately persist a participant's authoritative camera state + revision into Redis
 * so remote signaling pods never read a stale isCameraOn=false snapshot after join/reconnect.
 */
async function persistParticipantCameraStateToRedis(roomId: string, client: Client) {
  if (client.status !== 'active') return;
  const pData = {
    userId: client.userId,
    name: client.name,
    email: client.email,
    role: client.role,
    isMobile: client.isMobile,
    participantId: client.participantId,
    isMuted: client.isMuted,
    isCameraOn: !!client.isCameraOn,
    audioOnlyMode: client.audioOnlyMode,
    videoSuspendedReason: client.videoSuspendedReason,
    sessionGeneration: client.sessionGeneration ?? 0,
    cameraStateRev: client.cameraStateRev ?? 0,
    isHandRaised: !!client.isHandRaised,
    handRaisedAt: client.handRaisedAt ?? null,
    podId: POD_ID,
    syncedAt: Date.now()
  };
  try {
    await redis.hset(`room:${roomId}:participants`, client.participantId, JSON.stringify(pData));
    invalidateActiveRoomParticipantsCache(roomId);
  } catch (e) {
    logger.warn(`[CAMERA_SYNC] Failed immediate Redis hset for participant ${client.participantId}:`, e);
  }
}

/**
 * Clean up all media state for a participant (transports, producers, consumers).
 * Safe to call multiple times.
 */
async function cleanupParticipantMedia(client: Client, roomId: string) {
  // Close all transports owned by this client
  for (const tId of client.transports) {
    try {
      mediaController.closeTransport(tId, roomId);
    } catch (e) {
      logger.warn(`[cleanupParticipantMedia] Failed to close transport ${tId}`, e);
    }
  }
  client.transports = [];

  // Remove all producers belonging to this client from the room's producer list
  await removeRoomProducersByPredicate(roomId, (p: any) => p.participantId === client.participantId);

  // Remove all consumer references owned by this client
  for (const [consumerId, owner] of consumerOwners.entries()) {
    if (owner === client) {
      consumerOwners.delete(consumerId);
      markConsumerRecentlyClosed(consumerId);
      unregisterConsumerKeyframeStream(consumerId);
    }
  }
  if (client.connectionId) {
    clientAdaptationEpochs.delete(`${client.participantId}:${client.connectionId}`);
  }

  logger.info(`[cleanupParticipantMedia] Cleaned up media state for user ${client.userId} (participant ${client.participantId}) in room ${roomId}`);
}

async function processAdminCommand(data: any) {
  const { roomId, action, userId, slug } = data;
  const roomClients = rooms.get(roomId);
  if (!roomClients) return;

  switch (action) {
    case 'admit_user': {
      const identityKey = getParticipantIdentityKey(userId);
      const meetingInstanceId = await getActiveMeetingInstanceId(roomId, true);
      let nextAdmissionGen = 1;
      let nextStateVer = 1;
      const plainResumeToken = generateResumeToken();

      if (meetingInstanceId) {
        const existingAdm = await getMeetingAdmission(meetingInstanceId, identityKey);
        nextAdmissionGen = (existingAdm?.admissionGeneration || 0) + 1;
        nextStateVer = Math.max(existingAdm?.sessionStateVersion || 0, 0) + 1;

        const admissionRec: AdmissionRecord = {
          status: 'ACTIVE',
          admittedAt: Date.now(),
          admittedBy: data.sourceUserId || 'host',
          admissionGeneration: nextAdmissionGen,
          sessionStateVersion: nextStateVer,
          tokenHash: hashResumeToken(plainResumeToken),
          role: existingAdm?.role || 'attendee',
          name: existingAdm?.name || 'Guest',
          userId
        };
        await setMeetingAdmission(meetingInstanceId, identityKey, admissionRec);
      }

      // Find current waiting client(s) for this identity
      const matchingWaitingClients = Array.from(roomClients.values()).filter(
        c => (c.userId === userId || c.participantId === data.participantId || getParticipantIdentityKey(c.userId) === identityKey) && c.status === 'waiting'
      );

      // Select authoritative target (prefer specified participantId or most recent connection)
      const targetClient = (data.participantId ? roomClients.get(data.participantId) : null) || matchingWaitingClients.pop();

      // Clean up / fence out any other stale waiting sockets for this identity
      for (const staleClient of matchingWaitingClients) {
        if (staleClient !== targetClient) {
          try {
            staleClient.ws.close();
            roomClients.delete(staleClient.participantId);
          } catch(e){}
        }
      }

      if (targetClient && targetClient.status === 'waiting') {
        targetClient.status = 'active';
        targetClient.admissionGeneration = nextAdmissionGen;
        targetClient.sessionStateVersion = nextStateVer;
        targetClient.resumeToken = plainResumeToken;
        targetClient.meetingInstanceId = meetingInstanceId || undefined;

        if (meetingInstanceId) {
          const leaseRes = await acquireSessionLease(meetingInstanceId, identityKey, POD_ID, targetClient.connectionId || '', nextAdmissionGen);
          if (leaseRes.session) {
            targetClient.sessionGeneration = leaseRes.session.sessionGeneration;
          }
        }

        const meetingStartedAt = await getOrCreateMeetingStartedAt(roomId, true);

        targetClient.ws.send(JSON.stringify({ 
          type: 'session_status', 
          status: 'active', 
          recovered: false, 
          userId: targetClient.userId, 
          participantId: targetClient.participantId,
          name: targetClient.name, 
          role: targetClient.role,
          meetingStartedAt: meetingStartedAt || undefined,
          meetingInstanceId: meetingInstanceId || '',
          resumeToken: plainResumeToken,
          sessionGeneration: targetClient.sessionGeneration || 1,
          admissionGeneration: nextAdmissionGen,
          sessionStateVersion: nextStateVer
        }));
        
        if (slug) await executeSyncRoomStateToRedis(roomId, slug);
        broadcastToRoom(roomId, { 
          type: 'user_joined', 
          userId: targetClient.userId, 
          participantId: targetClient.participantId, 
          name: targetClient.name, 
          role: targetClient.role, 
          isMuted: targetClient.isMuted 
        }, targetClient.participantId);
        broadcastRoomState(roomId);
        sendRoomHistoryAndState(targetClient);
      }
      break;
    }
    case 'deny_user': {
      const identityKey = getParticipantIdentityKey(userId);
      const meetingInstanceId = await getActiveMeetingInstanceId(roomId, false);
      if (meetingInstanceId) {
        const existingAdm = await getMeetingAdmission(meetingInstanceId, identityKey);
        const nextAdmissionGen = (existingAdm?.admissionGeneration || 0) + 1;
        const nextStateVer = (existingAdm?.sessionStateVersion || 0) + 1;
        await setMeetingAdmission(meetingInstanceId, identityKey, {
          status: 'REMOVED',
          admittedAt: Date.now(),
          admittedBy: data.sourceUserId || 'host',
          admissionGeneration: nextAdmissionGen,
          sessionStateVersion: nextStateVer,
          role: existingAdm?.role || 'attendee',
          name: existingAdm?.name || 'Guest',
          userId
        });
      }

      for (const targetClient of roomClients.values()) {
        if (targetClient.userId === userId && targetClient.status === 'waiting') {
          targetClient.status = 'waiting';
          targetClient.ws.send(JSON.stringify({ 
            type: 'session_status', 
            recovered: false, 
            status: 'denied',
            meetingInstanceId: meetingInstanceId || '',
            sessionStateVersion: 999999
          }));
          targetClient.ws.close();
          if (meetingInstanceId) await redis.hdel(`meeting:${meetingInstanceId}:sessions`, identityKey);
          const kickTimeoutKey = `${targetClient.participantId}:${roomId}`;
          if (disconnectTimeouts.has(kickTimeoutKey)) {
            clearTimeout(disconnectTimeouts.get(kickTimeoutKey)!);
            disconnectTimeouts.delete(kickTimeoutKey);
          }
          await removeRoomProducersByPredicate(roomId, (p: any) => p.userId === userId || p.participantId === targetClient.participantId);
          const allRedisKick = await redis.hgetall(`room:${roomId}:participants`);
          const toDelKick: string[] = [targetClient.participantId];
          for (const [pId, pJson] of Object.entries(allRedisKick || {})) {
            try {
              const p = JSON.parse(pJson as string);
              if (p.userId === userId || p.participantId === targetClient.participantId) toDelKick.push(pId);
            } catch (e) {}
          }
          await redis.hdel(`room:${roomId}:participants`, ...toDelKick);
          if (targetClient.roomSlug) await executeSyncRoomStateToRedis(roomId, targetClient.roomSlug);
          broadcastRoomState(roomId);
          roomClients.delete(targetClient.participantId);
          await cleanupParticipantMedia(targetClient, roomId);
          broadcastToHosts(roomId, { type: 'waiting_room_denied', userId: targetClient.userId });
        }
      }
      break;
    }
    case 'kick_user': {
      const identityKey = getParticipantIdentityKey(userId);
      const meetingInstanceId = await getActiveMeetingInstanceId(roomId, false);
      if (meetingInstanceId) {
        const existingAdm = await getMeetingAdmission(meetingInstanceId, identityKey);
        const nextAdmissionGen = (existingAdm?.admissionGeneration || 0) + 1;
        const nextStateVer = (existingAdm?.sessionStateVersion || 0) + 1;
        await setMeetingAdmission(meetingInstanceId, identityKey, {
          status: 'REMOVED',
          admittedAt: Date.now(),
          admittedBy: data.sourceUserId || 'host',
          admissionGeneration: nextAdmissionGen,
          sessionStateVersion: nextStateVer,
          role: existingAdm?.role || 'attendee',
          name: existingAdm?.name || 'Guest',
          userId
        });
      }

      for (const targetClient of roomClients.values()) {
        if (targetClient.userId === userId && targetClient.role !== 'host') {
          roomClients.delete(targetClient.participantId);
          await cleanupParticipantMedia(targetClient, roomId);
          await prunePinnedParticipant(roomId, userId, targetClient.participantId);
          broadcastToRoom(roomId, { type: 'user_left', userId, participantId: targetClient.participantId });
          targetClient.ws.send(JSON.stringify({ 
            type: 'session_status', 
            recovered: false, 
            status: 'kicked',
            meetingInstanceId: meetingInstanceId || '',
            sessionStateVersion: 999999
          }));
          targetClient.ws.close();
          if (meetingInstanceId) await redis.hdel(`meeting:${meetingInstanceId}:sessions`, identityKey);
          const kickTimeoutKey = `${targetClient.participantId}:${roomId}`;
          if (disconnectTimeouts.has(kickTimeoutKey)) {
            clearTimeout(disconnectTimeouts.get(kickTimeoutKey)!);
            disconnectTimeouts.delete(kickTimeoutKey);
          }
          await removeRoomProducersByPredicate(roomId, (p: any) => p.userId === userId || p.participantId === targetClient.participantId);
          const allRedisKick = await redis.hgetall(`room:${roomId}:participants`);
          const toDelKick: string[] = [targetClient.participantId];
          for (const [pId, pJson] of Object.entries(allRedisKick || {})) {
            try {
              const p = JSON.parse(pJson as string);
              if (p.userId === userId || p.participantId === targetClient.participantId) toDelKick.push(pId);
            } catch (e) {}
          }
          await redis.hdel(`room:${roomId}:participants`, ...toDelKick);
          if (targetClient.roomSlug) await executeSyncRoomStateToRedis(roomId, targetClient.roomSlug);
          broadcastRoomState(roomId);
        }
      }
      break;
    }
    case 'move_to_waiting': {
      const identityKey = getParticipantIdentityKey(userId);
      const meetingInstanceId = await getActiveMeetingInstanceId(roomId, false);
      let nextAdmissionGen = 1;
      let nextStateVer = 1;
      if (meetingInstanceId) {
        const existingAdm = await getMeetingAdmission(meetingInstanceId, identityKey);
        nextAdmissionGen = (existingAdm?.admissionGeneration || 0) + 1;
        nextStateVer = (existingAdm?.sessionStateVersion || 0) + 1;
        await setMeetingAdmission(meetingInstanceId, identityKey, {
          status: 'WAITING',
          admittedAt: Date.now(),
          admittedBy: data.sourceUserId || 'host',
          admissionGeneration: nextAdmissionGen,
          sessionStateVersion: nextStateVer,
          role: existingAdm?.role || 'attendee',
          name: existingAdm?.name || 'Guest',
          userId
        });
      }

      for (const targetClient of roomClients.values()) {
        if (targetClient.userId === userId && targetClient.role !== 'host') {
          targetClient.status = 'waiting';
          targetClient.admissionGeneration = nextAdmissionGen;
          targetClient.sessionStateVersion = nextStateVer;
          targetClient.resumeToken = undefined;
          await cleanupParticipantMedia(targetClient, roomId);
          targetClient.ws.send(JSON.stringify({ 
            type: 'session_status', 
            recovered: false, 
            status: 'waiting',
            meetingInstanceId: meetingInstanceId || '',
            admissionGeneration: nextAdmissionGen,
            sessionStateVersion: nextStateVer
          }));
          if (meetingInstanceId) await redis.hdel(`meeting:${meetingInstanceId}:sessions`, identityKey);
          await removeRoomProducersByPredicate(roomId, (p: any) => p.userId === userId || p.participantId === targetClient.participantId);
          const allRedisWait = await redis.hgetall(`room:${roomId}:participants`);
          const toDelWait: string[] = [targetClient.participantId];
          for (const [pId, pJson] of Object.entries(allRedisWait || {})) {
            try {
              const p = JSON.parse(pJson as string);
              if (p.userId === userId || p.participantId === targetClient.participantId) toDelWait.push(pId);
            } catch (e) {}
          }
          await redis.hdel(`room:${roomId}:participants`, ...toDelWait);
          if (targetClient.roomSlug) await executeSyncRoomStateToRedis(roomId, targetClient.roomSlug);
          broadcastToRoom(roomId, { type: 'user_left', userId, participantId: targetClient.participantId }, targetClient.participantId);
          broadcastToHosts(roomId, {
            type: 'waiting_room_request',
            userId: targetClient.userId,
            participantId: targetClient.participantId,
            name: targetClient.name,
          });
          broadcastRoomState(roomId);
        }
      }
      break;
    }
    case 'end_meeting': {
      const meetingInstanceId = data.meetingInstanceId || await getActiveMeetingInstanceId(roomId, false);
      const endedStartedAt = data.startedAtMs ?? await getOrCreateMeetingStartedAt(roomId, false).catch(() => null);
      // Persist final real-time metrics snapshot (deduplicated across pods via Redis lock)
      await MeetingMetricsService.flushMeetingMetricsToDb(slug || roomId, {
        meetingInstanceId,
        startedAtMs: endedStartedAt,
        endedAtMs: Date.now(),
      }).catch((e: any) => logger.warn('MeetingMetrics flush error on end_meeting', e));
      if (meetingInstanceId) {
        await closeActiveMeetingInstance(roomId, meetingInstanceId);
        redis.del(`meeting:${meetingInstanceId}:sessions`).catch((e: any) => logger.warn('Redis del error', e));
        redis.del(`meeting:${meetingInstanceId}:admissions`).catch((e: any) => logger.warn('Redis del error', e));
        redis.del(`meeting:${meetingInstanceId}:settings`).catch((e: any) => logger.warn('Redis del error', e));
      }
      rooms.delete(roomId);
      cleanupRoomData(roomId);
      redis.del(`room:${roomId}:producers`).catch((e: any) => logger.warn('Redis del error', e));
      redis.del(`room:${roomId}:participants`).catch((e: any) => logger.warn('Redis del error', e));
      redis.del(`room:${roomId}:pinned`).catch((e: any) => logger.warn('Redis del error', e));
      roomPinnedCache.delete(roomId);
      if (slug) redis.del(`room:${slug}:participants`).catch((e: any) => logger.warn('Redis del error', e));
      roomAdmissions.delete(roomId);
      mediaController.cleanupAudioObserver(roomId);
      if (slug) redis.del(`room:${slug}:pod`).catch((e: any) => logger.warn('Redis del error', e));
      if (slug) executeSyncRoomStateToRedis(roomId, slug);
      
      mediaController.closeRouter(roomId);
      roomSettingsMap.delete(roomId);

      for (const [id, c] of roomClients.entries()) {
        try {
          c.ws.send(JSON.stringify({ type: 'session_status', recovered: false, status: 'ended', sessionStateVersion: 999999 }));
        } catch(e) {}
        
        if (disconnectTimeouts.has(`${c.participantId}:${roomId}`)) {
          clearTimeout(disconnectTimeouts.get(`${c.participantId}:${roomId}`)!);
          disconnectTimeouts.delete(`${c.participantId}:${roomId}`);
        }
        if (disconnectTimeouts.has(`${c.userId}:${roomId}`)) {
          clearTimeout(disconnectTimeouts.get(`${c.userId}:${roomId}`)!);
          disconnectTimeouts.delete(`${c.userId}:${roomId}`);
        }

        cleanupParticipantMedia(c, roomId).catch(e => logger.warn('cleanupParticipantMedia on end_meeting', e));
        try { c.ws.close(); } catch(e) {}
      }
      
      // Stop and finalize active recording
      try {
        const activeRec = await db.recording.findFirst({
          where: {
            OR: [
              { roomId },
              { room: { slug: roomId } }
            ],
            status: { in: ['starting', 'recording'] }
          },
          orderBy: { createdAt: 'desc' }
        });
        if (activeRec) {
          await setRecordingControlState(activeRec.id, 'STOP_REQUESTED', 'ANY');
          await db.recording.updateMany({
            where: { id: activeRec.id, status: { in: ['starting', 'recording'] } },
            data: { status: 'stopping', endedAt: new Date() }
          });
          redis.publish(`recorder:stop:${activeRec.id}`, JSON.stringify({ reason: 'meeting_ended', recordingId: activeRec.id })).catch((e: any) => logger.error("Failed to stop recording on end_meeting", e));
        }
      } catch (recErr) {
        logger.error('Error stopping recording on end_meeting', recErr);
      }
      
      db.liveStream.findMany({ where: { roomId, status: { in: ['live', 'processing'] } } })
        .then((streams: { id: string }[]) => {
          for (const stream of streams) {
            redis.publish(`streamer:stop:${stream.id}`, 'stop').catch((e: unknown) => logger.error(`Failed to stop stream ${stream.id}`, e));
          }
        })
        .catch((e: unknown) => logger.error("Failed to fetch streams to stop on end_meeting", e));

      generateMeetingSummary(roomId, meetingInstanceId, endedStartedAt).catch(e => logger.error(e));
      break;
    }
    case 'change_role': {
      const meetingInstanceId = await getActiveMeetingInstanceId(roomId, false);
      for (const targetClient of roomClients.values()) {
        if ((targetClient.userId === data.userId || targetClient.participantId === data.userId) && data.newRole && targetClient.userId !== data.sourceUserId) {
          if (meetingInstanceId) {
            const identityKey = getParticipantIdentityKey(targetClient.userId);
            const roleRes = await updateMeetingAdmissionRole(meetingInstanceId, identityKey, data.newRole);
            if (!roleRes.success) {
              logger.warn(`Failed to update admission role for ${targetClient.userId}: ${roleRes.reason}`);
              continue;
            }
          }
          targetClient.role = data.newRole;
          logger.info(`Host ${data.sourceUserId} changed role of ${targetClient.userId} (${targetClient.participantId}) to ${data.newRole}`);
          broadcastToRoom(roomId, { 
            type: 'role_changed', 
            userId: targetClient.userId, 
            participantId: targetClient.participantId,
            role: targetClient.role 
          });
          if (data.slug) {
            await executeSyncRoomStateToRedis(roomId, data.slug);
          }
          broadcastRoomState(roomId);
          // KV1-PLS-116: Immediately sync queued waiting-room participants to newly promoted hosts/co-hosts
          sendQueuedWaitingUsersToClient(roomId, targetClient);
        }
      }
      break;
    }
    case 'force_mute': {
      const broadcastForceMute = async (predicate: (c: Client) => boolean) => {
        for (const [id, c] of roomClients.entries()) {
          if (c.status === 'active' && predicate(c)) {
            c.ws.send(JSON.stringify({ type: 'force_mute', reason: 'host_action' }));
          }
        }
      };

      if (data.userId) {
        broadcastForceMute(c => c.userId === data.userId);
      } else if (data.target === 'all') {
        broadcastForceMute(c => c.userId !== data.sourceUserId);
      } else if (data.target === 'all_except_hosts') {
        broadcastForceMute(c => c.userId !== data.sourceUserId && c.role !== 'host');
      } else if (data.target === 'all_except_presenters') {
        const activeProducers = await getRoomProducers(roomId);
        const screenSharerUserIds = new Set<string>();
        const screenSharerParticipantIds = new Set<string>();
        for (const p of activeProducers) {
          const isScreen = p.kind === 'video' && (p.appData?.source === 'screen' || p.source === 'screen');
          if (isScreen) {
            if (p.userId) screenSharerUserIds.add(p.userId);
            if (p.participantId) screenSharerParticipantIds.add(p.participantId);
          }
        }
        await broadcastForceMute(c =>
          c.role !== 'bot' &&
          c.role !== 'recorder' &&
          !screenSharerUserIds.has(c.userId) &&
          !screenSharerParticipantIds.has(c.participantId)
        );
      }
      break;
    }
    case 'lower_hand': {
      let changed = false;
      let slugToSync: string | undefined;
      for (const [, c] of roomClients.entries()) {
        if (
          c.status === 'active' &&
          c.isHandRaised &&
          ((data.targetParticipantId && c.participantId === data.targetParticipantId) ||
            (data.targetUserId && c.userId === data.targetUserId))
        ) {
          c.isHandRaised = false;
          c.handRaisedAt = null;
          slugToSync = c.roomSlug;
          changed = true;
          broadcastToRoom(roomId, {
            type: 'hand_raise',
            actionType: 'hand_raise',
            roomId,
            userId: c.userId,
            participantId: c.participantId,
            senderParticipantId: c.participantId,
            isHandRaised: false,
            handRaisedAt: null,
            loweredByHost: true,
            broadcastAt: new Date().toISOString()
          });
        }
      }
      if (changed && slugToSync) {
        syncRoomStateToRedis(roomId, slugToSync);
      }
      break;
    }
    case 'lower_all_hands': {
      let changed = false;
      let slugToSync: string | undefined;
      for (const [, c] of roomClients.entries()) {
        if (c.status === 'active' && c.isHandRaised) {
          c.isHandRaised = false;
          c.handRaisedAt = null;
          slugToSync = c.roomSlug;
          changed = true;
          broadcastToRoom(roomId, {
            type: 'hand_raise',
            actionType: 'hand_raise',
            roomId,
            userId: c.userId,
            participantId: c.participantId,
            senderParticipantId: c.participantId,
            isHandRaised: false,
            handRaisedAt: null,
            loweredByHost: true,
            broadcastAt: new Date().toISOString()
          });
        }
      }
      if (changed && slugToSync) {
        syncRoomStateToRedis(roomId, slugToSync);
      }
      break;
    }
    case 'ask_to_unmute': {
      for (const [id, c] of roomClients.entries()) {
        if (c.status === 'active' && c.userId === data.userId) {
          c.micExemption = true;
          c.ws.send(JSON.stringify({ type: 'ask_to_unmute', hostName: data.hostName || 'The host' }));
          break;
        }
      }
      break;
    }
    case 'force_video_off': {
      const broadcastForceVideoOff = async (predicate: (c: Client) => boolean) => {
        for (const [id, c] of roomClients.entries()) {
          if (c.status === 'active' && predicate(c)) {
            c.ws.send(JSON.stringify({ type: 'force_video_off', reason: 'host_action' }));
          }
        }
      };

      if (data.userId) {
        broadcastForceVideoOff(c => c.userId === data.userId);
      } else if (data.target === 'all') {
        broadcastForceVideoOff(c => c.userId !== data.sourceUserId);
      } else if (data.target === 'all_except_hosts') {
        broadcastForceVideoOff(c => c.role !== 'host' && c.role !== 'co-host');
      } else {
        broadcastForceVideoOff(c => c.role !== 'host');
      }
      break;
    }
    case 'stop_all_participant_screen_shares': {
      let stoppedCount = 0;
      const producersObj = await redis.hgetall(`room:${roomId}:producers`);
      for (const [pid, pStr] of Object.entries(producersObj)) {
          const p = JSON.parse(pStr as string);
          const isScreen = p.kind === 'video' && (p.appData?.source === 'screen' || p.source === 'screen');
          if (isScreen) {
              const ownerClient = roomClients?.get(p.participantId) || Array.from(roomClients?.values() || []).find(c => c.userId === p.userId);
              const authoritativeRole = ownerClient?.role || p.role || 'attendee';
              if (authoritativeRole !== 'host' && authoritativeRole !== 'co-host' && authoritativeRole !== 'admin') {
                  try { await mediaController.closeProducer(pid, roomId); } catch(e){}
                  await redis.hdel(`room:${roomId}:producers`, pid);
                  stoppedCount++;
                  broadcastToRoom(roomId, {
                    type: 'screen_share_stopped',
                    actionType: 'screen_share_stopped',
                    producerId: pid,
                    participantId: p.participantId,
                    userId: p.userId
                  });
                  logger.info(`[AUDIT] SCREEN_SHARE_STOPPED_BY_HOST | Room: ${roomId} | Target: ${p.userId} (${authoritativeRole}) | Producer: ${pid}`);
              }
          }
      }
      logger.info(`[AUDIT] ALL_NON_HOST_SCREEN_SHARES_STOPPED | Room: ${roomId} | Stopped: ${stoppedCount}`);
      
      const hostClient = Array.from(roomClients.values()).find(c => c.userId === data.sourceUserId);
      if (hostClient) {
        hostClient.ws.send(JSON.stringify({ type: 'stop_all_participant_screen_shares_result', stoppedCount }));
      }
      break;
    }
    case 'admit_all': {
      const currentSettings = roomSettingsMap.get(roomId) || getDefaultRoomSettings();
      if (!currentSettings.bypassWaitingRoom) {
        roomSettingsMap.set(roomId, { ...currentSettings, bypassWaitingRoom: true });
      }
      const meetingInstanceId = await getActiveMeetingInstanceId(roomId, true);
      for (const [id, c] of roomClients.entries()) {
        if (c.status === 'waiting') {
          const identityKey = getParticipantIdentityKey(c.userId);
          const plainResumeToken = generateResumeToken();
          let nextAdmissionGen = 1;
          let nextStateVer = 1;
          if (meetingInstanceId) {
            const existingAdm = await getMeetingAdmission(meetingInstanceId, identityKey);
            nextAdmissionGen = (existingAdm?.admissionGeneration || 0) + 1;
            nextStateVer = Math.max(existingAdm?.sessionStateVersion || 0, 0) + 1;

            const admissionRec: AdmissionRecord = {
              status: 'ACTIVE',
              admittedAt: Date.now(),
              admittedBy: data.sourceUserId || 'host',
              admissionGeneration: nextAdmissionGen,
              sessionStateVersion: nextStateVer,
              tokenHash: hashResumeToken(plainResumeToken),
              role: c.role || 'attendee',
              name: c.name || 'Guest',
              userId: c.userId
            };
            await setMeetingAdmission(meetingInstanceId, identityKey, admissionRec);
            await acquireSessionLease(meetingInstanceId, identityKey, POD_ID, c.connectionId || '', nextAdmissionGen);
          }

          c.status = 'active';
          c.admissionGeneration = nextAdmissionGen;
          c.sessionStateVersion = nextStateVer;
          c.resumeToken = plainResumeToken;
          c.meetingInstanceId = meetingInstanceId || undefined;

          const meetingStartedAt = await getOrCreateMeetingStartedAt(roomId, true);

          c.ws.send(JSON.stringify({ 
            type: 'session_status', 
            status: 'active', 
            recovered: false, 
            userId: c.userId, 
            participantId: c.participantId,
            name: c.name, 
            role: c.role,
            meetingStartedAt: meetingStartedAt || undefined,
            meetingInstanceId: meetingInstanceId || '',
            resumeToken: plainResumeToken,
            sessionGeneration: c.sessionGeneration || 1,
            admissionGeneration: nextAdmissionGen,
            sessionStateVersion: nextStateVer
          }));
          broadcastToRoom(roomId, {
            type: 'user_joined',
            userId: c.userId,
            participantId: c.participantId,
            name: c.name,
            role: c.role,
            isMobile: c.isMobile,
            isMuted: c.isMuted
          });
          sendRoomHistoryAndState(c);
        }
      }
      if (slug) await executeSyncRoomStateToRedis(roomId, slug);
      broadcastToHosts(roomId, { type: 'waiting_room_admitted_all' });
      broadcastRoomState(roomId);
      break;
    }
    case 'deny_all': {
      let deniedAny = false;
      for (const [id, c] of Array.from(roomClients.entries())) {
        if (c.status === 'waiting') {
          c.ws.send(JSON.stringify({ type: 'error', message: 'You have been denied entry to this room.' }));
          c.ws.close();
          roomClients.delete(id);
          deniedAny = true;
        }
      }
      if (deniedAny) {
        broadcastToHosts(roomId, { type: 'waiting_room_denied_all' });
      }
      break;
    }
  }
}

async function cleanupRoomData(roomId: string) {
  try {
    // 1. Close any active polls
    await db.meetingPoll.updateMany({
      where: { roomId, isActive: true },
      data: { isActive: false }
    });

    // 2. Check if chat persistence is enabled
    const room = await db.room.findUnique({
      where: { id: roomId },
      select: { persistChat: true }
    });

    // If persistChat is explicitly false, delete all chat messages
    if (room && room.persistChat === false) {
      const { count } = await db.chatMessage.deleteMany({
        where: { roomId }
      });
      logger.info(`Cleared ${count} chat messages for room ${roomId} (persistChat=false).`);
    }

    // 3. Clear Redis cache so new sessions don't load old history
    await invalidateRoomHistoryCache(roomId);
    
    // Clear screen share permission keys
    await redis.del(`room:${roomId}:permissions`);
    await redis.del(`room:${roomId}:participantPermissions`);

    // 4. Clear memory state for eCinema & bounded PLI rate limiter
    roomECinema.delete(roomId);
    roomECinemaState.delete(roomId);
    clearRoomKeyframeRateLimits(roomId);
  } catch (error) {
    logger.error(`Error during cleanupRoomData for room ${roomId}:`, error);
  }
}

async function asyncWithRetry<T>(
  operation: () => Promise<T>,
  onFail: (err: any) => void,
  maxRetries = 3
): Promise<T | void> {
  let attempt = 0;
  while (attempt < maxRetries) {
    try {
      return await operation();
    } catch (e) {
      attempt++;
      if (attempt >= maxRetries) {
        onFail(e);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, attempt * 500));
    }
  }
}
const activeRoomParticipantsCache = new Map<string, { participants: Array<{ userId: string, participantId: string, name: string, role: string, isMobile: boolean, isCameraOn?: boolean, isMuted: boolean, audioOnlyMode?: boolean, videoSuspendedReason?: 'network' }>; expiresAt: number }>();
const inFlightActiveRoomParticipants = new Map<string, Promise<Array<{ userId: string, participantId: string, name: string, role: string, isMobile: boolean, isCameraOn?: boolean, isMuted: boolean, audioOnlyMode?: boolean, videoSuspendedReason?: 'network' }>>>();
const ACTIVE_PARTICIPANTS_CACHE_TTL_MS = 1500;

/**
 * Compute pod-local Node.js CPU load percentage from a `process.cpuUsage()` delta.
 * Unlike `os.loadavg()` (which reports host-wide load across all containers on a shared K8s node),
 * this measures only this signaling pod's own process CPU and gates overload (>85%) on actual
 * event-loop lag (>=250ms) so healthy pods never trigger false-positive 503 rejections.
 */
export function computeEffectivePodCpuLoad(
  cpuDelta: { user: number; system: number },
  elapsedMs: number,
  loopLagMs: number
): number {
  const cpuTimeMs = ((cpuDelta?.user || 0) + (cpuDelta?.system || 0)) / 1000;
  const rawProcessCpuPct = Math.min((cpuTimeMs / Math.max(elapsedMs, 1)) * 100, 100);
  if (loopLagMs < 250) {
    return Math.min(rawProcessCpuPct, 85);
  }
  return rawProcessCpuPct;
}

export function invalidateActiveRoomParticipantsCache(roomId: string) {
  activeRoomParticipantsCache.delete(roomId);
}

export async function getActiveRoomParticipants(roomId: string, options?: { throwOnError?: boolean }) {
  const nowCheck = Date.now();
  const cachedRoster = activeRoomParticipantsCache.get(roomId);
  if (cachedRoster && cachedRoster.expiresAt > nowCheck && cachedRoster.participants.length > 50) {
    return cachedRoster.participants;
  }

  // Coalesce concurrent Redis fetches for the same room to prevent cache-stampede HGETALL storms
  const existingFlight = inFlightActiveRoomParticipants.get(roomId);
  if (existingFlight) {
    try {
      return await existingFlight;
    } catch (e) {
      if (options?.throwOnError) throw e;
      return [];
    }
  }

  const fetchPromise = (async () => {
    const activeParticipants: Array<{ userId: string, participantId: string, name: string, role: string, isMobile: boolean, isCameraOn?: boolean, isMuted: boolean, audioOnlyMode?: boolean, videoSuspendedReason?: 'network' }> = [];
    const meetingInstanceId = await getActiveMeetingInstanceId(roomId, false);
    const globalParticipantsHash = await redis.hgetall(`room:${roomId}:participants`);

    // If no active meeting instance exists, only return currently connected active local clients
    if (!meetingInstanceId) {
      const localClients = rooms.get(roomId);
      if (localClients && localClients.size > 0) {
        for (const c of localClients.values()) {
          if (c.status === 'active' && c.ws.readyState === WebSocket.OPEN) {
            activeParticipants.push({
              userId: c.userId,
              participantId: c.participantId,
              name: c.name,
              role: c.role,
              isMobile: c.isMobile,
              isCameraOn: c.isCameraOn,
              isMuted: c.isMuted
            });
          }
        }
      }
      return activeParticipants;
    }

    // Fetch active session leases and durable admissions in this meeting instance
    const activeSessions = await redis.hgetall(`meeting:${meetingInstanceId}:sessions`);
    const admissionsHash = await redis.hgetall(`meeting:${meetingInstanceId}:admissions`);
    const activeIdentityKeys = new Set<string>();
    const staleSessionKeys: string[] = [];
    const nowMs = Date.now();
    for (const [idKey] of Object.entries(activeSessions || {})) {
      let isAdmissionValid = true;
      const admStr = admissionsHash?.[idKey];
      if (admStr) {
        try {
          const adm = JSON.parse(admStr as string);
          if (adm.status === 'LEFT' || adm.status === 'REMOVED' || adm.status === 'WAITING' || adm.status === 'DENIED') {
            isAdmissionValid = false;
          } else if (adm.disconnectedAt && (nowMs - adm.disconnectedAt > 30000)) {
            isAdmissionValid = false;
          }
        } catch (e) {}
      }
      if (isAdmissionValid) {
        activeIdentityKeys.add(idKey);
      } else {
        staleSessionKeys.push(idKey);
      }
    }
    if (staleSessionKeys.length > 0) {
      await redis.hdel(`meeting:${meetingInstanceId}:sessions`, ...staleSessionKeys);
    }
    const localClients = rooms.get(roomId);
    const toDelete: string[] = [];
    const seenUserIds = new Set<string>();
    const seenParticipantIds = new Set<string>();

    // Sort or prioritize local active clients first so most recent active connection wins
    const entries = Object.entries(globalParticipantsHash || {});
    entries.sort(([pIdA], [pIdB]) => {
      const lcA = localClients?.get(pIdA);
      const isLocalA = (lcA?.status === 'active' && lcA?.ws.readyState === WebSocket.OPEN) ? 1 : 0;
      const lcB = localClients?.get(pIdB);
      const isLocalB = (lcB?.status === 'active' && lcB?.ws.readyState === WebSocket.OPEN) ? 1 : 0;
      return isLocalB - isLocalA;
    });

    for (const [pId, pStr] of entries) {
      try {
        const p = JSON.parse(pStr as string);
        const idKey = getParticipantIdentityKey(p.userId);
        const lc = localClients?.get(p.participantId);
        const isLocalActive = !!(lc && lc.status === 'active' && lc.ws.readyState === WebSocket.OPEN);
        const isRecentlySynced = typeof p.syncedAt === 'number' && (nowMs - p.syncedAt < 90000);

        if ((activeIdentityKeys.has(idKey) || isLocalActive || isRecentlySynced) && !seenUserIds.has(p.userId) && !seenParticipantIds.has(p.participantId)) {
          seenUserIds.add(p.userId);
          seenParticipantIds.add(p.participantId);
          // HF003.1: Overlay live in-memory camera state for locally active clients so a debounced
          // Redis snapshot (e.g. isCameraOn=false written on reconnect) never overwrites live video state.
          activeParticipants.push(
            isLocalActive && lc
              ? {
                  ...p,
                  isCameraOn: lc.isCameraOn,
                  audioOnlyMode: lc.audioOnlyMode,
                  videoSuspendedReason: lc.videoSuspendedReason,
                  sessionGeneration: lc.sessionGeneration ?? p.sessionGeneration ?? 0,
                  cameraStateRev: lc.cameraStateRev ?? p.cameraStateRev ?? 0,
                }
              : p
          );
        } else {
          // Stale ghost participant from previous connection / ungraceful disconnect
          toDelete.push(pId);
        }
      } catch (e) {
        toDelete.push(pId);
      }
    }

    if (toDelete.length > 0) {
      await redis.hdel(`room:${roomId}:participants`, ...toDelete);
      const deletedPidSet = new Set(toDelete);
      await removeRoomProducersByPredicate(roomId, (p: any) => deletedPidSet.has(p.participantId));
      logger.info(`[PRESENCE] Purged ${toDelete.length} stale ghost participants from room ${roomId}`);
    }

    activeRoomParticipantsCache.set(roomId, {
      participants: activeParticipants,
      expiresAt: Date.now() + ACTIVE_PARTICIPANTS_CACHE_TTL_MS,
    });

    return activeParticipants;
  })();

  inFlightActiveRoomParticipants.set(roomId, fetchPromise);
  try {
    return await fetchPromise;
  } catch (e) {
    logger.error('Failed to get active room participants from Redis', e);
    if (options?.throwOnError) throw e;
    return [];
  } finally {
    inFlightActiveRoomParticipants.delete(roomId);
  }
}

/**
 * O(1)-first check for whether a room has zero active human participants globally.
 * Avoids full Redis HGETALL scans on every leave/disconnect and NEVER returns true
 * on a transient Redis error (preventing false room wipes during Redis restarts).
 */
export async function isRoomGloballyEmpty(roomId: string): Promise<boolean> {
  const localClients = rooms.get(roomId);
  if (localClients && localClients.size > 0) {
    for (const c of localClients.values()) {
      if (
        c.status === 'active' &&
        c.ws.readyState === WebSocket.OPEN &&
        c.role !== 'recorder' &&
        !c.role?.includes('recorder') &&
        c.role !== 'bot' &&
        !c.name?.toLowerCase().includes('recorder')
      ) {
        return false;
      }
    }
  }

  try {
    if (typeof (redis as any).hlen === 'function') {
      const totalCount = await (redis as any).hlen(`room:${roomId}:participants`);
      if (typeof totalCount === 'number' && totalCount > 5) {
        return false;
      }
    }
  } catch (e) {
    logger.warn(`[PRESENCE] Redis hlen failed while checking if room ${roomId} is empty; assuming non-empty.`, e);
    return false;
  }

  try {
    const activeParticipants = await getActiveRoomParticipants(roomId, { throwOnError: true });
    const activeHumans = activeParticipants.filter(
      p => p.role !== 'recorder' && !p.role?.includes('recorder') && p.role !== 'bot' && !(p as any).isBot && !(p as any).isRecorder && !p.name?.toLowerCase().includes('recorder')
    );
    return activeHumans.length === 0;
  } catch (e) {
    logger.warn(`[PRESENCE] Redis error while checking if room ${roomId} is empty; assuming non-empty.`, e);
    return false;
  }
}




export interface RoomSettings extends LargeRoomSettings {
  micLocked: boolean;
  videoLocked: boolean;
  chatLocked: boolean;
  bypassWaitingRoom: boolean;
  networkDetectionEnabled?: boolean;
  poorNetworkRttMs?: number;
  poorNetworkLossPercent?: number;
  poorNetworkJitterMs?: number;
  networkWindowSize?: number;
  networkMonitorIntervalMs?: number;
}

export function getDefaultRoomSettings(): RoomSettings {
  return {
    micLocked: false,
    videoLocked: false,
    chatLocked: false,
    bypassWaitingRoom: false,
    ...validateLargeRoomConfig({}),
  };
}
export const roomSettingsMap = new Map<string, RoomSettings>();

export const LARGE_ROSTER_BROADCAST_THRESHOLD = 500;

export function buildParticipantsListPayload(roomId: string, activeParticipants: any[], includeParticipantId?: string) {
  const totalParticipantCount = activeParticipants.length;
  if (totalParticipantCount < LARGE_ROSTER_BROADCAST_THRESHOLD) {
    return {
      type: 'participants_list',
      participants: activeParticipants,
      totalParticipantCount,
      audienceCount: 0,
      isLargeRoomRosterTruncated: false,
    };
  }

  const settings = roomSettingsMap.get(roomId);
  const promotedSet = new Set(settings?.promotedSpeakers || []);
  const requestSet = new Set(settings?.speakerRequests || []);

  const prioritized: any[] = [];
  const seenIds = new Set<string>();

  for (const p of activeParticipants) {
    const pid = p.participantId || p.id;
    const isPriority =
      ['host', 'co-host', 'admin', 'presenter', 'speaker'].includes(p.role) ||
      promotedSet.has(pid) ||
      promotedSet.has(p.userId) ||
      requestSet.has(pid) ||
      requestSet.has(p.userId) ||
      !p.isMuted ||
      !!p.isCameraOn ||
      !!p.isHandRaised ||
      (includeParticipantId && pid === includeParticipantId);

    if (isPriority) {
      prioritized.push(p);
      seenIds.add(pid);
    }
  }

  for (const p of activeParticipants) {
    if (prioritized.length >= 100) break;
    const pid = p.participantId || p.id;
    if (!seenIds.has(pid)) {
      prioritized.push(p);
      seenIds.add(pid);
    }
  }

  return {
    type: 'participants_list',
    participants: prioritized,
    totalParticipantCount,
    audienceCount: Math.max(0, totalParticipantCount - prioritized.length),
    isLargeRoomRosterTruncated: true,
  };
}

const roomStateDebounceTimers = new Map<string, NodeJS.Timeout>();

export function broadcastRoomState(roomId: string) {
  if (roomStateDebounceTimers.has(roomId)) return;

  const timer = setTimeout(async () => {
    roomStateDebounceTimers.delete(roomId);
    const activeParticipants = await getActiveRoomParticipants(roomId);
    logger.info(`[PRESENCE] Broadcasting authoritative room state for ${roomId}. Participants: ${activeParticipants.length}`);
    const payload = buildParticipantsListPayload(roomId, activeParticipants);
    logger.info(`[PRESENCE] Broadcasting authoritative room state for ${roomId}. Participants: ${activeParticipants.length} (sent=${payload.participants.length}, truncated=${payload.isLargeRoomRosterTruncated})`);
    broadcastToRoom(roomId, payload);
  }, 1000);

  roomStateDebounceTimers.set(roomId, timer);
}

export function broadcastToRoom(roomId: string, message: any, excludeParticipantId?: string) {
  const pub = redis.publish('signaling:room:broadcast', JSON.stringify({
    roomId,
    message,
    excludeParticipantId,
    isHostOnly: false
  }));
  if (pub && typeof (pub as any).catch === 'function') {
    (pub as any).catch((e: any) => logger.error(`Failed to broadcastToRoom for ${roomId}`, e));
  }
}

export function internalBroadcastToRoom(roomId: string, message: any, excludeParticipantId?: string) {
  const roomClients = rooms.get(roomId);
  if (!roomClients) return;

  const payload = JSON.stringify(message);
  const clientsArr = Array.from(roomClients.entries());
  const CHUNK_SIZE = 500;
  
  let currentIndex = 0;
  
  function processChunk() {
    const end = Math.min(currentIndex + CHUNK_SIZE, clientsArr.length);
    for (let i = currentIndex; i < end; i++) {
      const [id, client] = clientsArr[i];
      if (id !== excludeParticipantId && client.status === 'active' && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(payload);
      }
    }
    
    currentIndex = end;
    if (currentIndex < clientsArr.length) {
      setImmediate(processChunk);
    }
  }
  
  processChunk();
}

export function broadcastToHosts(roomId: string, message: any) {
  const pub = redis.publish('signaling:room:broadcast', JSON.stringify({
    roomId,
    message,
    isHostOnly: true
  }));
  if (pub && typeof (pub as any).catch === 'function') {
    (pub as any).catch((e: any) => logger.error(`Failed to broadcastToHosts for ${roomId}`, e));
  }
}

export function internalBroadcastToHosts(roomId: string, message: any) {
  const roomClients = rooms.get(roomId);
  if (!roomClients) return;

  const payload = JSON.stringify(message);
  const clientsArr = Array.from(roomClients.entries());
  const CHUNK_SIZE = 500;
  let sentToHost = false;
  let currentIndex = 0;

  function processChunk() {
    const end = Math.min(currentIndex + CHUNK_SIZE, clientsArr.length);
    for (let i = currentIndex; i < end; i++) {
      const [id, client] = clientsArr[i];
      if ((client.role === 'host' || client.role === 'co-host') && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(payload);
        logger.info(`Sent waiting_room_request to host/co-host ${client.userId}`);
        sentToHost = true;
      }
    }
    
    currentIndex = end;
    if (currentIndex < clientsArr.length) {
      setImmediate(processChunk);
    } else if (!sentToHost) {
      logger.warn(`Tried to broadcast to hosts in room ${roomId}, but no active hosts or co-hosts were found!`);
    }
  }
  
  processChunk();
}

export function sendQueuedWaitingUsersToClient(roomId: string, client: Client) {
  if (client.role !== 'host' && client.role !== 'co-host') return;
  if (client.ws.readyState !== WebSocket.OPEN) return;

  const roomClients = rooms.get(roomId);
  if (!roomClients) return;

  for (const c of roomClients.values()) {
    if (c.status === 'waiting') {
      client.ws.send(JSON.stringify({
        type: 'waiting_room_request',
        userId: c.userId,
        participantId: c.participantId,
        name: c.name,
      }));
    }
  }
}

export function findClientInRoom(roomId: string, targetIdentifier: string): Client | undefined {
  const roomClients = rooms.get(roomId);
  if (!roomClients) return undefined;

  // 1. Direct map key lookup (fast path)
  const byKey = roomClients.get(targetIdentifier);
  if (byKey) return byKey;

  // 2. Search by participantId, userId, or identityKey
  const targetIdentityKey = getParticipantIdentityKey(targetIdentifier);
  for (const client of roomClients.values()) {
    if (
      client.participantId === targetIdentifier ||
      client.userId === targetIdentifier ||
      getParticipantIdentityKey(client.userId) === targetIdentityKey
    ) {
      return client;
    }
  }

  return undefined;
}

export function internalSendPrivateMessage(roomId: string, targetIdentifier: string, message: any): boolean {
  const targetClient = findClientInRoom(roomId, targetIdentifier);
  if (targetClient && targetClient.ws.readyState === WebSocket.OPEN) {
    targetClient.ws.send(JSON.stringify(message));
    logger.info(`[CHAT] Delivered private chat message to target ${targetIdentifier} (userId: ${targetClient.userId}, participantId: ${targetClient.participantId}) in room ${roomId}`);
    return true;
  }
  return false;
}

export function sendPrivateChatMessage(roomId: string, targetIdentifier: string, message: any) {
  // 1. Deliver locally if target is connected to this pod
  internalSendPrivateMessage(roomId, targetIdentifier, message);

  // 2. Publish to Redis so all other pods in cluster also attempt delivery
  redis.publish('signaling:room:broadcast', JSON.stringify({
    roomId,
    targetUserId: targetIdentifier,
    message
  })).catch((e: any) => logger.error('Failed to publish private chat message to Redis', e));
}


export async function sendRoomHistoryAndState(client: Client) {
  const { ws, roomId, roomCreatedDate, participantId, userId } = client;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;

  try {
    const meetingStartedAt = await getOrCreateMeetingStartedAt(roomId, false);
    if (meetingStartedAt && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'meeting_started_at', meetingStartedAt }));
    }

    const activeParticipants = await getActiveRoomParticipants(roomId);
    ws.send(JSON.stringify(buildParticipantsListPayload(roomId, activeParticipants, participantId)));

    const history = await getOrLoadRoomHistory(roomId, roomCreatedDate, participantId, userId);
    
    if (ws.readyState === WebSocket.OPEN && history) {
      // Filter chat history for private messages intended for or sent by this user
      const filteredChatHistory = history.chatHistory.filter((msg: any) => {
        return !msg.isPrivate || 
          msg.targetUserId === participantId || 
          msg.targetUserId === userId || 
          msg.userId === userId ||
          msg.senderParticipantId === participantId;
      });
      
      ws.send(JSON.stringify({ type: 'chat_history', messages: filteredChatHistory }));
      ws.send(JSON.stringify({ type: 'poll_history', polls: history.pollHistory }));
      ws.send(JSON.stringify({ type: 'qa_history', messages: history.qaHistory }));
      if (history.noteHistory) {
        ws.send(JSON.stringify({ type: 'note_history', content: history.noteHistory.content }));
      }
    }

    const settings = roomSettingsMap.get(roomId);
    if (settings && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'room_settings_updated', settings }));
    }

    if (ws.readyState === WebSocket.OPEN) {
      const pinnedParticipants = await getPinnedParticipants(roomId);
      if (pinnedParticipants.length > 0) {
        ws.send(JSON.stringify({
          type: 'pinned_participants_updated',
          pinnedParticipants,
        }));
      }
    }

    if (ws.readyState === WebSocket.OPEN) {
      let eCinemaLink = roomECinema.get(roomId);
      if (!eCinemaLink) {
        eCinemaLink = await redis.get(`room:${roomId}:ecinema:link`) || null;
        if (eCinemaLink) roomECinema.set(roomId, eCinemaLink);
      }

      if (eCinemaLink) {
        ws.send(JSON.stringify({ type: 'ecinema_update', link: eCinemaLink }));
        
        let eState = roomECinemaState.get(roomId);
        if (!eState) {
          const rawState = await redis.get(`room:${roomId}:ecinema:state`);
          if (rawState) {
            try {
              eState = JSON.parse(rawState);
              if (eState) roomECinemaState.set(roomId, eState);
            } catch (e) {}
          }
        }

        if (eState) {
          let currentTime = eState.time;
          if (eState.action === 'play') {
            currentTime += (Date.now() - eState.serverTime) / 1000;
          }
          ws.send(JSON.stringify({ type: 'ecinema_action', action: eState.action, time: currentTime }));
          
          // Send a delayed action to ensure the player has time to load
          setTimeout(() => {
            if (ws.readyState === WebSocket.OPEN && eState) {
              let liveTime = eState.time;
              if (eState.action === 'play') {
                liveTime += (Date.now() - eState.serverTime) / 1000;
              }
              ws.send(JSON.stringify({ type: 'ecinema_action', action: eState.action, time: liveTime }));
            }
          }, 2000);
        }
      }
    }
  } catch (e) {
    logger.error("Failed to load history", e);
  }
}

const syncRoomTimeouts = new Map<string, NodeJS.Timeout>();
const syncRoomInFlight = new Set<string>();
const syncRoomPendingSlug = new Map<string, string>();
const lastRoomStalePruneAt = new Map<string, number>();
const ROOM_STALE_PRUNE_INTERVAL_MS = 30000;

export function syncRoomStateToRedis(roomId: string, roomSlug: string) {
  const existingTimeout = syncRoomTimeouts.get(roomId);
  if (existingTimeout) clearTimeout(existingTimeout);
  
  const timeout = setTimeout(async () => {
    syncRoomTimeouts.delete(roomId);
    executeSyncRoomStateToRedis(roomId, roomSlug);
  }, 1000); // 1 second debounce
  
  syncRoomTimeouts.set(roomId, timeout);
}

async function executeSyncRoomStateToRedis(roomId: string, roomSlug: string) {
  if (syncRoomInFlight.has(roomId)) {
    syncRoomPendingSlug.set(roomId, roomSlug);
    return;
  }
  syncRoomInFlight.add(roomId);
  try {
    const pendingSyncTimeout = syncRoomTimeouts.get(roomId);
    if (pendingSyncTimeout) {
      clearTimeout(pendingSyncTimeout);
      syncRoomTimeouts.delete(roomId);
    }
    const clients = rooms.get(roomId);
    const localCount = clients?.size || 0;
    const isLargeLocalRoom = localCount > 50;
    if (!isLargeLocalRoom) {
      invalidateActiveRoomParticipantsCache(roomId);
    }
    const meetingInstanceId = await getActiveMeetingInstanceId(roomId, false);
    const nowMs = Date.now();
    const lastPrune = lastRoomStalePruneAt.get(roomId) || 0;
    const shouldRunFullPrune = !isLargeLocalRoom || (nowMs - lastPrune >= ROOM_STALE_PRUNE_INTERVAL_MS);
    let globalParticipantsHash: Record<string, string> | null = null;
    
    // First, sync local clients to the global hash without destructively wiping active remote pods' entries
    if (clients && clients.size > 0) {
      for (const [pId, c] of clients.entries()) {
        if ((c.ws.readyState === WebSocket.CLOSED || c.ws.readyState === WebSocket.CLOSING) && !disconnectTimeouts.has(`${pId}:${roomId}`)) {
          clients.delete(pId);
        }
      }
      const activeParticipantIds = new Set(
        Array.from(clients.values())
          .filter(c => c.status === 'active' && c.ws.readyState === WebSocket.OPEN)
          .map(c => c.participantId)
      );

      // Write all pod-local active participants FIRST (pipelined/parallel) so remote pods never read an empty hash
      const hsetEntries: Record<string, string> = {};
      for (const client of clients.values()) {
        if (client.status === 'active' && client.ws.readyState === WebSocket.OPEN) {
          const pData = {
            userId: client.userId,
            name: client.name,
            email: client.email,
            role: client.role,
            isMobile: client.isMobile,
            participantId: client.participantId,
            isMuted: client.isMuted,
            isCameraOn: client.isCameraOn,
            audioOnlyMode: client.audioOnlyMode,
            videoSuspendedReason: client.videoSuspendedReason,
            sessionGeneration: client.sessionGeneration ?? 0,
            cameraStateRev: client.cameraStateRev ?? 0,
            isHandRaised: !!client.isHandRaised,
            handRaisedAt: client.handRaisedAt ?? null,
            podId: POD_ID,
            syncedAt: nowMs
          };
          hsetEntries[client.participantId] = JSON.stringify(pData);
        }
      }
      const hsetKeys = Object.keys(hsetEntries);
      if (hsetKeys.length > 0) {
        if (typeof (redis as any).pipeline === 'function') {
          const pipe = (redis as any).pipeline();
          for (const [k, v] of Object.entries(hsetEntries)) {
            pipe.hset(`room:${roomId}:participants`, k, v);
          }
          pipe.expire(`room:${roomId}:participants`, 86400);
          await pipe.exec();
        } else {
          await Promise.all(
            Object.entries(hsetEntries).map(([k, v]) =>
              redis.hset(`room:${roomId}:participants`, k, v)
            )
          );
          await redis.expire(`room:${roomId}:participants`, 86400);
        }
      }

      // Throttle full HGETALL stale pruning on large rooms to once every 30s to prevent O(N^2) Redis/V8 memory spikes
      if (shouldRunFullPrune) {
        lastRoomStalePruneAt.set(roomId, nowMs);
        let activeIdentityKeys: Set<string> | null = null;
        if (meetingInstanceId) {
          const activeSessions = await redis.hgetall(`meeting:${meetingInstanceId}:sessions`);
          const admissionsHash = await redis.hgetall(`meeting:${meetingInstanceId}:admissions`);
          activeIdentityKeys = new Set<string>();
          for (const [idKey] of Object.entries(activeSessions || {})) {
            let isValid = true;
            const admStr = admissionsHash?.[idKey];
            if (admStr) {
              try {
                const adm = JSON.parse(admStr as string);
                if (adm.status === 'LEFT' || adm.status === 'REMOVED' || adm.status === 'WAITING' || adm.status === 'DENIED') {
                  isValid = false;
                } else if (adm.disconnectedAt && (nowMs - adm.disconnectedAt > 30000)) {
                  isValid = false;
                }
              } catch (e) {}
            }
            if (isValid) activeIdentityKeys.add(idKey);
          }
        }

        // Prune only stale entries that belong to THIS pod (and are no longer active locally)
        // or remote entries whose session lease is gone AND whose syncedAt is older than 90s grace.
        const fetchedParticipantsHash: Record<string, string> = (await redis.hgetall(`room:${roomId}:participants`)) || {};
        globalParticipantsHash = fetchedParticipantsHash;
        const staleToDelete: string[] = [];
        for (const [pId, pJson] of Object.entries(fetchedParticipantsHash)) {
          try {
            const parsed = JSON.parse(pJson as string);
            const idKey = getParticipantIdentityKey(parsed.userId);
            const isLocalActive = activeParticipantIds.has(pId);
            const hasActiveSession = activeIdentityKeys ? activeIdentityKeys.has(idKey) : false;
            const isOwnedByThisPod = !parsed.podId || parsed.podId === POD_ID;
            const isStaleRemote = typeof parsed.syncedAt === 'number' ? (nowMs - parsed.syncedAt > 90000) : true;

            if (!isLocalActive && !hasActiveSession && (isOwnedByThisPod || isStaleRemote)) {
              staleToDelete.push(pId);
            }
          } catch (e) {
            staleToDelete.push(pId);
          }
        }
        if (staleToDelete.length > 0) {
          await redis.hdel(`room:${roomId}:participants`, ...staleToDelete);
          for (const staleId of staleToDelete) {
            delete fetchedParticipantsHash[staleId];
          }
        }
      }
    }

    // Re-build the legacy slug-based list only for small/medium rooms (<= 500 participants)
    // to avoid serializing multi-megabyte JSON blobs on every sync in large rooms.
    if (shouldRunFullPrune) {
      if (!globalParticipantsHash) {
        const hlenCount = typeof (redis as any).hlen === 'function'
          ? await (redis as any).hlen(`room:${roomId}:participants`)
          : 0;
        if (typeof hlenCount !== 'number' || hlenCount <= LARGE_ROSTER_BROADCAST_THRESHOLD) {
          globalParticipantsHash = (await redis.hgetall(`room:${roomId}:participants`)) || {};
        }
      }
      if (globalParticipantsHash) {
        const values = Object.values(globalParticipantsHash);
        if (values.length > 0 && values.length <= LARGE_ROSTER_BROADCAST_THRESHOLD) {
          const allParticipants = values.map((v: any) => JSON.parse(v as string));
          await redis.set(`room:${roomSlug}:participants`, JSON.stringify(allParticipants), "EX", 86400);
          void MeetingMetricsService.recordRoomActivity(roomSlug, {
            currentParticipants: allParticipants.length,
            activeVideoPublishers: allParticipants.filter((p: any) => p?.isCameraOn).length,
            activeAudioPublishers: allParticipants.filter((p: any) => p?.isMuted === false).length,
          });
        } else if (values.length === 0) {
          await redis.del(`room:${roomSlug}:participants`);
        }
      }
    }
  } catch (e) {
    logger.error('Failed to sync room state to Redis', e);
  } finally {
    syncRoomInFlight.delete(roomId);
    const nextSlug = syncRoomPendingSlug.get(roomId);
    if (nextSlug !== undefined) {
      syncRoomPendingSlug.delete(roomId);
      syncRoomStateToRedis(roomId, nextSlug);
    }
  }
}

export async function generateMeetingSummary(
  roomId: string,
  meetingInstanceId?: string | null,
  startedAtMs?: number | null
) {
  let lockAcquired = false;
  try {
    // Distributed lock across signaling pods so only ONE pod generates insights per meeting end
    const summaryLockKey = `room:${roomId}:summary_lock`;
    const lockRes = await redis.set(summaryLockKey, '1', 'EX', 60, 'NX').catch(() => 'OK');
    if (!lockRes) {
      logger.info(`[SUMMARY] Skipping duplicate summary generation for room ${roomId} (already locked by another pod)`);
      return;
    }
    lockAcquired = true;

    // Prefer the canonical cluster-wide Redis transcript list; fall back to pod-local memory if empty
    let transcripts: Array<{ name: string; text: string; timestamp: number }> = [];
    try {
      if (typeof (redis as any).lrange === 'function') {
        const rawRedisList = await redis.lrange(`room:${roomId}:transcripts`, 0, -1);
        if (Array.isArray(rawRedisList) && rawRedisList.length > 0) {
          transcripts = rawRedisList
            .map((item: string) => {
              try { return JSON.parse(item); } catch { return null; }
            })
            .filter((t: any): t is { name: string; text: string; timestamp: number } =>
              Boolean(t && typeof t.text === 'string' && typeof t.timestamp === 'number')
            );
        }
      }
    } catch {
      // Fall back to in-memory transcripts below
    }

    if (transcripts.length === 0) {
      transcripts = roomTranscripts.get(roomId) || [];
    }
    if (transcripts.length === 0) return;

    const sortedTranscripts = [...transcripts].sort((a, b) => a.timestamp - b.timestamp);

    // Combine transcripts into one big text block
    const fullText = sortedTranscripts
      .map(t => `[${new Date(t.timestamp).toLocaleTimeString()}] ${t.name}: ${t.text}`)
      .join('\n');

    const resolvedInstanceId = meetingInstanceId || await getActiveMeetingInstanceId(roomId, false).catch(() => null);
    let externalMeetingId: string | null = null;
    try {
      externalMeetingId = await redis.get(`room:${roomId}:externalMeetingId`);
    } catch {
      // Ignore Redis read error
    }

    const room = await db.room.findUnique({
      where: { id: roomId },
      select: { name: true, slug: true }
    }).catch(() => null);

    const resolvedStartedAtMs = startedAtMs ?? await getOrCreateMeetingStartedAt(roomId, false).catch(() => null);
    const startedAt = resolvedStartedAtMs
      ? new Date(resolvedStartedAtMs)
      : sortedTranscripts[0]?.timestamp
        ? new Date(sortedTranscripts[0].timestamp)
        : null;
    const endedAt = new Date();

    // Save full transcript to DB
    await db.transcription.create({
      data: {
        roomId,
        meetingInstanceId: resolvedInstanceId || null,
        externalMeetingId: externalMeetingId || null,
        content: fullText,
      }
    });

    const {
      summary: summaryText,
      actionItems,
      minutes,
      highlights,
      coverageStatus = 'complete',
      truncated = false,
      missingIntervalCount = 0,
      disclaimer = null,
    } = await generateMeetingSummaryData(fullText);

    if (summaryText !== "Summary could not be generated.") {
      const summaryData = {
        roomId,
        meetingInstanceId: resolvedInstanceId || null,
        externalMeetingId: externalMeetingId || null,
        title: room?.name || null,
        startedAt,
        endedAt,
        summary: summaryText,
        actionItems,
        minutes: minutes || null,
        highlights,
      };

      let savedSummary: { id?: string } | null = null;
      if (resolvedInstanceId) {
        savedSummary = await db.meetingSummary.upsert({
          where: { meetingInstanceId: resolvedInstanceId },
          update: {
            summary: summaryText,
            actionItems,
            minutes: minutes || null,
            highlights,
            endedAt,
            ...(externalMeetingId ? { externalMeetingId } : {}),
            ...(room?.name ? { title: room.name } : {}),
          },
          create: summaryData,
        });
      } else {
        savedSummary = await db.meetingSummary.create({
          data: summaryData,
        });
      }
      logger.info(`AI Summary, minutes, and highlights auto-generated for room ${roomId}${resolvedInstanceId ? ` (instance ${resolvedInstanceId})` : ''}`);

      let parsedActionPoints: string[] = [];
      try {
        const parsed = JSON.parse(actionItems);
        if (Array.isArray(parsed)) parsedActionPoints = parsed.map((item) => String(item).trim()).filter(Boolean);
      } catch {
        parsedActionPoints = [];
      }

      // Notify downstream konn3ct-backend automatically when MoM & Summary are ready (KV1-PLS-048 / KV12-10)
      await dispatchMeetingSummaryReadyWebhook({
        event: 'meeting.summary_ready',
        insightId: savedSummary?.id ?? null,
        roomId,
        roomSlug: room?.slug ?? null,
        roomName: room?.name ?? null,
        meetingInstanceId: resolvedInstanceId || null,
        externalMeetingId: externalMeetingId || null,
        startedAt: startedAt ? startedAt.toISOString() : null,
        endedAt: endedAt.toISOString(),
        generatedAt: new Date().toISOString(),
        minutes: minutes || null,
        highlights,
        summary: summaryText,
        actionPoints: parsedActionPoints,
        coverageStatus,
        truncated,
        incompleteTranscript: coverageStatus !== 'complete' || truncated || missingIntervalCount > 0,
        missingIntervalCount,
        disclaimer,
      }).catch(() => {});
    }

    if (externalMeetingId) {
      await redis.del(`room:${roomId}:externalMeetingId`).catch(() => {});
    }
  } catch (error) {
    logger.error(`Failed to generate summary for room ${roomId}:`, error);
  } finally {
    // Clean up local memory on every pod; clear shared Redis transcript list only on lock-winning pod
    roomTranscripts.delete(roomId);
    if (lockAcquired) {
      await redis.del(`room:${roomId}:transcripts`).catch(() => {});
    }
  }
}

export async function getRoomProducers(roomId: string): Promise<any[]> {
  const data = await redis.hgetall(`room:${roomId}:producers`);
  return Object.values(data).map(pStr => JSON.parse(pStr as string));
}

export async function removeRoomProducersByPredicate(roomId: string, predicate: (p: any) => boolean) {
  const data = await redis.hgetall(`room:${roomId}:producers`);
  const toDelete: string[] = [];
  for (const [pid, pStr] of Object.entries(data)) {
    if (predicate(JSON.parse(pStr as string))) toDelete.push(pid);
  }
  if (toDelete.length > 0) await redis.hdel(`room:${roomId}:producers`, ...toDelete);
}

export function initializeSignaling(server: Server) {
  startRecordingSupervisor();
  const wss = new WebSocketServer({ noServer: true });

  mediaController.on('producerClose', (data) => {
    const { consumerId, producerId, appData } = data;
    const client = consumerOwners.get(consumerId);
    if (client && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(JSON.stringify({
        type: 'producer_closed',
        producerId,
        consumerId,
        appData
      }));
    }
    consumerOwners.delete(consumerId);
    markConsumerRecentlyClosed(consumerId);
    unregisterConsumerKeyframeStream(consumerId);
  });

  mediaController.on('activeSpeaker', async (data) => {
    const { roomId, producerIds } = data;
    const activeUsers = new Set<string>();
    const activeParticipantIds = new Set<string>();
    const allProducers = await getRoomProducers(roomId);
    for (const pid of producerIds) {
      const prod = allProducers.find(p => p.producerId === pid);
      if (prod) {
        activeUsers.add(prod.userId);
        activeParticipantIds.add(prod.participantId);
      }
    }
    internalBroadcastToRoom(roomId, {
      type: 'active_speaker',
      userIds: Array.from(activeUsers),
      participantIds: Array.from(activeParticipantIds)
    });
  });

  const recentCaptionEvents = new Map<string, number>();
  const lastInterimTranslationAt = new Map<string, number>();

  mediaController.on('caption', async (data) => {
    const { roomId, userId, name, text, isFinal, lang } = data;
    if (!text || !roomId) return;
    // When using RedisMediaController, every pod receives media:events:caption; only process if this pod hosts the room
    if (mediaController === redisMediaController && !rooms.has(roomId)) return;

    // Suppress duplicate caption events for the same user & text within 2s on this pod
    const nowMs = Date.now();
    const localDedupeKey = `${roomId}:${userId}:${isFinal ? 'F' : 'I'}:${text.trim().toLowerCase()}`;
    const prevSeen = recentCaptionEvents.get(localDedupeKey);
    if (prevSeen && (nowMs - prevSeen) < 2000) {
      return;
    }
    recentCaptionEvents.set(localDedupeKey, nowMs);
    if (recentCaptionEvents.size > 500) {
      for (const [k, ts] of recentCaptionEvents.entries()) {
        if (nowMs - ts > 5000) recentCaptionEvents.delete(k);
      }
    }
    
    const detectedLang = (lang || 'en').toLowerCase().split('-')[0];
    let translations: Record<string, string> = {};

    // 1. Translate on server for active room languages requested by participants (cached in Redis)
    // Translate all final captions and throttled interim captions (every 400ms per speaker) for real-time translated subtitles
    try {
      const speakerKey = `${roomId}:${userId}`;
      const lastInterimTs = lastInterimTranslationAt.get(speakerKey) || 0;
      const shouldTranslate = isFinal || (nowMs - lastInterimTs >= 400);
      if (shouldTranslate) {
        const activeLangs = await redis.smembers(`room:${roomId}:active_languages`).catch(() => []);
        const targetSet = new Set<string>(activeLangs || []);
        // Always ensure English translation is computed when a non-English speaker talks (for English listeners & AI transcript)
        if (detectedLang !== 'en') {
          targetSet.add('en');
        }
        const langsToTranslate = Array.from(targetSet);
        if (langsToTranslate.length > 0) {
          if (!isFinal) lastInterimTranslationAt.set(speakerKey, nowMs);
          translations = await translateToMultipleLanguages(text, langsToTranslate, detectedLang);
        }
      }
    } catch (err) {
      logger.warn(`[SIGNALING] Error computing caption translations for room ${roomId}:`, err);
    }

    if (isFinal) {
      const enSuffix =
        detectedLang !== 'en' && translations['en'] && translations['en'] !== text
          ? ` [EN: ${translations['en']}]`
          : '';
      const transcriptEntry = {
        userId,
        name,
        text: `${text}${enSuffix}`,
        timestamp: Date.now()
      };

      // Deduplicate transcript storage across signaling pods using a short Redis lock
      const dedupeKey = `caption:dedupe:${roomId}:${userId}:${Buffer.from(text).toString('base64').slice(0, 32)}`;
      const isFirstPod = await redis.set(dedupeKey, '1', 'EX', 5, 'NX').catch(() => 'OK');
      if (isFirstPod) {
        // Persist to Redis meeting transcript list for AI summarization & live notes
        await redis.rpush(`room:${roomId}:transcripts`, JSON.stringify(transcriptEntry)).catch(() => {});
        await redis.expire(`room:${roomId}:transcripts`, 172800).catch(() => {}); // 48-hour retention
      }

      // In-memory backup
      if (!roomTranscripts.has(roomId)) {
        roomTranscripts.set(roomId, []);
      }
      roomTranscripts.get(roomId)!.push(transcriptEntry);
    }

    const captionPayload = {
      type: 'caption',
      userId,
      name,
      text,
      isFinal: !!isFinal,
      lang: detectedLang,
      translations
    };

    if (mediaController === localMediaController) {
      // LocalMediaController only fires on the local pod, so broadcast cluster-wide via signaling:room:broadcast
      broadcastToRoom(roomId, captionPayload);
    } else {
      // RedisMediaController already delivered media:events:caption to every pod; broadcast directly to local clients
      internalBroadcastToRoom(roomId, captionPayload);
    }
  });

  let lastServerLoadBroadcastAt = 0;
  let lastLoopCheckTime = Date.now();
  let lastProcessCpuUsage = process.cpuUsage();
  // Periodically report pod-local CPU load to Redis and Broadcast Degradation (Method 1 & 2)
  setInterval(async () => {
    try {
      const now = Date.now();
      const elapsedMs = Math.max(1, now - lastLoopCheckTime);
      const loopLagMs = Math.max(0, elapsedMs - 5000);
      lastLoopCheckTime = now;

      const cpuDelta = process.cpuUsage(lastProcessCpuUsage);
      lastProcessCpuUsage = process.cpuUsage();
      const cpuUsage = computeEffectivePodCpuLoad(cpuDelta, elapsedMs, loopLagMs);

      // Push pod-local load to Redis for Pre-flight API checks (both legacy per-pod key and cluster-wide hash)
      await redis.set(`pod:${POD_ID}:cpu`, cpuUsage.toFixed(1), 'EX', 15);
      await redis.hset(
        'signaling:pods:cpu',
        POD_ID,
        JSON.stringify({ cpu: Number(cpuUsage.toFixed(1)), loopLagMs, updatedAt: now })
      );
      await redis.expire('signaling:pods:cpu', 30);

      logger.info(`pod:${POD_ID}:cpu => ${cpuUsage.toFixed(1)}% (loopLagMs=${loopLagMs})`);

      // Method 2: Graceful Degradation only if BOTH pod CPU is high AND this pod's event loop is actually lagging (>250ms),
      // with a 120s cooldown so we don't spam connected clients every 5 seconds on shared K8s worker nodes.
      const maxDegradationLoad = parseInt(process.env.MAX_DEGRADATION_CPU_LOAD || "85", 10);
      if (cpuUsage > maxDegradationLoad && loopLagMs > 250 && (now - lastServerLoadBroadcastAt > 120000)) {
        lastServerLoadBroadcastAt = now;
        for (const roomId of rooms.keys()) {
          logger.warn("CPU LOAD & EVENT LOOP LAG HIGH!!!", { cpuUsage, loopLagMs });
          internalBroadcastToRoom(roomId, { type: 'server_load_high' });
        }
      }
    } catch (e) {
      logger.error('Failed to update CPU load', e);
    }
  }, 5000);

  const roomLookupCache = new Map<string, { room: any; expiresAt: number }>();
  const ROOM_LOOKUP_CACHE_TTL_MS = 10000;

  server.on('upgrade', async (request: IncomingMessage, socket, head) => {
    try {
      const url = new URL(request.url || '', `http://${request.headers.host}`);
      if (url.pathname !== '/signal') {
        socket.destroy();
        return;
      }

      const token = url.searchParams.get('token');
      const roomSlug = url.searchParams.get('roomId');
      const isMobile = url.searchParams.get('isMobile') === 'true';
      const participantIdParam = url.searchParams.get('participantId');
      const userAgent = request.headers['user-agent'] || 'unknown_agent';

      if (!token || !roomSlug) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const secret = getJwtSecret();
      const decoded = jwt.verify(token, secret) as { userId: string; email: string; name: string; role?: string; roomId?: string };

      if (decoded.roomId && decoded.roomId.toLowerCase() !== roomSlug.toLowerCase()) {
        logger.warn(`Token roomId (${decoded.roomId}) does not match requested room (${roomSlug})`);
        socket.write('HTTP/1.1 403 Forbidden\r\nX-Conn3ct-Error: Room Mismatch\r\n\r\n');
        socket.destroy();
        return;
      }

      // Verify room exists (with 10s in-memory cache to prevent 3,000-join Postgres connection pool stampedes)
      let room: any = null;
      const normalizedRoomSlug = roomSlug.toLowerCase();
      const cachedRoom = roomLookupCache.get(normalizedRoomSlug);
      if (cachedRoom && cachedRoom.expiresAt > Date.now()) {
        room = cachedRoom.room;
      } else {
        room = await db.room.findUnique({ where: { slug: roomSlug } });
        if (!room && typeof (db.room as any).findFirst === 'function') {
          room = await db.room.findFirst({ where: { slug: { equals: roomSlug, mode: 'insensitive' } } });
        }
        if (room) {
          roomLookupCache.set(normalizedRoomSlug, { room, expiresAt: Date.now() + ROOM_LOOKUP_CACHE_TTL_MS });
        }
      }
      if (!room) {
        logger.warn(`[Signaling] WebSocket upgrade rejected (404 Room Not Found) for roomSlug="${roomSlug}"`);
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      const canonicalSlug = room.slug || roomSlug;

      {
        const existingSettings = roomSettingsMap.get(room.id);
        const largeConfig = validateLargeRoomConfig({
          largeRoomMode: (room.largeRoomMode as LargeRoomMode) || 'standard',
          largeRoomEnabled: room.largeRoomEnabled,
          maxActiveVideoPublishers: room.maxActiveVideoPublishers,
          maxActiveAudioPublishers: room.maxActiveAudioPublishers,
          maxScreenShares: room.maxScreenShares,
          maxViewersPerRelayRouter: room.maxViewersPerRelayRouter,
          relayProvisionThresholdPercent: room.relayProvisionThresholdPercent,
          promotedSpeakers: existingSettings?.promotedSpeakers,
          speakerRequests: existingSettings?.speakerRequests,
        });

        const initialBypass = room.isWaitingRoomEnabled !== undefined ? !room.isWaitingRoomEnabled : false;

        roomSettingsMap.set(room.id, {
          micLocked: existingSettings?.micLocked ?? false,
          videoLocked: existingSettings?.videoLocked ?? false,
          chatLocked: existingSettings?.chatLocked ?? false,
          bypassWaitingRoom: existingSettings?.bypassWaitingRoom ?? initialBypass,
          networkDetectionEnabled: room.networkDetectionEnabled,
          poorNetworkRttMs: room.poorNetworkRttMs,
          poorNetworkLossPercent: room.poorNetworkLossPercent,
          poorNetworkJitterMs: room.poorNetworkJitterMs,
          networkWindowSize: room.networkWindowSize,
          networkMonitorIntervalMs: room.networkMonitorIntervalMs,
          ...largeConfig,
        });
      }
      /*
        const largeConfig = validateLargeRoomConfig({
          largeRoomMode: (room.largeRoomMode as LargeRoomMode) || 'standard',
          largeRoomEnabled: room.largeRoomEnabled,
          maxActiveVideoPublishers: room.maxActiveVideoPublishers,
          maxActiveAudioPublishers: room.maxActiveAudioPublishers,
          maxScreenShares: room.maxScreenShares,
          maxViewersPerRelayRouter: room.maxViewersPerRelayRouter,
          relayProvisionThresholdPercent: room.relayProvisionThresholdPercent,
        });

        const initialBypass = room.isWaitingRoomEnabled !== undefined ? !room.isWaitingRoomEnabled : false;

        roomSettingsMap.set(room.id, {
          micLocked: false,
          videoLocked: false,
          chatLocked: false,
          bypassWaitingRoom: initialBypass,
          networkDetectionEnabled: room.networkDetectionEnabled,
          poorNetworkRttMs: room.poorNetworkRttMs,
          poorNetworkLossPercent: room.poorNetworkLossPercent,
          poorNetworkJitterMs: room.poorNetworkJitterMs,
          networkWindowSize: room.networkWindowSize,
          networkMonitorIntervalMs: room.networkMonitorIntervalMs,
          ...largeConfig,
        });
      }

      */ // Extract role directly from the JWT token (set by the frontend API)
      let role = decoded.role || 'audience';
      if (room.ownerId === decoded.userId) {
        role = 'host';
      }

      if (role === 'bot' || role === 'recorder') {
        logger.info(`recorder_signaling_join_participant_id: ${participantIdParam}`);
      }

      // Recover dynamic roles (e.g. co-host) from existing session or Redis
      const existingClientForRole = participantIdParam ? rooms.get(room.id)?.get(participantIdParam) : null;
      if (existingClientForRole && existingClientForRole.role === 'co-host') {
        role = 'co-host';
      } else {
        try {
          const redisParticipantsStr = await redis.get(`room:${canonicalSlug}:participants`);
          if (redisParticipantsStr) {
            const redisParticipants = JSON.parse(redisParticipantsStr);
            const existingInRedis = redisParticipants.find((p: any) => p.userId === decoded.userId);
            if (existingInRedis && existingInRedis.role === 'co-host') {
              role = 'co-host';
            }
          }
        } catch (e) {
          logger.error('Failed to parse redis participants for role recovery', e);
        }
      }

      // Guardrails: Validate participantId
      if (!participantIdParam || participantIdParam === 'ssr-placeholder' || participantIdParam === 'pending' || participantIdParam.trim() === '') {
        logger.warn(`Rejecting connection due to invalid participantId: ${participantIdParam}`);
        socket.write('HTTP/1.1 400 Bad Request\r\nX-Conn3ct-Error: Invalid participantId\r\n\r\n');
        socket.destroy();
        return;
      }

      // Guardrails: Check if this user is already in the room (e.g. reconnecting within 15s grace period)
      const existingClient = rooms.get(room.id)?.get(participantIdParam);

      const currentParticipants = rooms.get(room.id)?.size || 0;
      const maxParticipants = room.maxParticipants ?? 100;
      const maxWebinarAudience = room.maxWebinarAudience ?? 1000;
      const limit = room.mode === 'webinar' ? maxWebinarAudience : maxParticipants;

      // Allow hosts, bots, and already-connected users (reconnecting) to bypass capacity limits
      if (role !== 'host' && role !== 'bot' && !existingClient && currentParticipants >= limit) {
        socket.write('HTTP/1.1 403 Forbidden\r\nX-Conn3ct-Error: Capacity Reached\r\n\r\n');
        socket.destroy();
        return;
      }

      if (existingClient && existingClient.ws.readyState === WebSocket.OPEN) {
        logger.info(`Preempting old connection for participantId: ${participantIdParam}`);
        existingClient.preempted = true;
        
        // If a disconnect timeout was already running for this user, clear it
        const timeoutKey = `${participantIdParam}:${room.id}`;
        if (disconnectTimeouts.has(timeoutKey)) {
          clearTimeout(disconnectTimeouts.get(timeoutKey));
          disconnectTimeouts.delete(timeoutKey);
        }

        // Clean up stale WebRTC state from the old connection before terminating
        await cleanupParticipantMedia(existingClient, room.id);

        try {
          existingClient.ws.terminate();
        } catch(e) {}
      }

      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request, {
          userId: decoded.userId,
          email: decoded.email,
          name: decoded.name || 'Guest',
          roomId: room.id,
          roomName: room.name,
          roomSlug: canonicalSlug,
          role,
          participantId: participantIdParam,
          isWaitingRoomEnabled: room.isWaitingRoomEnabled,
          isMobile,
          userAgent,
          maxActiveCameras: room.maxActiveCameras ?? 15,
          maxParticipants: limit,
        });
      });
    } catch (error) {
      logger.error('WebSocket upgrade failed', error);
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
    }
  });

  wss.on('connection', async (ws: WebSocket, request: IncomingMessage, clientData: any) => {
    // Buffer any incoming messages during the async connection handshake
    const earlyMessages: (Buffer | string)[] = [];
    let isClientInitialized = false;
    let isWsClosedDuringHandshake = false;
    ws.once('close', () => {
      if (!isClientInitialized) {
        isWsClosedDuringHandshake = true;
      }
    });

    const onIncomingWsMessage = async (message: Buffer | string) => {
      let data: any;
      try {
        data = JSON.parse(message.toString());
        logger.debug(`SERVER WS RECEIVED RAW MESSAGE: ${data.type}`);
      } catch (e) {
        logger.warn('Failed to parse websocket message', { error: e });
        return;
      }
      try {
        if (Buffer.byteLength(typeof message === 'string' ? message : message) > 65536) {
          logger.warn(`User ${userId} sent oversized WS message (>64KB), ignoring.`);
          return;
        }
        try {
          await handleMessage(client, data);
        } catch (handleError) {
          logger.error(`Error handling message of type ${data.type}:`, handleError);
          // Only send error back if it's a request expecting a response
          if (data.type === 'getRouterRtpCapabilities' || data.type === 'createWebRtcTransport' || data.type === 'connectWebRtcTransport' || data.type === 'produce') {
            ws.send(JSON.stringify({ type: 'error', message: 'Internal server error while handling media request.', requestId: data.requestId }));
          }
        }
      } catch (error) {
        logger.warn('Failed to parse WS message', error);
      }
    };

    let messageQueue: Promise<void> = Promise.resolve();
    const enqueueWsMessage = (msg: Buffer | string) => {
      messageQueue = messageQueue.then(() => onIncomingWsMessage(msg)).catch((err) => {
        logger.error('Unhandled error in sequential WS message queue:', err);
      });
    };

    ws.on('message', (msg: Buffer | string) => {
      if (!isClientInitialized) {
        earlyMessages.push(msg);
      } else {
        enqueueWsMessage(msg);
      }
    });
    const { userId, email, name, roomId, roomName, roomSlug, role, isWaitingRoomEnabled, isMobile, participantId, userAgent } = clientData;

    logger.info(`User Connected [${roomId}]: participantId=${participantId}, userId=${userId}, agent="${userAgent}", isMobile=${isMobile}`);

    const identityKey = getParticipantIdentityKey(userId);
    const meetingInstanceId = await getActiveMeetingInstanceId(roomId, true);
    const instanceSettings = meetingInstanceId 
      ? await getMeetingInstanceSettings(meetingInstanceId, isWaitingRoomEnabled ?? true)
      : { waitingRoomEnabled: isWaitingRoomEnabled ?? true, settingsVersion: 1 };

    const isWaitingRoomActive =
      instanceSettings.waitingRoomEnabled &&
      roomSettingsMap.get(roomId)?.bypassWaitingRoom !== true;
    const isHostOrBot = role === 'host' || role === 'bot' || role === 'recorder';

    let admission = meetingInstanceId ? await getMeetingAdmission(meetingInstanceId, identityKey) : null;
    
    // Determine initial status based on durable meeting instance admission and authoritative settings
    let initialStatus: 'waiting' | 'active' | 'denied' = 'waiting';
    let isRecovered = false;

    if (isHostOrBot) {
      initialStatus = 'active';
      if (admission?.status === 'ACTIVE') {
        isRecovered = true;
      }
    } else if (admission?.status === 'ACTIVE') {
      initialStatus = 'active';
      isRecovered = true;
    } else if (admission?.status === 'REMOVED') {
      initialStatus = 'denied';
    } else if (admission?.status === 'LEFT' || !admission) {
      initialStatus = isWaitingRoomActive ? 'waiting' : 'active';
    } else if (!isWaitingRoomActive) {
      initialStatus = 'active';
    } else {
      initialStatus = 'waiting';
    }

    const isBot = role === 'bot' || role === 'recorder' || name?.toLowerCase().includes('bot');
    const clientConnectionId = crypto.randomUUID();
    let clientSessionGen = 1;
    let clientAdmissionGen = admission?.admissionGeneration || 1;
    let clientStateVer = admission?.sessionStateVersion || 1;
    let plainResumeToken: string | undefined;

    if (initialStatus === 'active' && meetingInstanceId) {
      if (!admission || admission.status !== 'ACTIVE') {
        plainResumeToken = generateResumeToken();
        admission = {
          status: 'ACTIVE',
          admittedAt: Date.now(),
          admittedBy: role === 'host' ? 'host' : 'room_policy',
          admissionGeneration: 1,
          sessionStateVersion: 1,
          tokenHash: hashResumeToken(plainResumeToken),
          role,
          name,
          userId
        };
        await setMeetingAdmission(meetingInstanceId, identityKey, admission);
      } else {
        delete admission.disconnectedAt;
        plainResumeToken = rotateResumeToken(admission);
        await setMeetingAdmission(meetingInstanceId, identityKey, admission);
      }

      const leaseRes = await acquireSessionLease(meetingInstanceId, identityKey, POD_ID, clientConnectionId, admission.admissionGeneration);
      if (leaseRes.success && leaseRes.session) {
        clientSessionGen = leaseRes.session.sessionGeneration;
        clientAdmissionGen = leaseRes.session.admissionGeneration;
        clientStateVer = leaseRes.session.sessionStateVersion;
      }
    } else if (initialStatus === 'waiting' && meetingInstanceId) { if (admission) { admission.sessionStateVersion = (admission.sessionStateVersion || 1) + 1; clientStateVer = admission.sessionStateVersion; await setMeetingAdmission(meetingInstanceId, identityKey, admission); }
      if (!admission) {
        admission = {
          status: 'WAITING',
          admittedAt: Date.now(),
          admittedBy: 'pending_host',
          admissionGeneration: 1,
          sessionStateVersion: 1,
          role,
          name,
          userId
        };
        await setMeetingAdmission(meetingInstanceId, identityKey, admission);
      }
    }

    const client: Client = { 
      ws, userId, participantId, email, name, roomId, roomSlug, role, 
      status: initialStatus === 'denied' ? 'waiting' : initialStatus, 
      transports: [], isMobile, maxActiveCameras: clientData.maxActiveCameras, 
      maxParticipants: clientData.maxParticipants, roomCreatedDate: clientData.roomCreatedDate, 
      isCameraOn: false, cameraStateRev: 0, isMuted: true, isBot,
      connectionId: clientConnectionId,
      meetingInstanceId: meetingInstanceId || undefined,
      resumeToken: plainResumeToken,
      sessionGeneration: clientSessionGen,
      admissionGeneration: clientAdmissionGen,
      sessionStateVersion: clientStateVer
    };

    if (initialStatus === 'denied') {
      ws.send(JSON.stringify({ 
        type: 'session_status', 
        recovered: false, 
        status: 'kicked', 
        meetingInstanceId: meetingInstanceId || '',
        sessionStateVersion: 999999 
      }));
      ws.close();
      return;
    }

    if (!rooms.has(roomId)) {
      rooms.set(roomId, new Map());
      redis.set(`room:${roomSlug}:pod`, POD_ID).catch((e: any) => logger.warn('Redis set error', e));
      redis.expire(`room:${roomSlug}:pod`, 86400).catch((e: any) => logger.warn('Redis expire error', e));

      // Setup audio observer for talking indicators
      mediaController.setupAudioObserver(roomId).catch((e: any) => logger.error('Failed to setup audio observer', e));
    }

    const roomClientsMap = rooms.get(roomId)!;
    for (const [oldPid, oldClient] of roomClientsMap.entries()) {
      if (oldPid !== participantId && oldClient.userId === userId) {
        oldClient.preempted = true;
        const oldTimeoutKey = `${oldPid}:${roomId}`;
        if (disconnectTimeouts.has(oldTimeoutKey)) {
          clearTimeout(disconnectTimeouts.get(oldTimeoutKey)!);
          disconnectTimeouts.delete(oldTimeoutKey);
        }
        roomClientsMap.delete(oldPid);
        cleanupParticipantMedia(oldClient, roomId).catch(() => {});
        redis.hdel(`room:${roomId}:participants`, oldPid).catch(() => {});
        try {
          if (oldClient.ws.readyState === WebSocket.OPEN) oldClient.ws.terminate();
        } catch (e) {}
      }
    }
    const existingClient = roomClientsMap.get(participantId);
    if (existingClient && typeof existingClient.isMuted === 'boolean') {
      client.isMuted = existingClient.isMuted;
    }
    rooms.get(roomId)!.set(participantId, client);

    const identityKeyForSession = getParticipantIdentityKey(userId);
    redis.set(
      `room:${roomId}:participantSessions:${identityKeyForSession}`, 
      JSON.stringify({
        signalingPodId: POD_ID,
        connectionId: client.connectionId,
        sessionGeneration: client.sessionGeneration,
        connectedAt: Date.now()
      })
    ).catch((e: any) => logger.warn('Failed to set participant session', e));
    redis.expire(`room:${roomId}:participantSessions:${identityKeyForSession}`, 86400).catch(() => {});

    if (disconnectTimeouts.has(`${participantId}:${roomId}`)) {
      clearTimeout(disconnectTimeouts.get(`${participantId}:${roomId}`)!);
      disconnectTimeouts.delete(`${participantId}:${roomId}`);
      logger.info(`Participant ${participantId} (User ${userId}) reconnected to room ${roomId} during grace period`);
      if (client.status === 'active') {
        broadcastToRoom(roomId, {
          type: 'network_quality',
          userId,
          participantId,
          quality: 'good',
          degradationMode: 'normal',
        }, participantId);
      }

      const [roomPerms, userPerm, allParticipantPerms] = await Promise.all([
        getRoomPermissions(roomId),
        getParticipantScreenSharePermission(roomId, identityKey),
        redis.hgetall(`room:${roomId}:participantPermissions`)
      ]);

      const permissionsPayload = {
        screenSharePolicyMode: roomPerms.screenSharePolicyMode,
        participantScreenSharingEnabled: roomPerms.participantScreenSharingEnabled,
        coHostScreenSharingEnabled: roomPerms.coHostScreenSharingEnabled,
        screenSharePolicyVersion: roomPerms.screenSharePolicyVersion,
        localScreenSharePermission: userPerm,
        allParticipantPermissions: allParticipantPerms || {}
      };

      let meetingStartedAt: number | null = null;
      if (client.status === 'active') {
        meetingStartedAt = await getOrCreateMeetingStartedAt(roomId, true);
      } else {
        meetingStartedAt = await getOrCreateMeetingStartedAt(roomId, false);
      }

      if (existingClient) {
        await cleanupParticipantMedia(existingClient, roomId);
      }

      ws.send(JSON.stringify({ 
        type: 'session_status', 
        recovered: true, 
        status: client.status,
        userId: client.userId,
        participantId: client.participantId,
        name: client.name,
        role: client.role,
        roomName,
        isWaitingRoomEnabled: isWaitingRoomActive,
        meetingStartedAt: meetingStartedAt || undefined,
        meetingInstanceId: meetingInstanceId || '',
        resumeToken: plainResumeToken,
        sessionGeneration: client.sessionGeneration,
        admissionGeneration: client.admissionGeneration,
        sessionStateVersion: client.sessionStateVersion,
        mediaState: 'reset',
        maxParticipants: client.maxParticipants,
        permissions: permissionsPayload
      }));
      // Immediately register this participant in Redis and debounce the full room sync
      const pJoinData = {
        userId: client.userId,
        name: client.name,
        email: client.email,
        role: client.role,
        isMobile: client.isMobile,
        participantId: client.participantId,
        isMuted: client.isMuted,
        isCameraOn: client.isCameraOn,
        podId: POD_ID,
        syncedAt: Date.now()
      };
      if (client.status === 'active') {
        await redis.hset(`room:${roomId}:participants`, client.participantId, JSON.stringify(pJoinData));
      }
      invalidateActiveRoomParticipantsCache(roomId);
      syncRoomStateToRedis(roomId, roomSlug);
      broadcastRoomState(roomId);
      if (client.status === 'active') {
        sendQueuedWaitingUsersToClient(roomId, client);
      }
    } else {
      logger.info(`User ${userId} (${role}) joined room ${roomId} with status ${client.status}`);
      if (existingClient) {
        await cleanupParticipantMedia(existingClient, roomId);
      }

      let meetingStartedAt: number | null = null;
      if (client.status === 'active') {
        try {
          await mediaController.getOrCreateRouter(roomId);
          mediaController.setupAudioObserver(roomId).catch(e => logger.error('Failed to setup audio observer on active join', e));
          meetingStartedAt = await getOrCreateMeetingStartedAt(roomId, true);
        } catch (e) {
          logger.error('Failed to pre-warm router on join', e);
        }
      } else {
        meetingStartedAt = await getOrCreateMeetingStartedAt(roomId, false);
      }

      const [roomPerms, userPerm, allParticipantPerms] = await Promise.all([
        getRoomPermissions(roomId),
        getParticipantScreenSharePermission(roomId, identityKey),
        redis.hgetall(`room:${roomId}:participantPermissions`)
      ]);

      const permissionsPayload = {
        screenSharePolicyMode: roomPerms.screenSharePolicyMode,
        participantScreenSharingEnabled: roomPerms.participantScreenSharingEnabled,
        coHostScreenSharingEnabled: roomPerms.coHostScreenSharingEnabled,
        screenSharePolicyVersion: roomPerms.screenSharePolicyVersion,
        localScreenSharePermission: userPerm,
        allParticipantPermissions: allParticipantPerms || {}
      };

      ws.send(JSON.stringify({ 
        type: 'session_status', 
        recovered: isRecovered,
        mediaState: 'reset',
        status: client.status,
        userId: client.userId,
        participantId: client.participantId,
        name: client.name,
        role: client.role,
        roomName,
        isWaitingRoomEnabled: isWaitingRoomActive,
        meetingStartedAt: meetingStartedAt || undefined,
        meetingInstanceId: meetingInstanceId || '',
        resumeToken: plainResumeToken,
        sessionGeneration: client.sessionGeneration,
        admissionGeneration: client.admissionGeneration,
        sessionStateVersion: client.sessionStateVersion,
        maxParticipants: client.maxParticipants,
        permissions: permissionsPayload
      }));

      if (client.status === 'active') {
        const pJoinData = {
          userId: client.userId,
          name: client.name,
          email: client.email,
          role: client.role,
          isMobile: client.isMobile,
          participantId: client.participantId,
          isMuted: client.isMuted,
          isCameraOn: client.isCameraOn,
          podId: POD_ID,
          syncedAt: Date.now()
        };
        await redis.hset(`room:${roomId}:participants`, client.participantId, JSON.stringify(pJoinData));
        invalidateActiveRoomParticipantsCache(roomId);
        syncRoomStateToRedis(roomId, roomSlug);
        broadcastToRoom(roomId, {
          type: 'user_joined',
          userId,
          participantId,
          name: client.name,
          role: client.role,
          isMobile: client.isMobile,
          isMuted: client.isMuted
        });
        broadcastRoomState(roomId);

        // KV1-PLS-116: Send existing waiting users to any host or co-host who just joined
        sendQueuedWaitingUsersToClient(roomId, client);
      } else if (client.status === 'waiting' && admission?.status !== 'ACTIVE') {
        // Send a request to hosts for admission only if genuinely waiting (not resolving resume)
        broadcastToHosts(roomId, {
          type: 'waiting_room_request',
          userId,
          participantId: client.participantId,
          name,
        });
      }
    }

    // ALWAYS send history and participants ASYNCHRONOUSLY — this must NOT block the routerCapabilities flow
    if (client.status === 'active') {
      setImmediate(() => {
        sendRoomHistoryAndState(client);
      });
    }

    isClientInitialized = true;
    while (earlyMessages.length > 0) {
      const earlyMsg = earlyMessages.shift()!;
      enqueueWsMessage(earlyMsg);
    }

    const registerWsClose = (fn: () => void) => {
      ws.on('close', fn);
      if (isWsClosedDuringHandshake || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        fn();
      }
    };
    registerWsClose(() => {
      if (client.preempted) {
        logger.info(`[CLEANUP] client_cleanup_ignored_preempted for user ${userId}`);
        return;
      }
      if (client.cleanupStarted) {
        logger.info(`[CLEANUP] client_cleanup_ignored_duplicate for user ${userId}`);
        return;
      }
      client.cleanupStarted = true;
      logger.info(`[CLEANUP] client_cleanup_started for user ${userId} in room ${roomId}`);

      // If the user already explicitly left (via leave_meeting), they are no longer in the room map.
      // Do not trigger the grace period in this case.
      const stillInRoom = rooms.get(roomId)?.has(participantId);
      if (!stillInRoom) {
        logger.info(`User ${userId} disconnected from room ${roomId} after explicit leave.`);
        return;
      }

      const VISIBLE_PRESENCE_DISCONNECT_GRACE_MS = 10000;
      const graceExpiresAt = new Date(Date.now() + VISIBLE_PRESENCE_DISCONNECT_GRACE_MS).toISOString();
      logger.info(`[CLEANUP] client_disconnect_grace_started for user ${userId}. gracePeriodMs: ${VISIBLE_PRESENCE_DISCONNECT_GRACE_MS}, graceExpiresAt: ${graceExpiresAt}`);
      if (client.status === 'active') {
        broadcastToRoom(roomId, {
          type: 'network_quality',
          userId,
          participantId,
          quality: 'reconnecting',
          degradationMode: 'reconnecting',
        }, participantId);
      }

      const closingSessionGen = client.sessionGeneration || 1;
      const closingConnId = client.connectionId || '';
      const closingParticipantId = participantId;
      const closingMeetingInstanceId = client.meetingInstanceId;
      const identityKey = getParticipantIdentityKey(userId);

      // Record disconnectedAt on admission record for 60s resumption tracking ONLY if this is still the current active session
      if (closingMeetingInstanceId) {
        getSessionLease(closingMeetingInstanceId, identityKey).then(currentLease => {
          const localActiveConn = rooms.get(roomId)?.get(closingParticipantId)?.connectionId;
          const isStillClosingSession =
            (!currentLease || (currentLease.connectionId === closingConnId && currentLease.sessionGeneration === closingSessionGen)) &&
            (!localActiveConn || localActiveConn === closingConnId);
          if (isStillClosingSession) {
            getMeetingAdmission(closingMeetingInstanceId, identityKey).then(async adm => {
              // Re-verify lease after async read so a reconnecting socket's cleared disconnectedAt is never overwritten
              const latestLease = await getSessionLease(closingMeetingInstanceId, identityKey).catch(() => null);
              const latestLocalConn = rooms.get(roomId)?.get(closingParticipantId)?.connectionId;
              const stillStale =
                (!latestLease || (latestLease.connectionId === closingConnId && latestLease.sessionGeneration === closingSessionGen)) &&
                (!latestLocalConn || latestLocalConn === closingConnId);
              if (stillStale && adm && adm.status === 'ACTIVE') {
                adm.disconnectedAt = Date.now();
                setMeetingAdmission(closingMeetingInstanceId, identityKey, adm).catch(e => logger.warn('Failed to update disconnectedAt', e));
              }
            }).catch(e => logger.warn('Failed to get admission on close', e));
          } else {
            logger.info(`[CLEANUP] Stale disconnect close: user ${userId} has already resumed with newer session generation ${currentLease?.sessionGeneration} (closing: ${closingSessionGen})`);
          }
        }).catch(() => {});
      }

      // Clean up consumer owners to prevent invalid ownership spam
      for (const [consumerId, owner] of consumerOwners.entries()) {
        if (owner === client) {
          consumerOwners.delete(consumerId);
          markConsumerRecentlyClosed(consumerId);
          unregisterConsumerKeyframeStream(consumerId);
        }
      }

      const timeout = setTimeout(async () => {
        logger.info(`Participant ${closingParticipantId} (User ${userId}) visible presence grace expired. Cleaning up visible presence.`);
        await prunePinnedParticipant(roomId, userId, closingParticipantId);
        logger.info(`[CLEANUP] client_cleanup_completed for user ${userId} in room ${roomId}`);

        if (closingMeetingInstanceId && closingSessionGen) {
          const released = await releaseSessionLease(
            closingMeetingInstanceId,
            identityKey,
            closingConnId,
            closingSessionGen
          );
          if (!released) {
            logger.info(`[CLEANUP] Disconnect cleanup for ${userId} ignored: session generation ${closingSessionGen} superseded by newer session.`);
            const rcSuperseded = rooms.get(roomId);
            const currentForPid = rcSuperseded?.get(closingParticipantId);
            if (currentForPid && currentForPid.connectionId === closingConnId) {
              rcSuperseded?.delete(closingParticipantId);
            }
            // Close only the superseded socket's transports; NEVER delete Redis participant/producer records
            // because the newer live lease (potentially on another pod) owns this participant's presence.
            client.transports.forEach(tId => {
              try { mediaController.closeTransport(tId, roomId); } catch (e) {}
            });
            client.transports = [];
            disconnectTimeouts.delete(`${closingParticipantId}:${roomId}`);
            return;
          }
        }

        const roomClients = rooms.get(roomId);
        if (roomClients) {
          const currentRoomClient = roomClients.get(closingParticipantId);
          if (currentRoomClient && currentRoomClient.connectionId && currentRoomClient.connectionId !== closingConnId) {
            logger.info(`[CLEANUP] Disconnect cleanup for ${userId} ignored: local room client replaced by connection ${currentRoomClient.connectionId}`);
            disconnectTimeouts.delete(`${closingParticipantId}:${roomId}`);
            return;
          }

          roomClients.delete(closingParticipantId);
          
          // Close transports on expiry
          client.transports.forEach(tId => {
            try {
              mediaController.closeTransport(tId, roomId);
            } catch (e) {
              logger.warn(`Failed to close transport ${tId}`, e);
            }
          });
          client.transports = [];

          // 1. Remove their producers globally
          await removeRoomProducersByPredicate(roomId, (p: any) => p.participantId === closingParticipantId);
          
          // 2. O(1) removal of leaving participant from global participants hash (avoids O(N^2) HGETALL storms)
          await redis.hdel(`room:${roomId}:participants`, closingParticipantId).catch((e: any) => logger.warn('Redis hdel error on disconnect', e));

          // 3. Clean up local maps if local room is empty
          if (roomClients.size === 0) {
            rooms.delete(roomId);
            cleanupRoomData(roomId);
          }

          // 4. Schedule debounced sync to Redis instead of synchronous full-room HGETALL per disconnect
          syncRoomStateToRedis(roomId, roomSlug);

          // 5. O(1)-first check if GLOBAL room is empty of human participants (never true on Redis error)
          const isGloballyEmpty = await isRoomGloballyEmpty(roomId);

          if (isGloballyEmpty) {
            logger.info(`Room ${roomId} is globally empty after disconnect timeout. Closing meeting instance and wiping room state.`);
            try {
              const recToStop = await db.recording.findFirst({
                where: {
                  OR: [
                    { roomId },
                    { room: { slug: roomId } },
                    { room: { slug: roomSlug } }
                  ],
                  status: { in: ['starting', 'recording'] }
                },
                orderBy: { createdAt: 'desc' }
              });
              if (recToStop) {
                await setRecordingControlState(recToStop.id, 'STOP_REQUESTED', 'ANY');
                await db.recording.updateMany({
                  where: { id: recToStop.id, status: { in: ['starting', 'recording'] } },
                  data: { status: 'stopping', endedAt: new Date() }
                });
                redis.publish(`recorder:stop:${recToStop.id}`, JSON.stringify({ reason: 'room_empty', recordingId: recToStop.id })).catch((e: any) => logger.error("Failed to stop recording on room empty", e));
              }
            } catch(recErr) {
              logger.error("Error auto-stopping recording on room empty", recErr);
            }
            const endedInstanceId = client.meetingInstanceId;
            const endedStartedAt = await getOrCreateMeetingStartedAt(roomId, false).catch(() => null);
            await closeActiveMeetingInstance(roomId, endedInstanceId).catch((e: any) => logger.warn('closeActiveMeetingInstance error', e));
            await redis.del(`room:${roomId}:participants`).catch((e: any) => logger.warn('Redis del error', e));
            await redis.del(`room:${roomSlug}:participants`).catch((e: any) => logger.warn('Redis del error', e));
            await redis.del(`room:${roomId}:producers`).catch((e: any) => logger.warn('Redis del error', e));
            mediaController.cleanupAudioObserver(roomId); // Clean up talking indicator
            mediaController.closeRouter(roomId); // Prevent Mediasoup Router memory leaks
            await redis.del(`room:${roomSlug}:pod`).catch((e: any) => logger.warn('Redis del error', e));
            generateMeetingSummary(roomId, endedInstanceId, endedStartedAt).catch((e: any) => logger.error(`Error triggering summary for room ${roomId}`, e));
          } else {
            let userStillActive = false;
            if (closingMeetingInstanceId) {
              try {
                const currentLease = await getSessionLease(closingMeetingInstanceId, identityKey);
                if (currentLease && currentLease.sessionGeneration > closingSessionGen) {
                  userStillActive = true;
                  logger.info(`[CLEANUP] Suppressing user_left broadcast for ${userId}: active lease generation ${currentLease.sessionGeneration} > closing ${closingSessionGen}`);
                }
              } catch (e) {
                logger.warn('Error checking session lease before user_left', e);
              }
            }

            if (!userStillActive) {
              const pub = redis.publish('signaling:room:broadcast', JSON.stringify({
                roomId,
                message: { type: 'user_left', userId, participantId }
              }));
              if (pub && typeof (pub as any).catch === 'function') {
                (pub as any).catch((e: any) => logger.warn('Failed to publish user_left on disconnect', e));
              }
              broadcastRoomState(roomId);
            }
          }
        }
        disconnectTimeouts.delete(`${closingParticipantId}:${roomId}`);
      }, VISIBLE_PRESENCE_DISCONNECT_GRACE_MS);

      disconnectTimeouts.set(`${participantId}:${roomId}`, timeout);
    });
  });

  type ActionAckPayload = {
    type: 'action:ack';
    clientEventId: string;
    serverEventId: string;
    actionType: string;
    roomId: string;
    senderParticipantId: string;
    status: 'accepted' | 'failed';
    acceptedAt?: string;
    failedAt?: string;
    errorCode?: string;
    message?: string;
  };

  const PROCESSED_EVENT_TTL_MS = 5 * 60 * 1000;
  const MAX_PROCESSED_EVENTS = 50000;

  type ProcessedClientEvent = {
    ack: ActionAckPayload;
    createdAt: number;
  };

  const processedClientEvents = new Map<string, ProcessedClientEvent>();

  function getClientEventKey(roomId: string, senderParticipantId: string, clientEventId: string): string {
    return `${roomId}:${senderParticipantId}:${clientEventId}`;
  }

  function cleanupProcessedClientEvents(now = Date.now()) {
    for (const [key, value] of processedClientEvents.entries()) {
      if (now - value.createdAt > PROCESSED_EVENT_TTL_MS) {
        processedClientEvents.delete(key);
      }
    }

    while (processedClientEvents.size > MAX_PROCESSED_EVENTS) {
      const oldestKey = processedClientEvents.keys().next().value;
      if (!oldestKey) break;
      processedClientEvents.delete(oldestKey);
    }
  }

  function getCachedClientEventAck(
    roomId: string,
    senderParticipantId: string,
    clientEventId: string
  ): ActionAckPayload | undefined {
    cleanupProcessedClientEvents();
    return processedClientEvents.get(getClientEventKey(roomId, senderParticipantId, clientEventId))?.ack;
  }

  function cacheClientEventAck(
    roomId: string,
    senderParticipantId: string,
    clientEventId: string,
    ack: ActionAckPayload
  ) {
    cleanupProcessedClientEvents();
    processedClientEvents.set(getClientEventKey(roomId, senderParticipantId, clientEventId), {
      ack,
      createdAt: Date.now(),
    });
  }

  function emitActionAck(
    client: Client,
    clientEventId: string,
    actionType: string,
    serverEventId: string,
    status: 'accepted' | 'failed' = 'accepted',
    errorCode?: string,
    message?: string
  ) {
    const eventTime = new Date().toISOString();
    const ack: ActionAckPayload = {
      type: 'action:ack',
      clientEventId,
      serverEventId,
      actionType,
      roomId: client.roomId,
      senderParticipantId: client.userId,
      status,
      ...(status === 'accepted' ? { acceptedAt: eventTime } : { failedAt: eventTime }),
      errorCode,
      message
    };
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(JSON.stringify(ack));
    }
    cacheClientEventAck(client.roomId, client.userId, clientEventId, ack);
    logger.info(JSON.stringify({
      timestamp: ack.acceptedAt ?? ack.failedAt ?? new Date().toISOString(),
      stage: status === 'accepted' ? 'acknowledged' : 'failed',
      actionType,
      clientEventId,
      serverEventId,
      roomId: client.roomId,
      participantId: client.userId,
      socketId: client.ws.url ? client.ws.url.substring(0, 8) : 'unknown',
      status,
      errorCode
    }));
  }

  async function handleMessage(client: Client, data: any) {
    const { roomId, userId } = client;

    // If client is in waiting room, they can only send basic messages
    if (
      client.status === 'waiting' &&
      data.type !== 'chat' &&
      data.type !== 'ping' &&
      data.type !== 'resume_session' &&
      data.type !== 'leave_meeting' &&
      data.type !== 'refresh_turn_credentials' &&
      data.type !== 'refreshTurnCredentials'
    ) {
      logger.warn(`User ${userId} attempted ${data.type} while in waiting room`);
      return;
    }

    const confirmableActions = new Set(['chat', 'camera_state', 'mute_state', 'audio_connection_status', 'hand_raise', 'reaction', 'produce']);
    const isConfirmable = confirmableActions.has(data.type) || (data.type === 'stop_producer' && data.appData?.source === 'screen');
    
    // Ensure clientEventId exists for QA/Bot scripts in these actions
    let clientEventId = data.clientEventId;
    if (isConfirmable && !clientEventId) {
      clientEventId = crypto.randomUUID(); // Fallback for old clients
      data.clientEventId = clientEventId;
    }

    if (clientEventId) {
      const cachedAck = getCachedClientEventAck(roomId, userId, clientEventId);

      if (cachedAck) {
        logger.info(JSON.stringify({
          timestamp: new Date().toISOString(),
          level: 'info',
          event: 'action_lifecycle',
          stage: 'duplicate',
          actionType: data.type,
          clientEventId,
          roomId: client.roomId,
          participantId: client.userId,
          errorCode: 'DUPLICATE_EVENT'
        }));
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.send(JSON.stringify(cachedAck));
        }
        return;
      }
    }

    switch (data.type) {
      case 'resume_session': {
        const { meetingInstanceId, resumeToken, lastSessionGeneration } = data;
        const identityKey = getParticipantIdentityKey(client.userId);
        const instanceSettings = meetingInstanceId 
          ? await getMeetingInstanceSettings(meetingInstanceId, true)
          : { waitingRoomEnabled: true, settingsVersion: 1 };
        const isWaitingRoomActive =
      instanceSettings.waitingRoomEnabled &&
      roomSettingsMap.get(roomId)?.bypassWaitingRoom !== true;
        const isHostOrBot = client.role === 'host' || client.role === 'bot' || client.role === 'recorder';

        if (!meetingInstanceId || !resumeToken) {
          const fallbackStatus = (isHostOrBot || !isWaitingRoomActive) ? 'active' : 'waiting';
          client.ws.send(JSON.stringify({ 
            type: 'session_status', 
            status: fallbackStatus, 
            recovered: false,
            reason: 'INVALID_RESUME_CREDENTIALS', 
            meetingInstanceId: meetingInstanceId || '',
            sessionStateVersion: client.sessionStateVersion 
          }));
          break;
        }

        const adm = await getMeetingAdmission(meetingInstanceId, identityKey);
        if (!adm || adm.status !== 'ACTIVE' || !verifyResumeToken(adm, resumeToken)) {
          logger.warn(`[WebRTC] Resume unrecovered for user ${client.userId}: invalid token or not active (status=${adm?.status})`);
          
          let fallbackStatus: 'active' | 'waiting' | 'denied' = 'active';
          if (adm?.status === 'REMOVED' && !isHostOrBot) {
            fallbackStatus = 'denied';
          } else if (adm?.status === 'LEFT' && !isHostOrBot) {
            fallbackStatus = isWaitingRoomActive ? 'waiting' : 'active';
          } else if (adm?.status === 'WAITING' && !isHostOrBot) {
            fallbackStatus = 'waiting';
          } else if (isHostOrBot || !isWaitingRoomActive) {
            fallbackStatus = 'active';
          } else {
            fallbackStatus = 'waiting';
          }

          client.ws.send(JSON.stringify({ 
            type: 'session_status', 
            status: fallbackStatus, 
            recovered: false,
            meetingInstanceId,
            admissionGeneration: adm?.admissionGeneration || 1,
            sessionStateVersion: (adm?.sessionStateVersion || 0) + 1
          }));
          break;
        }

        // If this socket was already recovered and activated during the initial connection handshake, skip duplicate lease rotation and session_status
        if (client.status === 'active' && client.meetingInstanceId === meetingInstanceId && client.resumeToken && client.sessionGeneration && (!lastSessionGeneration || client.sessionGeneration > lastSessionGeneration)) {
          logger.info(`[WebRTC] Skipping duplicate resume_session for already-recovered active socket (user=${client.userId}, gen=${client.sessionGeneration})`);
          break;
        }

        // Clear disconnectedAt and rotate resume token with bounded 60s retry overlap window
        delete adm.disconnectedAt;
        const newResumeToken = rotateResumeToken(adm);
        await setMeetingAdmission(meetingInstanceId, identityKey, adm);

        const leaseResult = await acquireSessionLease(meetingInstanceId, identityKey, POD_ID, client.connectionId || '', adm.admissionGeneration);
        if (!leaseResult.success) {
          logger.warn(`[WebRTC] Failed to acquire session lease for resume: ${leaseResult.reason}`);
          break;
        }

        client.status = 'active';
        client.meetingInstanceId = meetingInstanceId;
        client.sessionGeneration = leaseResult.session!.sessionGeneration;
        client.admissionGeneration = leaseResult.session!.admissionGeneration;
        client.sessionStateVersion = leaseResult.session!.sessionStateVersion;
        client.resumeToken = newResumeToken;

        // Ensure room membership and Redis presence roster are restored on session resume
        if (!rooms.has(roomId)) {
          rooms.set(roomId, new Map());
        }
        rooms.get(roomId)!.set(client.participantId, client);
        const resumedParticipantData = {
          userId: client.userId,
          name: client.name,
          email: client.email,
          role: client.role,
          isMobile: client.isMobile,
          participantId: client.participantId,
          isMuted: client.isMuted,
          isCameraOn: client.isCameraOn,
          isHandRaised: !!client.isHandRaised,
          handRaisedAt: client.handRaisedAt ?? null,
          podId: POD_ID,
          syncedAt: Date.now()
        };
        await redis.hset(`room:${roomId}:participants`, client.participantId, JSON.stringify(resumedParticipantData)).catch((e: any) => logger.warn('Failed to restore resumed participant in Redis', e));
        invalidateActiveRoomParticipantsCache(roomId);
        syncRoomStateToRedis(roomId, client.roomSlug);
        broadcastToRoom(roomId, {
          type: 'user_joined',
          userId: client.userId,
          participantId: client.participantId,
          name: client.name,
          role: client.role,
          isMobile: client.isMobile,
          isMuted: client.isMuted,
          isCameraOn: client.isCameraOn
        }, client.participantId);
        broadcastRoomState(roomId);

        const [roomPerms, userPerm, meetingStartedAt] = await Promise.all([
          getRoomPermissions(roomId),
          getParticipantScreenSharePermission(roomId, identityKey),
          getOrCreateMeetingStartedAt(roomId, false)
        ]);

        client.ws.send(JSON.stringify({
          type: 'session_status',
          recovered: true,
          ...(client.transports.length === 0 ? { mediaState: 'reset' } : {}),
          status: 'active',
          userId: client.userId,
          participantId: client.participantId,
          name: client.name,
          role: client.role,
          roomName: client.roomSlug,
          meetingStartedAt: meetingStartedAt || undefined,
          meetingInstanceId,
          resumeToken: newResumeToken,
          sessionGeneration: client.sessionGeneration,
          admissionGeneration: client.admissionGeneration,
          sessionStateVersion: client.sessionStateVersion,
          permissions: {
            screenSharePolicyMode: roomPerms.screenSharePolicyMode,
            participantScreenSharingEnabled: roomPerms.participantScreenSharingEnabled,
            coHostScreenSharingEnabled: roomPerms.coHostScreenSharingEnabled,
            screenSharePolicyVersion: roomPerms.screenSharePolicyVersion,
            localScreenSharePermission: userPerm
          }
        }));
        setImmediate(() => {
          sendRoomHistoryAndState(client);
        });
        break;
      }

      case 'move_to_waiting':
        if (client.role === 'host' || client.role === 'co-host') {
          redis.publish('signaling:room:broadcast', JSON.stringify({
            roomId,
            command: true,
            action: 'move_to_waiting',
            userId: data.userId,
            slug: client.roomSlug
          }));
        }
        break;

      case 'admit_user':
        if (client.role === 'host' || client.role === 'co-host') {
          redis.publish('signaling:room:broadcast', JSON.stringify({
            roomId,
            command: true,
            action: 'admit_user',
            userId: data.userId,
            slug: client.roomSlug
          }));
        }
        break;

      case 'deny_user':
        if (client.role === 'host' || client.role === 'co-host') {
          redis.publish('signaling:room:broadcast', JSON.stringify({
            roomId,
            command: true,
            action: 'deny_user',
            userId: data.userId
          }));
        }
        break;

      case 'kick_user':
        if (client.role === 'host' || client.role === 'co-host') {
          redis.publish('signaling:room:broadcast', JSON.stringify({
            roomId,
            command: true,
            action: 'kick_user',
            userId: data.userId
          }));
        }
        break;

      case 'ping_participant': {
        if (client.role !== 'host' && client.role !== 'co-host') {
          client.ws.send(JSON.stringify({ type: 'PING_STATUS', pingId: data.pingId || 'unknown', status: 'DENIED' }));
          break;
        }

        // Validate target is in the room currently (or via Redis)
        const targetUserId = data.targetUserId;
        if (!targetUserId) break;

        const senderIdentityKey = getParticipantIdentityKey(client.userId);
        const targetIdentityKey = getParticipantIdentityKey(targetUserId);

        // Rate Limiting
        const nowMs = Date.now();
        const rateResult = await redis.eval(
          PING_RATE_LIMIT_SCRIPT,
          2,
          `rate:ping:${roomId}:${senderIdentityKey}:total`,
          `rate:ping:${roomId}:${senderIdentityKey}:${targetIdentityKey}`,
          nowMs.toString()
        ) as [number, string, number, number];

        if (rateResult[0] === 0) {
          client.ws.send(JSON.stringify({ type: 'PING_STATUS', pingId: data.pingId || 'unknown', status: 'RATE_LIMITED' }));
          break;
        }

        const targetSessionStr = await redis.get(`room:${roomId}:participantSessions:${targetIdentityKey}`);
        if (!targetSessionStr) {
          client.ws.send(JSON.stringify({ type: 'PING_STATUS', pingId: data.pingId || 'unknown', status: 'NOT_REACHABLE' }));
          break;
        }

        const targetSession = JSON.parse(targetSessionStr);
        const pingId = crypto.randomUUID();
        const expiresAt = nowMs + 10000;

        await redis.set(`ping:${pingId}`, JSON.stringify({
          roomId,
          senderIdentityKey,
          targetIdentityKey,
          targetSessionGeneration: targetSession.sessionGeneration,
          sentAt: nowMs,
          expiresAt,
          status: 'SENT'
        }), 'PX', 10000);

        try {
          await db.auditLog.create({
            data: {
              action: 'PARTICIPANT_PING_SENT',
              userId: client.userId,
              roomId: client.roomId,
              details: JSON.stringify({ pingId, targetIdentityKey, targetPodId: targetSession.signalingPodId })
            }
          });
        } catch(e) {}

        client.ws.send(JSON.stringify({ type: 'PING_STATUS', pingId: data.clientPingId || pingId, status: 'SENT', serverPingId: pingId }));

        redis.publish(`signaling:targeted:${targetSession.signalingPodId}`, JSON.stringify({
          type: 'PARTICIPANT_PING',
          pingId,
          roomId,
          targetIdentityKey,
          targetSessionGeneration: targetSession.sessionGeneration,
          senderRole: client.role,
          senderDisplayName: client.name,
          sentAt: nowMs,
          expiresAt
        }));

        break;
      }

      case 'ping_delivery_ack': {
        const pingId = data.pingId;
        const pingRecordStr = await redis.get(`ping:${pingId}`);
        if (!pingRecordStr) break;

        const pingRecord = JSON.parse(pingRecordStr);
        const senderIdentityKey = getParticipantIdentityKey(client.userId);
        
        if (pingRecord.targetIdentityKey !== senderIdentityKey) break;
        if (pingRecord.roomId !== roomId) break;
        if (pingRecord.status !== 'SENT') break; // idempotent
        
        const nowMs = Date.now();
        if (nowMs > pingRecord.expiresAt) break;

        pingRecord.status = 'DELIVERED';
        await redis.set(`ping:${pingId}`, JSON.stringify(pingRecord), 'PX', Math.max(1, pingRecord.expiresAt - nowMs));

        try {
          await db.auditLog.create({
            data: {
              action: 'PARTICIPANT_PING_DELIVERED',
              userId: client.userId,
              roomId: client.roomId,
              details: JSON.stringify({ 
                pingId, 
                visualShown: data.visualShown, 
                audioAttempted: data.audioAttempted, 
                audioPlayed: data.audioPlayed, 
                audioBlocked: data.audioBlocked,
                deliveryLatencyMs: nowMs - pingRecord.sentAt
              })
            }
          });
        } catch(e) {}

        const senderSessionStr = await redis.get(`room:${roomId}:participantSessions:${pingRecord.senderIdentityKey}`);
        if (senderSessionStr) {
          const senderSession = JSON.parse(senderSessionStr);
          redis.publish(`signaling:targeted:${senderSession.signalingPodId}`, JSON.stringify({
            type: 'PING_STATUS',
            pingId,
            roomId,
            senderIdentityKey: pingRecord.senderIdentityKey,
            status: 'DELIVERED'
          }));
        }
        break;
      }

      case 'change_role':
        if (client.role === 'host') {
          redis.publish('signaling:room:broadcast', JSON.stringify({
            roomId,
            command: true,
            action: 'change_role',
            userId: data.userId,
            newRole: data.newRole,
            sourceUserId: client.userId,
            slug: client.roomSlug
          }));
        }
        break;

      case 'force_mute':
        if (client.role === 'host' || client.role === 'co-host') {
          redis.publish('signaling:room:broadcast', JSON.stringify({
            roomId,
            command: true,
            action: 'force_mute',
            userId: data.userId,
            target: data.target,
            sourceUserId: client.userId
          }));
        }
        break;

      case 'ask_to_unmute':
        if (client.role === 'host' || client.role === 'co-host') {
          redis.publish('signaling:room:broadcast', JSON.stringify({
            roomId,
            command: true,
            action: 'ask_to_unmute',
            userId: data.userId,
            hostName: client.name
          }));
        }
        break;

      case 'force_video_off':
        if (client.role === 'host' || client.role === 'co-host') {
          redis.publish('signaling:room:broadcast', JSON.stringify({
            roomId,
            command: true,
            action: 'force_video_off',
            userId: data.userId,
            target: data.target,
            sourceUserId: client.userId
          }));
        }
        break;

      case 'update_room_settings':
        if (client.role === 'host' || client.role === 'co-host') {
          const currentSettings = roomSettingsMap.get(roomId) || getDefaultRoomSettings();
          const d = data.settings || {};
          const newSettings = { ...currentSettings };
          
          if (d.micLocked !== undefined) newSettings.micLocked = d.micLocked;
          if (d.videoLocked !== undefined) newSettings.videoLocked = d.videoLocked;
          if (d.chatLocked !== undefined) newSettings.chatLocked = d.chatLocked;
          const waitingRoomEnabled = d.waitingRoomEnabled !== undefined 
            ? d.waitingRoomEnabled 
            : (d.bypassWaitingRoom !== undefined ? !d.bypassWaitingRoom : undefined);

          if (waitingRoomEnabled !== undefined) {
            newSettings.bypassWaitingRoom = !waitingRoomEnabled;
            const meetingInstanceId = await getActiveMeetingInstanceId(roomId, true);
            if (meetingInstanceId) {
              const updated = await setMeetingInstanceWaitingRoom(meetingInstanceId, waitingRoomEnabled, client.userId);
              (newSettings as any).settingsVersion = updated.settingsVersion;
              (newSettings as any).waitingRoomEnabled = updated.waitingRoomEnabled;
            }
          }
          
          if (d.networkDetectionEnabled !== undefined) newSettings.networkDetectionEnabled = d.networkDetectionEnabled;
          if (d.poorNetworkRttMs !== undefined) {
             if (d.poorNetworkRttMs >= 100 && d.poorNetworkRttMs <= 3000) newSettings.poorNetworkRttMs = d.poorNetworkRttMs;
             else logger.warn("network_detection_settings_update_rejected_validation (RTT)");
          }
          if (d.poorNetworkLossPercent !== undefined) {
             if (d.poorNetworkLossPercent >= 1 && d.poorNetworkLossPercent <= 50) newSettings.poorNetworkLossPercent = d.poorNetworkLossPercent;
             else logger.warn("network_detection_settings_update_rejected_validation (Loss)");
          }
          if (d.poorNetworkJitterMs !== undefined) {
             if (d.poorNetworkJitterMs >= 10 && d.poorNetworkJitterMs <= 1000) newSettings.poorNetworkJitterMs = d.poorNetworkJitterMs;
             else logger.warn("network_detection_settings_update_rejected_validation (Jitter)");
          }
          if (d.networkWindowSize !== undefined) {
             if (d.networkWindowSize >= 3 && d.networkWindowSize <= 20) newSettings.networkWindowSize = d.networkWindowSize;
             else logger.warn("network_detection_settings_update_rejected_validation (WindowSize)");
          }
          if (d.networkMonitorIntervalMs !== undefined) {
             if (d.networkMonitorIntervalMs >= 1000 && d.networkMonitorIntervalMs <= 10000) newSettings.networkMonitorIntervalMs = d.networkMonitorIntervalMs;
             else logger.warn("network_detection_settings_update_rejected_validation (Interval)");
          }
          
          roomSettingsMap.set(roomId, newSettings);
          
          db.room.update({
            where: { id: roomId },
            data: {
              networkDetectionEnabled: newSettings.networkDetectionEnabled,
              poorNetworkRttMs: newSettings.poorNetworkRttMs,
              poorNetworkLossPercent: newSettings.poorNetworkLossPercent,
              poorNetworkJitterMs: newSettings.poorNetworkJitterMs,
              networkWindowSize: newSettings.networkWindowSize,
              networkMonitorIntervalMs: newSettings.networkMonitorIntervalMs,
            }
          }).catch((e: any) => logger.error("Failed to persist network settings", e));
          
          broadcastToRoom(roomId, {
            type: 'room_settings_updated',
            settings: newSettings,
            updatedBy: client.name
          });

          const roomClients = rooms.get(roomId);
          if (roomClients) {
            // If mic just got locked, force mute all attendees
            if (!currentSettings.micLocked && newSettings.micLocked) {
              for (const [id, c] of roomClients.entries()) {
                if (c.status === 'active' && c.role !== 'host' && c.role !== 'co-host') {
                  c.micExemption = false;
                  c.ws.send(JSON.stringify({ type: 'force_mute', reason: 'host_action' }));
                }
              }
            }
            // If video just got locked, force video off for all attendees
            if (!currentSettings.videoLocked && newSettings.videoLocked) {
              for (const [id, c] of roomClients.entries()) {
                if (c.status === 'active' && c.role !== 'host' && c.role !== 'co-host') {
                  c.ws.send(JSON.stringify({ type: 'force_video_off', reason: 'host_action' }));
                }
              }
            }
          }
        } else {
          logger.warn(`network_detection_settings_update_rejected_permission: User ${client.userId} (${client.role}) attempted to update room settings in ${roomId}`);
        }
        break;

      case 'set_screen_share_policy': {
        if (!['host', 'co-host', 'admin'].includes(client.role)) {
           client.ws.send(JSON.stringify({ type: 'error', message: 'Unauthorized' }));
           return;
        }
        const { mode, stopExistingShares } = data;
        const newVersion = await setScreenSharePolicyMode(roomId, mode);

        logger.info(`[AUDIT] SCREEN_SHARE_POLICY_CHANGED | Room: ${roomId} | Actor: ${userId} (${client.role}) | Mode: ${mode} | Version: ${newVersion}`);
        
        broadcastToRoom(roomId, {
          type: 'screen_share_policy_changed',
          mode,
          version: newVersion
        });

        if (stopExistingShares) {
           // Iterate all producers and stop screen shares of attendees / non-hosts
           const producersObj = await redis.hgetall(`room:${roomId}:producers`);
           const roomClients = rooms.get(roomId);
           for (const [pid, pStr] of Object.entries(producersObj)) {
               const p = JSON.parse(pStr as string);
               const isScreen = p.kind === 'video' && (p.appData?.source === 'screen' || p.source === 'screen');
               if (isScreen) {
                   const ownerClient = roomClients?.get(p.participantId) || Array.from(roomClients?.values() || []).find(c => c.userId === p.userId);
                   const authoritativeRole = ownerClient?.role || p.role || 'attendee';
                   if (authoritativeRole !== 'host' && authoritativeRole !== 'co-host' && authoritativeRole !== 'admin') {
                       try { await mediaController.closeProducer(pid, roomId); } catch(e){}
                       await redis.hdel(`room:${roomId}:producers`, pid);
                       broadcastToRoom(roomId, {
                         type: 'screen_share_stopped',
                         actionType: 'screen_share_stopped',
                         producerId: pid,
                         participantId: p.participantId,
                         userId: p.userId
                       });
                       logger.info(`[AUDIT] SCREEN_SHARE_STOPPED_BY_HOST | Room: ${roomId} | Actor: ${userId} | Target: ${p.userId} (${authoritativeRole}) | Producer: ${pid}`);
                   }
               }
           }
        }
        break;
      }

      case 'set_participant_screen_share_permission': {
        if (!['host', 'co-host', 'admin'].includes(client.role)) {
           return;
        }
        const { targetParticipantId, permission } = data; // permission: 'DEFAULT' | 'ALLOW' | 'BLOCK'
        if (!targetParticipantId) return;

        const targetClient = findClientInRoom(roomId, targetParticipantId);
        const authoritativeUserId = targetClient?.userId || targetParticipantId;
        const identityKey = getParticipantIdentityKey(authoritativeUserId);
        const targetPartId = targetClient?.participantId || targetParticipantId;

        const newVersion = await setParticipantScreenSharePermissionCommand(roomId, identityKey, permission);

        logger.info(`[AUDIT] PARTICIPANT_SCREEN_SHARE_PERMISSION_CHANGED | Room: ${roomId} | Actor: ${userId} | TargetParticipant: ${targetPartId} | TargetIdentity: ${identityKey} | Permission: ${permission} | Version: ${newVersion}`);

        broadcastToRoom(roomId, {
          type: 'participant_screen_share_permission_changed',
          targetUserId: authoritativeUserId,
          targetParticipantId: targetPartId,
          permission,
          version: newVersion
        });
        
        if (permission === 'BLOCK') {
          // Immediately stop current shares
          const producersObj = await redis.hgetall(`room:${roomId}:producers`);
          for (const [pid, pStr] of Object.entries(producersObj)) {
              const p = JSON.parse(pStr as string);
              if ((p.participantId === targetPartId || p.userId === authoritativeUserId) && p.kind === 'video' && (p.appData?.source === 'screen' || p.source === 'screen')) {
                  try { await mediaController.closeProducer(pid, roomId); } catch(e){}
                  await redis.hdel(`room:${roomId}:producers`, pid);
                  broadcastToRoom(roomId, {
                    type: 'screen_share_stopped',
                    actionType: 'screen_share_stopped',
                    producerId: pid,
                    participantId: p.participantId,
                    userId: p.userId
                  });
                  logger.info(`[AUDIT] SCREEN_SHARE_STOPPED_BY_HOST | Room: ${roomId} | Actor: ${userId} | Target: ${p.userId} | Producer: ${pid}`);
              }
          }
        }
        break;
      }

      case 'stop_participant_screen_share': {
        if (!['host', 'co-host', 'admin'].includes(client.role)) {
           return;
        }
        const { targetParticipantId } = data;
        if (!targetParticipantId) return;

        const targetClient = findClientInRoom(roomId, targetParticipantId);
        const authoritativeUserId = targetClient?.userId || targetParticipantId;
        const targetPartId = targetClient?.participantId || targetParticipantId;

        let stoppedCount = 0;
        const producersObj = await redis.hgetall(`room:${roomId}:producers`);
        for (const [pid, pStr] of Object.entries(producersObj)) {
            const p = JSON.parse(pStr as string);
            if ((p.participantId === targetPartId || p.userId === authoritativeUserId) && p.kind === 'video' && (p.appData?.source === 'screen' || p.source === 'screen')) {
                try { await mediaController.closeProducer(pid, roomId); } catch(e){}
                await redis.hdel(`room:${roomId}:producers`, pid);
                stoppedCount++;
                broadcastToRoom(roomId, {
                  type: 'screen_share_stopped',
                  actionType: 'screen_share_stopped',
                  producerId: pid,
                  participantId: p.participantId,
                  userId: p.userId
                });
                logger.info(`[AUDIT] SCREEN_SHARE_STOPPED_BY_HOST | Room: ${roomId} | Actor: ${userId} | Target: ${p.userId} | Producer: ${pid}`);
            }
        }
        client.ws.send(JSON.stringify({ type: 'stop_participant_screen_share_result', targetParticipantId, stoppedCount }));
        break;
      }

      case 'stop_all_participant_screen_shares': {
        if (!['host', 'co-host', 'admin'].includes(client.role)) return;
        redis.publish('signaling:room:broadcast', JSON.stringify({
          roomId,
          command: true,
          action: 'stop_all_participant_screen_shares',
          sourceUserId: client.userId
        }));
        break;
      }

      case 'update_large_room_settings': {
        if (['host', 'co-host', 'admin'].includes(client.role)) {
          const currentSettings = roomSettingsMap.get(roomId) || getDefaultRoomSettings();
          const updatedConfig = validateLargeRoomConfig({
            ...currentSettings,
            ...data.settings,
          });

          const newSettings: RoomSettings = {
            ...currentSettings,
            ...updatedConfig,
          };

          roomSettingsMap.set(roomId, newSettings);

          db.room.update({
            where: { id: roomId },
            data: {
              largeRoomMode: newSettings.largeRoomMode,
              largeRoomEnabled: newSettings.largeRoomEnabled,
              maxActiveVideoPublishers: newSettings.maxActiveVideoPublishers,
              maxActiveAudioPublishers: newSettings.maxActiveAudioPublishers,
              maxScreenShares: newSettings.maxScreenShares,
              maxViewersPerRelayRouter: newSettings.maxViewersPerRelayRouter,
              relayProvisionThresholdPercent: newSettings.relayProvisionThresholdPercent,
            }
          }).catch((e: any) => logger.error("Failed to persist large room settings", e));

          logger.info(JSON.stringify({
            event: newSettings.largeRoomEnabled ? 'large_room_mode_enabled' : 'large_room_mode_disabled',
            roomId,
            participantId: client.participantId,
            userRole: client.role,
            largeRoomMode: newSettings.largeRoomMode,
            maxActiveVideoPublishers: newSettings.maxActiveVideoPublishers,
            maxActiveAudioPublishers: newSettings.maxActiveAudioPublishers,
            maxScreenShares: newSettings.maxScreenShares,
          }));

          logger.info(JSON.stringify({
            event: 'large_room_mode_updated',
            roomId,
            participantId: client.participantId,
            userRole: client.role,
            largeRoomMode: newSettings.largeRoomMode,
            settings: newSettings,
          }));

          broadcastToRoom(roomId, {
            type: 'large_room_settings_updated',
            settings: newSettings,
            updatedBy: client.name
          });
        } else {
          logger.warn(`large_room_settings_update_rejected: User ${client.userId} (${client.role}) attempted to update large room settings in ${roomId}`);
        }
        break;
      }

      case 'speaker_promotion_requested': {
        const currentSettings = roomSettingsMap.get(roomId) || getDefaultRoomSettings();
        const speakerRequests = Array.from(new Set([...(currentSettings.speakerRequests || []), client.participantId]));
        const updatedSettings: RoomSettings = { ...currentSettings, speakerRequests };
        roomSettingsMap.set(roomId, updatedSettings);

        logger.info(JSON.stringify({
          event: 'large_room_speaker_request_created',
          roomId,
          participantId: client.participantId,
          userRole: client.role,
          largeRoomMode: currentSettings.largeRoomMode,
        }));

        broadcastToHosts(roomId, {
          type: 'speaker_promotion_requested',
          participantId: client.participantId,
          userId: client.userId,
          name: client.name,
        });
        break;
      }

      case 'speaker_promotion_approved': {
        if (canPromoteParticipantToSpeaker(client.role, data.targetParticipantId, roomSettingsMap.get(roomId) || getDefaultRoomSettings())) {
          const currentSettings = roomSettingsMap.get(roomId) || getDefaultRoomSettings();
          const targetId = data.targetParticipantId;
          const promotedSpeakers = Array.from(new Set([...(currentSettings.promotedSpeakers || []), targetId]));
          const speakerRequests = (currentSettings.speakerRequests || []).filter((id) => id !== targetId);

          const updatedSettings: RoomSettings = { ...currentSettings, promotedSpeakers, speakerRequests };
          roomSettingsMap.set(roomId, updatedSettings);

          logger.info(JSON.stringify({
            event: 'large_room_speaker_request_approved',
            roomId,
            participantId: client.participantId,
            targetParticipantId: targetId,
            userRole: client.role,
            largeRoomMode: currentSettings.largeRoomMode,
          }));

          broadcastToRoom(roomId, {
            type: 'speaker_promotion_approved',
            targetParticipantId: targetId,
            approvedBy: client.name,
          });
        }
        break;
      }

      case 'speaker_promotion_rejected': {
        if (canPromoteParticipantToSpeaker(client.role, data.targetParticipantId, roomSettingsMap.get(roomId) || getDefaultRoomSettings())) {
          const currentSettings = roomSettingsMap.get(roomId) || getDefaultRoomSettings();
          const targetId = data.targetParticipantId;
          const speakerRequests = (currentSettings.speakerRequests || []).filter((id) => id !== targetId);

          const updatedSettings: RoomSettings = { ...currentSettings, speakerRequests };
          roomSettingsMap.set(roomId, updatedSettings);

          logger.info(JSON.stringify({
            event: 'large_room_speaker_request_rejected',
            roomId,
            participantId: client.participantId,
            targetParticipantId: targetId,
            userRole: client.role,
            largeRoomMode: currentSettings.largeRoomMode,
            reason: 'host_rejected',
          }));

          broadcastToRoom(roomId, {
            type: 'speaker_promotion_rejected',
            targetParticipantId: targetId,
            rejectedBy: client.name,
          });
        }
        break;
      }

      case 'speaker_demoted': {
        if (canPromoteParticipantToSpeaker(client.role, data.targetParticipantId, roomSettingsMap.get(roomId) || getDefaultRoomSettings())) {
          const currentSettings = roomSettingsMap.get(roomId) || getDefaultRoomSettings();
          const targetId = data.targetParticipantId;
          const promotedSpeakers = (currentSettings.promotedSpeakers || []).filter((id) => id !== targetId);

          const updatedSettings: RoomSettings = { ...currentSettings, promotedSpeakers };
          roomSettingsMap.set(roomId, updatedSettings);

          logger.info(JSON.stringify({
            event: 'speaker_demoted',
            roomId,
            participantId: client.participantId,
            targetParticipantId: targetId,
            userRole: client.role,
            largeRoomMode: currentSettings.largeRoomMode,
          }));

          broadcastToRoom(roomId, {
            type: 'speaker_demoted',
            targetParticipantId: targetId,
            demotedBy: client.name,
          });
        }
        break;
      }

      case 'leave_meeting':
        logger.info(`User ${userId} explicitly left room ${roomId}. Skipping grace period and invalidating session resumption.`);
        if (client.meetingInstanceId) {
          const identityKey = getParticipantIdentityKey(client.userId);
          await releaseSessionLease(client.meetingInstanceId, identityKey, client.connectionId || '', client.sessionGeneration || 1);
          await redis.hdel(`meeting:${client.meetingInstanceId}:sessions`, identityKey);
          const adm = await getMeetingAdmission(client.meetingInstanceId, identityKey);
          if (adm) {
            adm.status = 'LEFT';
            adm.tokenHash = '';
            adm.previousTokenHash = undefined;
            adm.admissionGeneration = (adm.admissionGeneration || 0) + 1;
            await setMeetingAdmission(client.meetingInstanceId, identityKey, adm);
          }
        }
        const rc = rooms.get(roomId);
        if (rc) {
          rc.delete(client.participantId);
          for (const [pid, c] of rc.entries()) {
            if (c.userId === client.userId) {
              rc.delete(pid);
              const tKey = `${pid}:${roomId}`;
              if (disconnectTimeouts.has(tKey)) {
                clearTimeout(disconnectTimeouts.get(tKey)!);
                disconnectTimeouts.delete(tKey);
              }
            }
          }
          await removeRoomProducersByPredicate(roomId, (p: any) => p.userId === client.userId || p.participantId === client.participantId);
          // 1. Remove their producers globally
          const oldProducers = await getRoomProducers(roomId);
        for (const p of oldProducers) {
          if (p.participantId === client.participantId || p.userId === userId) {
            try { await mediaController.closeProducer(p.producerId, roomId); } catch (_) {}
            broadcastToRoom(roomId, { type: 'producer_closed', producerId: p.producerId, appData: p.appData }, client.participantId);
          }
        }
        await removeRoomProducersByPredicate(roomId, (p: any) => p.participantId === client.participantId || p.userId === userId);
        if (data.type === 'reset_webrtc_state' && client.ws.readyState === WebSocket.OPEN) {
          client.ws.send(JSON.stringify({ type: 'webrtc_state_reset', requestId: data.requestId }));
        }

          // 2. O(1) removal of leaving participant from global participants hash (avoids O(N^2) HGETALL storms)
          await redis.hdel(`room:${roomId}:participants`, client.participantId).catch((e: any) => logger.warn('Redis hdel error on explicit leave', e));

          // 3. Clean up local maps if local room is empty
          if (rc.size === 0) {
            rooms.delete(roomId);
            cleanupRoomData(roomId);
            roomAdmissions.delete(roomId);
          }

          // 4. Schedule debounced sync to Redis instead of synchronous full-room HGETALL per leave
          syncRoomStateToRedis(roomId, client.roomSlug);

          // 5. O(1)-first check if GLOBAL room is empty of human participants (never true on Redis error)
          const isGloballyEmpty = await isRoomGloballyEmpty(roomId);

          if (isGloballyEmpty) {
            logger.info(`Room ${roomId} is globally empty after explicit leave. Closing meeting instance and wiping room state.`);
            try {
              const recToStop = await db.recording.findFirst({
                where: {
                  OR: [
                    { roomId },
                    { room: { slug: roomId } },
                    { room: { slug: client.roomSlug } }
                  ],
                  status: { in: ['starting', 'recording'] }
                },
                orderBy: { createdAt: 'desc' }
              });
              if (recToStop) {
                await setRecordingControlState(recToStop.id, 'STOP_REQUESTED', 'ANY');
                await db.recording.updateMany({
                  where: { id: recToStop.id, status: { in: ['starting', 'recording'] } },
                  data: { status: 'stopping', endedAt: new Date() }
                });
                redis.publish(`recorder:stop:${recToStop.id}`, JSON.stringify({ reason: 'room_empty', recordingId: recToStop.id })).catch((e: any) => logger.error("Failed to stop recording on explicit leave empty room", e));
              }
            } catch(recErr) {
              logger.error("Error auto-stopping recording on explicit leave empty room", recErr);
            }
            const endedInstanceId = client.meetingInstanceId;
            const endedStartedAt = await getOrCreateMeetingStartedAt(roomId, false).catch(() => null);
            await closeActiveMeetingInstance(roomId, endedInstanceId).catch((e: any) => logger.warn('closeActiveMeetingInstance error', e));
            await redis.del(`room:${roomId}:participants`).catch((e: any) => logger.warn('Redis del error', e));
            await redis.del(`room:${client.roomSlug}:participants`).catch((e: any) => logger.warn('Redis del error', e));
            await redis.del(`room:${roomId}:producers`).catch((e: any) => logger.warn('Redis del error', e));
            mediaController.cleanupAudioObserver(roomId);
            mediaController.closeRouter(roomId);
            await redis.del(`room:${client.roomSlug}:pod`).catch((e: any) => logger.warn('Redis del error', e));
            generateMeetingSummary(roomId, endedInstanceId, endedStartedAt).catch((e: any) => logger.error(`Error triggering summary for room ${roomId}`, e));
          } else {
            const pub = redis.publish('signaling:room:broadcast', JSON.stringify({
              roomId,
              message: { type: 'user_left', userId, participantId: client.participantId }
            }));
            if (pub && typeof (pub as any).catch === 'function') {
              (pub as any).catch((e: any) => logger.warn('Failed to publish user_left on explicit leave', e));
            }
          }
        }
        // If there's an existing disconnect timeout, clear it so it doesn't fire later
        if (disconnectTimeouts.has(`${client.participantId}:${roomId}`)) {
          clearTimeout(disconnectTimeouts.get(`${client.participantId}:${roomId}`)!);
          disconnectTimeouts.delete(`${client.participantId}:${roomId}`);
        }
        broadcastRoomState(roomId);
        try { client.ws.close(); } catch(e) { logger.warn('ws.close() error on leave_meeting', e); }
        break;

      case 'end_meeting':
        if (['host', 'admin', 'co-host'].includes(client.role)) {
          logger.info(`Host/Co-host ${userId} initiated end_meeting for room ${roomId}`);
          const endMeetingInstanceId = client.meetingInstanceId || await getActiveMeetingInstanceId(roomId, false).catch(() => null);
          const endMeetingStartedAtMs = await getOrCreateMeetingStartedAt(roomId, false).catch(() => null);
          redis.publish('signaling:room:broadcast', JSON.stringify({
            roomId,
            command: true,
            action: 'end_meeting',
            userId: client.userId,
            slug: client.roomSlug,
            meetingInstanceId: endMeetingInstanceId,
            startedAtMs: endMeetingStartedAtMs,
          }));
        }
        break;


      case 'chat':
        try {
          const settings = roomSettingsMap.get(roomId);
          if (settings && settings.chatLocked && client.role === 'attendee') {
            if (clientEventId) emitActionAck(client, clientEventId, 'chat', '', 'failed', 'NOT_AUTHORIZED', 'Chat is currently locked by the host.');
            else client.ws.send(JSON.stringify({ type: 'error', message: 'Chat is currently locked by the host.' }));
            return;
          }
          if (!data.message || typeof data.message !== 'string' || data.message.trim().length === 0) {
            if (clientEventId) emitActionAck(client, clientEventId, 'chat', '', 'failed', 'INVALID_PAYLOAD', 'Empty message.');
            return;
          }
          if (data.message.length > 4000) {
            if (clientEventId) emitActionAck(client, clientEventId, 'chat', '', 'failed', 'INVALID_PAYLOAD', 'Message too long (max 4000 characters).');
            else client.ws.send(JSON.stringify({ type: 'error', message: 'Message too long (max 4000 characters).' }));
            return;
          }
          if (data.fileUrl && (typeof data.fileUrl !== 'string' || !/^https?:\/\//i.test(data.fileUrl))) {
            if (clientEventId) emitActionAck(client, clientEventId, 'chat', '', 'failed', 'INVALID_PAYLOAD', 'Invalid file URL.');
            else client.ws.send(JSON.stringify({ type: 'error', message: 'Invalid file URL.' }));
            return;
          }

          const serverEventId = crypto.randomUUID();
          const createdAt = new Date();
          const msgPayload = {
            type: 'chat',
            actionType: 'chat',
            clientEventId,
            serverEventId,
            roomId,
            userId,
            senderParticipantId: client.participantId,
            name: client.name,
            message: data.message,
            timestamp: createdAt.toISOString(),
            broadcastAt: createdAt.toISOString(),
            isPrivate: !!data.targetUserId,
            targetUserId: data.targetUserId || null,
            fileUrl: data.fileUrl || null,
            id: serverEventId
          };

          if (clientEventId) {
            emitActionAck(client, clientEventId, 'chat', serverEventId, 'accepted');
          }

          if (data.targetUserId) {
            sendPrivateChatMessage(roomId, data.targetUserId, msgPayload);
          } else {
            broadcastToRoom(roomId, msgPayload, client.participantId);
          }

          asyncWithRetry(
            async () => {
              const dbFormatMessage = {
                id: serverEventId,
                roomId,
                userId,
                senderName: client.name,
                content: data.message,
                fileUrl: data.fileUrl || null,
                isPrivate: !!data.targetUserId,
                targetUserId: data.targetUserId || null,
                createdAt
              };
              await db.chatMessage.create({
                data: dbFormatMessage
              });
              // Write-through to cache after successful DB persist (Option A)
              await appendChatToCache(roomId, dbFormatMessage);
            },
            (err) => {
              logger.error("Failed to persist chat message after retries", err);
              if (client.ws.readyState === WebSocket.OPEN) {
                client.ws.send(JSON.stringify({
                  type: 'chat_persistence_failed',
                  serverEventId,
                  clientEventId
                }));
              }
            }
          );
        } catch (e) {
          logger.error("Failed to process chat message", e);
          if (clientEventId) emitActionAck(client, clientEventId, 'chat', '', 'failed', 'SERVER_ERROR', 'Failed to process chat message');
        }
        break;

      case 'clear_chat': {
        if (client.role === 'host' || client.role === 'co-host') {
          try {
            await db.chatMessage.deleteMany({
              where: { roomId }
            });
            broadcastToRoom(roomId, { type: 'chat_cleared' });
          } catch (e) {
            logger.error("Failed to clear chat", e);
          }
        }
        break;
      }

      case 'reaction':
        if (clientEventId) {
          const serverEventId = crypto.randomUUID();
          emitActionAck(client, clientEventId, 'reaction', serverEventId, 'accepted');
          // Exclude the sender — they already show the reaction locally via sendReaction()
          broadcastToRoom(roomId, {
            type: 'reaction',
            actionType: 'reaction',
            clientEventId,
            serverEventId,
            roomId,
            userId,
            senderParticipantId: userId,
            name: client.name, // Always include name so clients don't need to look it up
            reaction: data.reaction,
            broadcastAt: new Date().toISOString()
          }, client.participantId); // <-- userId as excludeUserId prevents the double-animation
        } else {
          broadcastToRoom(roomId, {
            type: 'reaction',
            actionType: 'reaction',
            roomId,
            userId,
            senderParticipantId: userId,
            name: client.name,
            reaction: data.reaction,
            broadcastAt: new Date().toISOString()
          }, client.participantId);
        }
        break;

      case 'network_quality':
        broadcastToRoom(roomId, {
          type: 'network_quality',
          userId,
          participantId: client.participantId,
          quality: data.quality,
          degradationMode: data.degradationMode || undefined
        }, client.participantId);
        {
          const metricsRoomKey = client.roomSlug || roomId;
          if (data.quality === 'reconnecting') {
            void MeetingMetricsService.incrementEventCounter(metricsRoomKey, 'reconnectCount', 1);
          }
          if (data.degradationMode === 'audio-only' || data.degradationMode === 'audio_only') {
            void MeetingMetricsService.incrementEventCounter(metricsRoomKey, 'audioFirstFallbackCount', 1);
          } else if (data.degradationMode === 'reduced-video' || data.degradationMode === 'low-video') {
            void MeetingMetricsService.incrementEventCounter(metricsRoomKey, 'abrDowngradeEvents', 1);
          }
        }
        break;

      case 'client_metrics_join': {
        const metricsRoomKey = client.roomSlug || roomId;
        const joinToVideoMs = Number(data.joinToVideoMs);
        if (Number.isFinite(joinToVideoMs) && joinToVideoMs >= 0) {
          void MeetingMetricsService.recordJoinToVideo(metricsRoomKey, client.participantId, joinToVideoMs);
          void MeetingMetricsService.recordRoomActivity(metricsRoomKey, {
            currentParticipants: Math.max(1, rooms.get(roomId)?.size || 1),
            meetingInstanceId: client.meetingInstanceId || null,
            incrementJoinCount: true,
          });
        }
        break;
      }

      case 'client_metrics_heartbeat': {
        const metricsRoomKey = client.roomSlug || roomId;
        void MeetingMetricsService.recordParticipantHeartbeat(metricsRoomKey, client.participantId, {
          audioRttMs: data.audioRttMs,
          packetLossPct: data.packetLossPct,
          jitterMs: data.jitterMs,
          spatialLayer: data.spatialLayer,
          audioOnly: Boolean(data.audioOnly),
          networkQuality: data.networkQuality,
        });
        if (Number(data.abrDowngradesDelta) > 0) {
          void MeetingMetricsService.incrementEventCounter(metricsRoomKey, 'abrDowngradeEvents', Number(data.abrDowngradesDelta));
        }
        if (Number(data.audioFirstFallbacksDelta) > 0) {
          void MeetingMetricsService.incrementEventCounter(metricsRoomKey, 'audioFirstFallbackCount', Number(data.audioFirstFallbacksDelta));
        }
        break;
      }

      case 'query_participants': {
        try {
          const search = typeof data.search === 'string' ? data.search.trim().toLowerCase() : '';
          const roleFilter = typeof data.roleFilter === 'string' ? data.roleFilter : 'all';
          const offset = Math.max(0, Number(data.offset) || 0);
          const limit = Math.min(200, Math.max(10, Number(data.limit) || 50));

          const activeParticipants = await getActiveRoomParticipants(roomId);
          let filtered = activeParticipants;

          if (search) {
            filtered = filtered.filter((p: any) =>
              (p.name || '').toLowerCase().includes(search) ||
              (p.email || '').toLowerCase().includes(search) ||
              (p.role || '').toLowerCase().includes(search)
            );
          }

          if (roleFilter === 'speakers') {
            filtered = filtered.filter((p: any) =>
              ['host', 'co-host', 'admin', 'presenter', 'speaker'].includes(p.role) || !p.isMuted || p.isCameraOn
            );
          } else if (roleFilter === 'audience') {
            filtered = filtered.filter((p: any) =>
              !['host', 'co-host', 'admin', 'presenter', 'speaker'].includes(p.role) && p.isMuted && !p.isCameraOn
            );
          }

          const pageItems = filtered.slice(offset, offset + limit);
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.send(JSON.stringify({
              type: 'participants_query_result',
              participants: pageItems,
              totalCount: activeParticipants.length,
              filteredCount: filtered.length,
              offset,
              limit,
              search,
            }));
          }
        } catch (err) {
          logger.error('Failed to query participants', err);
        }
        break;
      }

      case 'request_catchup_summary': {
        try {
          const sinceTimestamp = Number(data.sinceTimestamp) || (Date.now() - 120000);
          const awayDurationSec = Math.max(1, Math.round((Date.now() - sinceTimestamp) / 1000));

          let entries = (roomTranscripts.get(roomId) || []).filter(t => t.timestamp >= sinceTimestamp);
          if (entries.length === 0) {
            const rawRedisList = typeof (redis as any).lrange === 'function' ? await redis.lrange(`room:${roomId}:transcripts`, 0, -1).catch(() => [] as string[]) : ([] as string[]);
            const parsedRedis = rawRedisList
              .map((item: string) => {
                try { return JSON.parse(item); } catch { return null; }
              })
              .filter(Boolean);
            entries = parsedRedis.filter((t: any) => Number(t.timestamp) >= sinceTimestamp);
          }

          const summaryResult = await generateCatchUpSummary(entries, client.name || 'Participant', awayDurationSec);
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.send(JSON.stringify({
              type: 'catchup_summary',
              sinceTimestamp,
              ...summaryResult,
            }));
          }
        } catch (err) {
          logger.error('Failed to generate catch-up summary', err);
        }
        break;
      }

      case '__unused_network_quality_placeholder__':
        broadcastToRoom(roomId, {
          type: 'network_quality',
          userId,
          quality: data.quality
        }, client.participantId);
        break;

      case 'caption':
        // Client-side captions are deprecated in favor of server-side Deepgram.
        // We safely ignore any straggler caption events from older clients.
        break;

      case 'set_caption_language': {
        const { targetLanguage } = data;
        if (targetLanguage && typeof targetLanguage === 'string' && targetLanguage !== 'original' && targetLanguage !== 'off') {
          const cleanLang = targetLanguage.trim().toLowerCase().split('-')[0];
          await redis.sadd(`room:${roomId}:active_languages`, cleanLang).catch(() => {});
          await redis.expire(`room:${roomId}:active_languages`, 86400).catch(() => {});
          logger.info(`[SIGNALING] Registered active translation language '${cleanLang}' for room ${roomId}`);
        }
        break;
      }

      case 'set_spoken_language': {
        const { spokenLanguage } = data;
        if (spokenLanguage && typeof spokenLanguage === 'string') {
          const cleanSpoken = spokenLanguage.trim().toLowerCase();
          await redis.hset(`room:${roomId}:spoken_languages`, userId, cleanSpoken).catch(() => {});
          await redis.expire(`room:${roomId}:spoken_languages`, 86400).catch(() => {});
          if (typeof (mediaController as any).handleSpokenLanguageChange === 'function') {
            await (mediaController as any).handleSpokenLanguageChange(roomId, userId, cleanSpoken).catch((err: any) => {
              logger.warn(`[SIGNALING] Failed to update spoken language for ${userId}:`, err);
            });
          }
          logger.info(`[SIGNALING] Updated spoken language to '${cleanSpoken}' for user ${userId} in room ${roomId}`);
        }
        break;
      }

      case 'ecinema_update':
        if (['host', 'co-host', 'presenter', 'admin'].includes(client.role)) {
          if (data.link) {
            try {
              const url = new URL(data.link);
              if (url.protocol !== 'http:' && url.protocol !== 'https:') {
                client.ws.send(JSON.stringify({ type: 'error', message: 'Invalid eCinema URL.' }));
                return;
              }
            } catch {
              client.ws.send(JSON.stringify({ type: 'error', message: 'Invalid eCinema URL.' }));
              return;
            }
            roomECinema.set(roomId, data.link);
            redis.set(`room:${roomId}:ecinema:link`, data.link, 'EX', 86400).catch((e: any) => logger.warn('Redis ecinema link set error', e));
          } else {
            roomECinema.delete(roomId);
            roomECinemaState.delete(roomId);
            redis.del(`room:${roomId}:ecinema:link`).catch((e: any) => logger.warn('Redis ecinema link del error', e));
            redis.del(`room:${roomId}:ecinema:state`).catch((e: any) => logger.warn('Redis ecinema state del error', e));
          }
          broadcastToRoom(roomId, {
            type: 'ecinema_update',
            link: data.link || null
          });
        }
        break;

      case 'ecinema_action':
        if (['host', 'co-host', 'presenter', 'admin'].includes(client.role)) {
          const stateObj = { action: data.action, time: data.time || 0, serverTime: Date.now() };
          roomECinemaState.set(roomId, stateObj);
          redis.set(`room:${roomId}:ecinema:state`, JSON.stringify(stateObj), 'EX', 86400).catch((e: any) => logger.warn('Redis ecinema state set error', e));
          broadcastToRoom(roomId, {
            type: 'ecinema_action',
            action: data.action,
            time: data.time
          }, client.participantId);
        }
        break;

      case 'donation_status':
        if (client.role === 'host' || client.role === 'co-host') {
          broadcastToRoom(roomId, {
            type: 'donation_status',
            active: data.active
          }, client.participantId);
        }
        break;

      case 'donation_success':
        broadcastToRoom(roomId, {
          type: 'donation_success',
          userId,
          name: client.name,
          amount: data.amount,
          currency: data.currency
        }, client.participantId);
        break;

      case 'note_update':
        try {
          await db.sharedNote.upsert({
            where: { roomId },
            create: { roomId, content: data.content },
            update: { content: data.content }
          });
          await refreshNoteCache(roomId, data.content);
          broadcastToRoom(roomId, {
            type: 'note_update',
            userId,
            content: data.content
          }, client.participantId);
        } catch (e) {
          logger.error("Failed to update shared note", e);
        }
        break;

      case 'poll_create':
        if (client.role === 'host' || client.role === 'co-host') {
          try {
            const newPoll = await db.meetingPoll.create({
              data: {
                id: data.pollId,
                roomId,
                question: data.question,
                options: data.options,
                createdBy: userId,
              }
            });
            await refreshPollsCache(roomId);
            broadcastToRoom(roomId, {
              type: 'poll_create',
              pollId: newPoll.id,
              question: newPoll.question,
              options: newPoll.options,
              userId
            }, client.participantId);
          } catch (e) {
            logger.error("Failed to create poll", e);
          }
        }
        break;
      case 'end_poll':
        try {
          if (client.role === 'host' || client.role === 'co-host') {
            await db.meetingPoll.update({
              where: { id: data.pollId },
              data: { isActive: false }
            });
            await refreshPollsCache(roomId);
            broadcastToRoom(roomId, {
              type: 'poll_ended',
              pollId: data.pollId
            });
          }
        } catch (e) {
          logger.error("Failed to end poll", e);
        }
        break;

      case 'poll_vote':
        try {
          // Increment vote in DB
          const poll = await db.meetingPoll.findUnique({ where: { id: data.pollId } });
          if (poll && Array.isArray(poll.options)) {
            // Check for duplicate vote
            const alreadyVoted = (poll.options as any[]).some(
              (opt: any) => Array.isArray(opt.votedBy) && opt.votedBy.some((v: any) => typeof v === 'string' ? v === userId : v.userId === userId)
            );
            if (alreadyVoted) {
              client.ws.send(JSON.stringify({ type: 'error', message: 'You have already voted on this poll.' }));
              return;
            }
            const updatedOptions = (poll.options as any[]).map((opt: any) => {
              if (opt.id === data.optionId) {
                return { ...opt, votes: (opt.votes || 0) + 1, votedBy: [...(opt.votedBy || []), { userId, name: client.name }] };
              }
              return opt;
            });
            await db.meetingPoll.update({
              where: { id: data.pollId },
              data: { options: updatedOptions }
            });
            await refreshPollsCache(roomId);
          }

          broadcastToRoom(roomId, {
            type: 'poll_vote',
            pollId: data.pollId,
            optionId: data.optionId,
            userId: userId,
            name: client.name
          });
        } catch (e) {
          logger.error("Failed to vote on poll", e);
        }
        break;

      case 'audio_connection_status': {
        const serverEventId = crypto.randomUUID();
        if (clientEventId) emitActionAck(client, clientEventId, 'audio_connection_status', serverEventId, 'accepted');
        
        logger.info(JSON.stringify({
          event: "audio_connection_status_broadcast",
          roomId,
          userId,
          participantId: client.participantId,
          audioConnectionStatus: data.audioConnectionStatus,
          timestamp: new Date().toISOString()
        }));

        broadcastToRoom(roomId, {
          type: 'audio_connection_status',
          actionType: 'audio_connection_status',
          clientEventId,
          serverEventId,
          roomId,
          userId,
          participantId: client.participantId,
          audioConnectionStatus: data.audioConnectionStatus,
          broadcastAt: new Date().toISOString()
        }, client.participantId);
        break;
      }

      case 'mute_state': {
        console.log('SERVER RECEIVED mute_state:', data);
        const serverEventId = crypto.randomUUID();
        if (clientEventId) emitActionAck(client, clientEventId, 'mute_state', serverEventId, 'accepted');
        client.isMuted = data.isMuted;
        syncRoomStateToRedis(roomId, client.roomSlug);
        
        // Pause or resume Mediasoup audio producer and transcription based on mute state
        const producersList = await getRoomProducers(roomId);
        if (producersList) {
          const micProducers = producersList.filter(
            (p: any) =>
              p.kind === 'audio' &&
              p.appData?.source !== 'screen-audio' &&
              (p.participantId === client.participantId || p.userId === userId)
          );
          for (const audioProducer of micProducers) {
            try {
              if (data.isMuted) {
                await mediaController.pauseProducer(audioProducer.producerId, roomId);
              } else {
                await mediaController.resumeProducer(audioProducer.producerId, roomId);
              }
              const updatedProd = { ...audioProducer, paused: !!data.isMuted };
              await redis.hset(`room:${roomId}:producers`, audioProducer.producerId, JSON.stringify(updatedProd));
            } catch (err) {
              logger.warn(`Failed to update producer pause state for ${audioProducer.producerId}:`, err);
            }
            mediaController.handleTranscriptionMute(audioProducer.producerId, roomId, userId, client.name, data.isMuted, { isBot: client.isBot, role: client.role });
          }
        }
        
        broadcastToRoom(roomId, {
          type: 'mute_state',
          actionType: 'mute_state',
          clientEventId,
          serverEventId,
          roomId,
          userId,
          participantId: client.participantId,
          senderParticipantId: client.participantId,
          isMuted: data.isMuted,
          broadcastAt: new Date().toISOString()
        });
        break;
      }

      case 'camera_state': {
        if (client.preempted) break;
        // Update client's tracked state + monotonic revision for cross-pod late joiners
        client.isCameraOn = data.isCameraOn;
        client.audioOnlyMode = data.audioOnlyMode;
        if (data.videoSuspendedReason) client.videoSuspendedReason = data.videoSuspendedReason;
        else delete client.videoSuspendedReason;
        client.cameraStateRev = (client.cameraStateRev || 0) + 1;

        await persistParticipantCameraStateToRedis(roomId, client);
        syncRoomStateToRedis(roomId, client.roomSlug);

        const serverEventId = crypto.randomUUID();
        if (clientEventId) emitActionAck(client, clientEventId, 'camera_state', serverEventId, 'accepted');
        
        broadcastToRoom(roomId, {
          type: 'camera_state',
          actionType: 'camera_state',
          clientEventId,
          serverEventId,
          roomId,
          userId,
          participantId: client.participantId,
          senderParticipantId: client.participantId,
          isCameraOn: data.isCameraOn,
          audioOnlyMode: data.audioOnlyMode,
          videoSuspendedReason: data.videoSuspendedReason,
          sessionGeneration: client.sessionGeneration ?? 0,
          cameraStateRev: client.cameraStateRev,
          broadcastAt: new Date().toISOString()
        });
        break;
      }

      case 'hand_raise': {
        const serverEventId = crypto.randomUUID();
        if (clientEventId) emitActionAck(client, clientEventId, 'hand_raise', serverEventId, 'accepted');
        const nextRaised = !!data.isHandRaised;
        client.isHandRaised = nextRaised;
        client.handRaisedAt = nextRaised ? (client.handRaisedAt || Date.now()) : null;
        syncRoomStateToRedis(roomId, client.roomSlug);
        broadcastToRoom(roomId, {
          type: 'hand_raise',
          actionType: 'hand_raise',
          clientEventId,
          serverEventId,
          roomId,
          userId,
          participantId: client.participantId,
          senderParticipantId: client.participantId,
          isHandRaised: nextRaised,
          handRaisedAt: client.handRaisedAt,
          broadcastAt: new Date().toISOString()
        });
        break;
      }

      case 'lower_hand': {
        if (client.role === 'host' || client.role === 'co-host') {
          redis.publish('signaling:room:broadcast', JSON.stringify({
            roomId,
            command: true,
            action: 'lower_hand',
            targetUserId: data.targetUserId || data.userId,
            targetParticipantId: data.targetParticipantId || data.participantId,
            sourceUserId: client.userId
          }));
        }
        break;
      }

      case 'lower_all_hands': {
        if (client.role === 'host' || client.role === 'co-host') {
          redis.publish('signaling:room:broadcast', JSON.stringify({
            roomId,
            command: true,
            action: 'lower_all_hands',
            sourceUserId: client.userId
          }));
        }
        break;
      }

      case 'pin_participant': {
        if (client.role !== 'host' && client.role !== 'co-host') {
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.send(JSON.stringify({ type: 'error', code: 'FORBIDDEN', message: 'Only hosts and co-hosts can pin participants for everyone.' }));
          }
          break;
        }
        const targetUserId = data.targetUserId || data.userId;
        const targetParticipantId = data.targetParticipantId || data.participantId || targetUserId;
        if (!targetUserId && !targetParticipantId) break;

        const currentPinned = await getPinnedParticipants(roomId);
        const alreadyPinned = currentPinned.some(
          (p) => (targetParticipantId && p.participantId === targetParticipantId) || (targetUserId && p.userId === targetUserId)
        );
        if (alreadyPinned) {
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.send(JSON.stringify({ type: 'pinned_participants_updated', pinnedParticipants: currentPinned }));
          }
          break;
        }
        if (currentPinned.length >= MAX_GLOBAL_PINNED_PARTICIPANTS) {
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.send(JSON.stringify({
              type: 'error',
              code: 'PIN_LIMIT_REACHED',
              message: `You can pin up to ${MAX_GLOBAL_PINNED_PARTICIPANTS} participants at once.`,
            }));
          }
          break;
        }

        const nextPinned: PinnedParticipantEntry[] = [
          ...currentPinned,
          {
            userId: targetUserId || targetParticipantId,
            participantId: targetParticipantId || targetUserId,
            pinnedAt: Date.now(),
            pinnedBy: client.userId,
          },
        ];
        await setPinnedParticipants(roomId, nextPinned);
        broadcastToRoom(roomId, {
          type: 'pinned_participants_updated',
          pinnedParticipants: nextPinned,
          action: 'pin',
          targetUserId: targetUserId || targetParticipantId,
          targetParticipantId: targetParticipantId || targetUserId,
          actorName: client.name,
        });
        break;
      }

      case 'unpin_participant': {
        if (client.role !== 'host' && client.role !== 'co-host') {
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.send(JSON.stringify({ type: 'error', code: 'FORBIDDEN', message: 'Only hosts and co-hosts can unpin participants.' }));
          }
          break;
        }
        const targetUserId = data.targetUserId || data.userId;
        const targetParticipantId = data.targetParticipantId || data.participantId;
        const currentPinned = await getPinnedParticipants(roomId);
        const nextPinned = currentPinned.filter(
          (p) =>
            !(
              (targetParticipantId && p.participantId === targetParticipantId) ||
              (targetUserId && p.userId === targetUserId)
            )
        );
        await setPinnedParticipants(roomId, nextPinned);
        broadcastToRoom(roomId, {
          type: 'pinned_participants_updated',
          pinnedParticipants: nextPinned,
          action: 'unpin',
          targetUserId,
          targetParticipantId,
          actorName: client.name,
        });
        break;
      }

      case 'clear_pinned_participants': {
        if (client.role !== 'host' && client.role !== 'co-host') {
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.send(JSON.stringify({ type: 'error', code: 'FORBIDDEN', message: 'Only hosts and co-hosts can clear pinned participants.' }));
          }
          break;
        }
        await setPinnedParticipants(roomId, []);
        broadcastToRoom(roomId, {
          type: 'pinned_participants_updated',
          pinnedParticipants: [],
          action: 'clear',
          actorName: client.name,
        });
        break;
      }

      case 'sync_panel':
        if (client.role === 'host' || client.role === 'co-host') {
          broadcastToRoom(roomId, {
            type: 'sync_panel',
            panel: data.panel
          }, client.participantId);
        }
        break;

      case 'start_recording':
        if (['host', 'co-host', 'admin'].includes(client.role)) {
          try {
            const room = await db.room.findUnique({ where: { id: roomId } });
            if (room) {
              const protocol = process.env.NODE_ENV === 'production' ? 'https' : 'http';
              const domain = process.env.NEXT_PUBLIC_FRONTEND_DOMAIN || 'konn3ctedge.konn3ct.net';
              
              // 1. Create DB entry for the recording (always owned by the host / room owner)
              const recording = await db.recording.create({
                data: {
                  title: `${room.name} - Recording`,
                  roomId: room.id,
                  ownerId: room.ownerId,
                  status: 'starting'
                }
              });

              // 1. Create durable STARTING control state and DB record
              await setRecordingControlState(recording.id, 'STARTING', 'ANY');

              // 2. Generate secure short-lived token for the bot
              const participantId = crypto.randomUUID();
              const botToken = jwt.sign(
                { role: 'recorder', purpose: 'recording_bot', roomId: room.id, roomSlug: room.slug, recordingId: recording.id, participantId },
                getJwtSecret(),
                { expiresIn: '4h' }
              );

              // 3. Launch via central queue
              const launchResult = await launchRecorderBot({
                roomId: room.id,
                roomSlug: room.slug,
                recordingId: recording.id,
                botToken,
                url: `${protocol}://${domain}/recording/${room.slug}?botToken=${botToken}`
              });

              if (launchResult.queued) {
                broadcastToRoom(roomId, { type: 'recording_started' });

                // Watchdog to prevent recording getting stuck in 'starting' forever
                setTimeout(async () => {
                  try {
                    const check = await db.recording.findUnique({ where: { id: recording.id } });
                    if (check && check.status === 'starting') {
                      await setRecordingControlState(recording.id, 'STOPPED', 'ANY');
                      await db.recording.update({
                        where: { id: recording.id },
                        data: { 
                          status: 'failed',
                          failureReason: 'WATCHDOG_START_TIMEOUT',
                          endedAt: new Date()
                        }
                      });
                      logger.warn(`Recording watchdog timed out for job ${recording.id}`);
                      broadcastToRoom(roomId, { type: 'recording_stopped', reason: 'WATCHDOG_START_TIMEOUT' });
                    }
                  } catch (err) {
                    logger.error(`Watchdog check failed for recording ${recording.id}`, err);
                  }
                }, 120000); // 120 seconds (allows time for bot to spin up and load media)
              } else {
                await setRecordingControlState(recording.id, 'STOPPED', 'ANY');
                await db.recording.update({
                  where: { id: recording.id },
                  data: { status: 'failed' }
                });
                logger.error(`Failed to push recording job to queue for room ${roomId}: ${launchResult.error}`);
                client.ws.send(JSON.stringify({ type: 'error', message: 'Failed to start recording. Please try again.' }));
                broadcastToRoom(roomId, { type: 'recording_stopped', reason: 'QUEUE_ERROR' });
              }
            } else {
              client.ws.send(JSON.stringify({ type: 'error', message: 'Room not found.' }));
              broadcastToRoom(roomId, { type: 'recording_stopped', reason: 'ROOM_NOT_FOUND' });
            }
          } catch (e) {
            logger.error('Failed to start recording', e);
            client.ws.send(JSON.stringify({ type: 'error', message: 'Failed to start recording.' }));
            broadcastToRoom(roomId, { type: 'recording_stopped', reason: 'ERROR' });
          }
        }
        break;

      case 'stop_recording':
        if (['host', 'co-host', 'admin'].includes(client.role)) {
          const reason = data.reason || 'manual_stop';
          const activeRec = await db.recording.findFirst({
            where: { OR: [{ roomId }, { room: { slug: roomId } }, { room: { slug: client.roomSlug } }], status: { in: ['starting', 'recording'] } },
            orderBy: { createdAt: 'desc' }
          });
          if (activeRec) {
            await setRecordingControlState(activeRec.id, 'STOP_REQUESTED', 'ANY');
            await db.recording.updateMany({
              where: { id: activeRec.id, status: { in: ['starting', 'recording'] } },
              data: { status: 'stopping', endedAt: new Date() }
            });
            redis.publish(`recorder:stop:${activeRec.id}`, JSON.stringify({ reason, recordingId: activeRec.id })).catch((e: any) => logger.error("Failed to publish stop recording", e));
            broadcastToRoom(roomId, { type: 'recording_stopping', recordingId: activeRec.id });
          } else if (data.recordingId) {
            await setRecordingControlState(data.recordingId, 'STOP_REQUESTED', 'ANY');
            redis.publish(`recorder:stop:${data.recordingId}`, JSON.stringify({ reason, recordingId: data.recordingId })).catch((e: any) => logger.error("Failed to publish stop recording", e));
            broadcastToRoom(roomId, { type: 'recording_stopping', recordingId: data.recordingId });
          }
        }
        break;

      case 'admit_all':
        if (client.role === 'host' || client.role === 'co-host') {
          const currentSettings = roomSettingsMap.get(roomId) || getDefaultRoomSettings();
          const newSettings: any = { ...currentSettings, bypassWaitingRoom: true };
          const activeInstanceId = await getActiveMeetingInstanceId(roomId, true);
          if (activeInstanceId) {
            const updated = await setMeetingInstanceWaitingRoom(activeInstanceId, false, client.userId);
            newSettings.settingsVersion = updated.settingsVersion;
            newSettings.waitingRoomEnabled = updated.waitingRoomEnabled;
          }
          roomSettingsMap.set(roomId, newSettings);
          broadcastToRoom(roomId, {
            type: 'room_settings_updated',
            settings: newSettings
          });
          redis.publish('signaling:room:broadcast', JSON.stringify({
            roomId,
            command: true,
            action: 'admit_all',
            slug: client.roomSlug,
            sourceUserId: client.userId
          }));
        }
        break;

      case 'deny_all':
        if (client.role === 'host' || client.role === 'co-host') {
          redis.publish('signaling:room:broadcast', JSON.stringify({
            roomId,
            command: true,
            action: 'deny_all'
          }));
        }
        break;

      case 'ask_question':
        try {
          const newQ = await db.meetingQA.create({
            data: {
              roomId,
              userId: data.isAnonymous ? null : userId,
              authorName: data.isAnonymous ? 'Anonymous' : client.name,
              isAnonymous: !!data.isAnonymous,
              question: data.question,
            }
          });
          await refreshQaCache(roomId);
          broadcastToRoom(roomId, {
            type: 'qa_updated',
            action: 'ask',
            message: newQ
          });
        } catch (e) {
          logger.error("Failed to ask question", e);
        }
        break;

      case 'upvote_question':
        try {
          const q = await db.meetingQA.findUnique({ where: { id: data.questionId } });
          if (q) {
            const voterIds = Array.isArray(q.voterIds) ? q.voterIds : [];
            if (!voterIds.includes(userId)) {
              const updated = await db.meetingQA.update({
                where: { id: data.questionId },
                data: {
                  upvotes: q.upvotes + 1,
                  voterIds: [...voterIds, userId]
                }
              });
              await refreshQaCache(roomId);
              broadcastToRoom(roomId, {
                type: 'qa_updated',
                action: 'upvote',
                message: updated
              });
            }
          }
        } catch (e) {
          logger.error("Failed to upvote question", e);
        }
        break;

      case 'answer_question':
        if (client.role === 'host' || client.role === 'co-host') {
          try {
            const updated = await db.meetingQA.update({
              where: { id: data.questionId },
              data: {
                isAnswered: true,
                answerText: data.answerText,
                answeredBy: client.name
              }
            });
            await refreshQaCache(roomId);
            broadcastToRoom(roomId, {
              type: 'qa_updated',
              action: 'answer',
              message: updated
            });
          } catch (e) {
            logger.error("Failed to answer question", e);
          }
        }
        break;

      case 'delete_question':
        if (client.role === 'host' || client.role === 'co-host') {
          try {
            await db.meetingQA.delete({ where: { id: data.questionId } });
            await refreshQaCache(roomId);
            broadcastToRoom(roomId, {
              type: 'qa_updated',
              action: 'delete',
              questionId: data.questionId
            });
          } catch (e) {
            logger.error("Failed to delete question", e);
          }
        }
        break;

      // --- WebRTC Media Signaling ---
      case 'getRouterRtpCapabilities': {
        console.log('>>> [SFU_DEBUG] getRouterRtpCapabilities REACHED for room:', roomId, 'requestId:', data.requestId);
        try {
          const routerObj = await mediaController.getOrCreateRouter(roomId);
          const rtpCapabilities = (routerObj as any)?.rtpCapabilities?.rtpCapabilities 
            || (routerObj as any)?.rtpCapabilities 
            || ((routerObj as any)?.codecs ? routerObj : undefined);
            
          if (!rtpCapabilities || !rtpCapabilities.codecs) {
            logger.error(`[SFU] getRouterRtpCapabilities: rtpCapabilities missing or invalid for room ${roomId}`);
          }
          client.ws.send(JSON.stringify({ type: 'routerCapabilities', rtpCapabilities, requestId: data.requestId }));
        } catch (err) {
          logger.error(`[SFU] getRouterRtpCapabilities error for room ${roomId}:`, err);
          client.ws.send(JSON.stringify({ type: 'routerCapabilities', rtpCapabilities: null, error: 'Failed to fetch router capabilities', requestId: data.requestId }));
        }
        break;
      }

      case 'createWebRtcTransport': {
        if (client.status !== 'active') {
          logger.warn(`[MEDIA_AUTH] User ${userId} attempted createWebRtcTransport while status=${client.status}`);
          client.ws.send(JSON.stringify({ type: 'error', message: 'Unauthorized: participant is not active.', requestId: data.requestId }));
          break;
        }
        const transportParams = await mediaController.createWebRtcTransport(roomId, data.direction);
        client.transports.push(transportParams.id);

        // Generate temporary TURN credentials via centralized TurnCredentialService
        const turnBundle = generateTurnCredentials(client.userId);
        const turnCredentialsMeta = {
          ttlSeconds: turnBundle.ttlSeconds,
          issuedAt: turnBundle.issuedAt,
          expiresAt: turnBundle.expiresAt,
          refreshAfterSeconds: turnBundle.refreshAfterSeconds,
          refreshAt: turnBundle.refreshAt,
        };

        // Attach iceServers and expiry metadata into the transportParams
        const fullTransportParams = {
          ...transportParams,
          iceServers: turnBundle.iceServers,
          turnCredentials: turnCredentialsMeta,
        };

        client.ws.send(JSON.stringify({
          type: 'transportCreated',
          transportParams: fullTransportParams,
          turnCredentials: turnCredentialsMeta,
          direction: data.direction,
          requestId: data.requestId
        }));
        break;
      }

      case 'connectWebRtcTransport': {
        if (client.status !== 'active') {
          logger.warn(`[MEDIA_AUTH] User ${userId} attempted connectWebRtcTransport while status=${client.status}`);
          client.ws.send(JSON.stringify({ type: 'transportConnectError', transportId: data.transportId, error: 'Unauthorized: participant is not active.', requestId: data.requestId }));
          break;
        }
        try {
          if (!client.transports.includes(data.transportId)) {
            client.transports.push(data.transportId);
          }
          await mediaController.connectTransport(data.transportId, data.dtlsParameters, roomId);
          client.ws.send(JSON.stringify({ type: 'transportConnected', transportId: data.transportId, requestId: data.requestId }));
        } catch (err: any) {
          logger.error(`[SFU] connectWebRtcTransport failed for transport ${data.transportId}:`, err);
          client.ws.send(JSON.stringify({ type: 'transportConnectError', transportId: data.transportId, error: err.message || 'Connection failed', requestId: data.requestId }));
        }
        break;
      }

      case 'produce': {
        if (client.status !== 'active') {
          logger.warn(`[MEDIA_AUTH] User ${userId} attempted produce while status=${client.status}`);
          client.ws.send(JSON.stringify({
            type: 'produce_failed',
            requestId: data.requestId,
            errorCode: 'PARTICIPANT_NOT_ACTIVE',
            clientEventId: data.clientEventId,
            serverEventId: crypto.randomUUID(),
            message: 'Unauthorized: participant is not active.'
          }));
          return;
        }
        if (!client.transports || !client.transports.includes(data.transportId)) {
          const errPayload = {
            event: "sfu_produce_failed",
            errorCode: "SEND_TRANSPORT_NOT_READY",
            roomId: roomId,
            participantId: userId,
            socketId: client.ws.url || 'unknown',
            transportId: data.transportId
          };
          logger.warn(`Produce failed: ${JSON.stringify(errPayload)}`);
          client.ws.send(JSON.stringify({
            type: 'produce_failed',
            requestId: data.requestId,
            errorCode: 'SEND_TRANSPORT_NOT_READY',
            clientEventId: data.clientEventId,
            serverEventId: crypto.randomUUID(),
            message: 'Send transport not ready. Create/connect transport before produce.'
          }));
          return;
        }

        if (!data.kind || !data.rtpParameters) {
          logger.warn(`Missing required parameters for produce from ${userId}`);
          return;
        }
        
        const settings = roomSettingsMap.get(roomId) || validateLargeRoomConfig({ largeRoomMode: 'standard' });
        const roomProducersList = await getRoomProducers(roomId);
        const participantCtx = {
          userId: client.userId,
          participantId: client.participantId,
          role: client.role,
          micExemption: client.micExemption,
        };

        const appData: Record<string, any> = data.appData || {};
        const source = appData.source || 'camera'; // 'camera' | 'screen'

        if (data.kind === 'audio') {
          const audioCheck = canParticipantPublishAudio(participantCtx, settings, roomProducersList);
          if (!audioCheck.allowed) {
            client.ws.send(JSON.stringify({
              type: 'produce_failed',
            requestId: data.requestId,
              errorCode: 'AUDIO_PUBLISH_LIMIT_REACHED',
              clientEventId: data.clientEventId,
              serverEventId: crypto.randomUUID(),
              message: audioCheck.reason,
            }));
            return;
          }
        }

        if (data.kind === 'video' && source !== 'screen') {
          const videoCheck = canParticipantPublishVideo(participantCtx, settings, roomProducersList);
          if (!videoCheck.allowed) {
            client.ws.send(JSON.stringify({
              type: 'produce_failed',
            requestId: data.requestId,
              errorCode: 'VIDEO_PUBLISH_LIMIT_REACHED',
              clientEventId: data.clientEventId,
              serverEventId: crypto.randomUUID(),
              message: videoCheck.reason,
            }));
            return;
          }
        }

        if (data.kind === 'video' && source === 'screen') {
          const authCheck = await canParticipantShareScreenAdvanced(roomId, participantCtx);
          if (!authCheck.allowed) {
            client.ws.send(JSON.stringify({
              type: 'produce_failed',
            requestId: data.requestId,
              errorCode: authCheck.reason === 'SCREEN_SHARE_LIMIT_REACHED' ? authCheck.reason : 'SCREEN_SHARE_NOT_ALLOWED',
              clientEventId: data.clientEventId,
              serverEventId: crypto.randomUUID(),
              message: authCheck.reason || 'Screen sharing not allowed',
            }));
            return;
          }

          const screenCheck = canParticipantShareScreen(participantCtx, settings, roomProducersList);
          if (!screenCheck.allowed) {
            client.ws.send(JSON.stringify({
              type: 'produce_failed',
            requestId: data.requestId,
              errorCode: 'SCREEN_SHARE_LIMIT_REACHED',
              clientEventId: data.clientEventId,
              serverEventId: crypto.randomUUID(),
              message: screenCheck.reason,
            }));
            return;
          }
          // Tag request with version to double check later
          (data as any).authVersion = authCheck.version;
        }

        const isAudioMic = data.kind === 'audio' && source !== 'screen-audio';
        const isCameraVideo = data.kind === 'video' && source !== 'screen';
        // Always honor explicit client paused intent (e.g. muted mic recovery) over stale client.isMuted.
        const startPaused = isAudioMic
          ? (data.paused !== undefined ? !!data.paused : (client.isMuted ?? true))
          : !!data.paused;
        if (isAudioMic) {
          client.isMuted = startPaused;
        } else if (isCameraVideo) {
          client.isCameraOn = !startPaused;
          if (!startPaused) {
            delete client.videoSuspendedReason;
          }
        }

        const producerRes = await mediaController.createProducer(
          data.transportId, 
          data.kind, 
          data.rtpParameters, 
          roomId, 
          userId, 
          client.name, 
          { isBot: client.isBot, role: client.role },
          appData,
          startPaused
        );
        const producerId = typeof producerRes === 'string' ? producerRes : (producerRes?.id || (producerRes as any)?.producerId);

        if (data.kind === 'video' && source === 'screen') {
           const finalAuthCheck = await canParticipantShareScreenAdvanced(roomId, participantCtx);
           const reqVersion = (data as any).authVersion;
           
           if (!finalAuthCheck.allowed || (reqVersion !== undefined && finalAuthCheck.version !== reqVersion)) {
               logger.warn(`Screen share rejected due to policy race condition for ${userId}`);
               try { await mediaController.closeProducer(producerId, roomId); } catch(e){}
               
               client.ws.send(JSON.stringify({
                 type: 'produce_failed',
            requestId: data.requestId,
                 errorCode: 'SCREEN_SHARE_NOT_ALLOWED',
                 clientEventId: data.clientEventId,
                 serverEventId: crypto.randomUUID(),
                 message: finalAuthCheck.reason || 'STALE_PERMISSION_VERSION',
               }));
               return;
           }
        }
        
        logger.info(JSON.stringify({
          event: "producer_created",
          timestamp: Date.now(),
          roomId,
          participantId: userId,
          kind: data.kind,
          source,
          producerId,
          paused: startPaused,
          clientEventId: data.clientEventId || undefined
        }));

        // QA-004 Codec Logging
        if (data.kind === 'video' && process.env.NODE_ENV !== 'production') {
          const codec = data.rtpParameters?.codecs?.[0];
          if (codec) {
            logger.info(`[QA-004 Codec] Video producer created | User: ${userId.substring(0,6)}... | Codec: ${codec.mimeType} | Params: ${JSON.stringify(codec.parameters || {})} | ProducerID: ${producerId.substring(0,6)}...`);
          }
        }

        // Remove any stale microphone audio producer entries for this participant before storing the new one
        if (isAudioMic) {
          await removeRoomProducersByPredicate(
            roomId,
            (p: any) =>
              p.kind === 'audio' &&
              p.appData?.source !== 'screen-audio' &&
              (p.participantId === client.participantId || p.userId === userId)
          ).catch(() => {});
        }

        // Track for late joiners — store appData and paused state so late joiners know source type and mute state
        const newProd = { producerId, userId, participantId: client.participantId, name: client.name, role: client.role, kind: data.kind, appData, paused: startPaused };
        await redis.hset(`room:${roomId}:producers`, producerId, JSON.stringify(newProd));

        // HF003.1: Keep authoritative server camera state in sync with live unpaused camera video production
        // so reconnect/republish room-state broadcasts across all pods never report isCameraOn=false while video is live.
        if (data.kind === 'video' && source === 'camera' && !startPaused) {
          client.isCameraOn = true;
          client.audioOnlyMode = false;
          delete client.videoSuspendedReason;
          client.cameraStateRev = (client.cameraStateRev || 0) + 1;
          await persistParticipantCameraStateToRedis(roomId, client);
          syncRoomStateToRedis(roomId, client.roomSlug);
        }

        client.ws.send(JSON.stringify({ type: 'produced', id: producerId, kind: data.kind, requestId: data.requestId, paused: startPaused }));
        if (clientEventId) emitActionAck(client, clientEventId, 'produce', producerId, 'accepted');

        // Broadcast to others — include appData.source and authoritative isMuted
        broadcastToRoom(roomId, { 
          type: 'newProducer', 
          producerId, 
          userId, 
          participantId: client.participantId, 
          name: client.name, 
          kind: data.kind, 
          appData, 
          paused: startPaused,
          isMuted: isAudioMic ? (client.isMuted ?? true) : undefined
        }, client.participantId);

        // For screen share, send a dedicated state event so peers update isScreenSharing immediately
        if (source === 'screen') {
          const ssEventId = crypto.randomUUID();
          broadcastToRoom(roomId, { 
            type: 'screen_share_started',
            actionType: 'screen_share_started',
            clientEventId,
            serverEventId: ssEventId,
            roomId,
            userId,
            senderParticipantId: userId,
            producerId,
            broadcastAt: new Date().toISOString()
          }, client.participantId);
        }
        break;
      }

      case 'consume': {
        if (client.status !== 'active') {
          logger.warn(`[MEDIA_AUTH] User ${userId} attempted consume while status=${client.status}`);
          client.ws.send(JSON.stringify({ type: 'consume_failed', errorCode: 'PARTICIPANT_NOT_ACTIVE', reason: 'Unauthorized: participant is not active.', producerId: data.producerId, requestId: data.requestId }));
          return;
          client.ws.send(JSON.stringify({ type: 'error', message: 'Unauthorized: participant is not active.', requestId: data.requestId }));
          break;
        }
        const now = Date.now();
        if (!consumeBursts.has(roomId)) consumeBursts.set(roomId, []);
        consumeBursts.get(roomId)!.push(now);
        
        try {
          const router = await mediaController.getOrCreateRouter(roomId);
          const allProducers = await getRoomProducers(client.roomId);
          const targetProducer = allProducers.find((p: any) => p.producerId === data.producerId);

          const hasRecvTransport = client.transports && client.transports.includes(data.transportId);
          const hasRtpCapabilities = !!data.rtpCapabilities;
          
          let canConsume = false;
          try {
            canConsume = await mediaController.canConsume(roomId, data.producerId, data.rtpCapabilities, data.transportId);
          } catch (err) {
            logger.error(`[SFU] router.canConsume threw error for producer ${data.producerId}:`, err);
          }

          // 1. Log structured attempt
          logger.info(JSON.stringify({
            event: "sfu_consume_attempt",
            roomId: roomId,
            participantId: userId,
            socketId: client.ws.url || 'unknown',
            producerId: data.producerId,
            producerOwnerId: targetProducer?.userId || "unknown",
            producerKind: targetProducer?.kind || "unknown",
            producerSource: targetProducer?.appData?.source || "unknown",
            hasRecvTransport,
            hasRtpCapabilities,
            canConsume
          }));

          let failReason = null;
          let preciseReason = "UNKNOWN_RTP_CAPABILITY_MISMATCH";
          let sfuProducer = null;

          if (!hasRecvTransport) failReason = "RECV_TRANSPORT_NOT_READY";
          else if (!hasRtpCapabilities) failReason = "MISSING_RTP_CAPABILITIES";
          else if (!targetProducer) failReason = "PRODUCER_CLOSED";
          else if (targetProducer.participantId === client.participantId) failReason = "SELF_CONSUME_NOT_ALLOWED";
          else if (!canConsume) {
            sfuProducer = await mediaController.getProducer(data.producerId, roomId);
            if (!sfuProducer) {
              failReason = "PRODUCER_CLOSED";
              await redis.hdel(`room:${roomId}:producers`, data.producerId).catch(() => {});
            } else {
              failReason = "RTP_CAPABILITIES_MISMATCH";
            }
            const consumerCodecs = data.rtpCapabilities?.codecs || [];
            const hasAudioOpus = consumerCodecs.some((c: any) => c.mimeType?.toLowerCase() === 'audio/opus');
            const hasVideoCodec = consumerCodecs.some((c: any) => c.mimeType?.toLowerCase().startsWith('video/'));
            
            // Assume producer and consumer share the same router unless routerId is explicitly on producer appData
            const producerRouterId = sfuProducer?.appData?.routerId || router.id;
            
            if (producerRouterId !== router.id) {
              preciseReason = "ROUTER_MISMATCH";
            } else if (!data.rtpCapabilities?.codecs || data.rtpCapabilities.codecs.length === 0) {
              preciseReason = "CONSUMER_CAPABILITIES_EMPTY_CODECS";
            } else if (targetProducer.kind === 'audio' && !hasAudioOpus) {
              preciseReason = "CONSUMER_CAPABILITIES_MISSING_OPUS";
            } else if (targetProducer.kind === 'video' && !hasVideoCodec) {
              preciseReason = "CONSUMER_CAPABILITIES_MISSING_VIDEO_CODEC";
            } else if (sfuProducer && sfuProducer.rtpParameters?.codecs?.[0]) {
              const producerMimeType = sfuProducer.rtpParameters.codecs[0].mimeType?.toLowerCase();
              const isInConsumer = consumerCodecs.some((c: any) => c.mimeType?.toLowerCase() === producerMimeType);
              if (!isInConsumer) {
                preciseReason = "PRODUCER_CODEC_NOT_IN_CONSUMER_CAPABILITIES";
              }
            }

            // Rate limit or only QA log the large payload
            if (process.env.NODE_ENV !== 'production' || process.env.QA_DIAGNOSTICS_MODE === 'true') {
              const logKey = `${userId}:${data.producerId}`;
              if (!sfuConsumeMismatchLogged.has(logKey)) {
                sfuConsumeMismatchLogged.add(logKey);
                // Clear the cache after 60 seconds to avoid memory leak and allow future logging
                setTimeout(() => sfuConsumeMismatchLogged.delete(logKey), 60000);

                const fingerprintPayload = {
                  event: "sfu_rtp_capability_compare_failed",
                  roomId: roomId,
                  participantId: userId,
                  producerId: data.producerId,
                  producerOwnerId: targetProducer.userId,
                  producerKind: targetProducer.kind,
                  producerSource: targetProducer.appData?.source || "unknown",
                  producerCodec: sfuProducer?.rtpParameters?.codecs?.[0]?.mimeType || "unknown",
                  consumerCodecList: consumerCodecs.map((c: any) => c.mimeType),
                  routerCodecList: ((router as any)?.rtpCapabilities?.codecs || (router as any)?.codecs)?.map((c: any) => c.mimeType),
                  canConsume: false,
                  reason: preciseReason,
                  routerId: router.id,
                  producerRouterId: producerRouterId,
                  consumerHeaderExtensions: data.rtpCapabilities?.headerExtensions?.map((h: any) => h.uri) || []
                };
                logger.warn(JSON.stringify(fingerprintPayload));
              }
            }
          }

          if (failReason) {
            const errPayload = {
              event: "sfu_consume_failed",
              errorCode: failReason === "RTP_CAPABILITIES_MISMATCH" ? preciseReason : failReason,
              reason: failReason,
              roomId: roomId,
              participantId: userId,
              producerId: data.producerId
            };
            logger.warn(JSON.stringify(errPayload));
            client.ws.send(JSON.stringify({
              type: 'consume_failed',
              requestId: data.requestId,
              errorCode: failReason === "RTP_CAPABILITIES_MISMATCH" ? preciseReason : failReason,
              producerId: data.producerId,
              producerKind: targetProducer?.kind || "unknown",
              producerSource: targetProducer?.appData?.source || "unknown",
              reason: failReason === "RTP_CAPABILITIES_MISMATCH" ? preciseReason : failReason
            }));
            return;
          }

          const consumerParams = await mediaController.createConsumer(
            data.transportId,
            data.producerId,
            data.rtpCapabilities,
            roomId
          );
          // Track which client owns this consumer and its logical stream key for bounded PLI enforcement
          consumerOwners.set(consumerParams.id, client);
          registerConsumerKeyframeStream(
            consumerParams.id,
            targetProducer?.participantId || targetProducer?.userId || data.producerId,
            targetProducer?.appData?.source || targetProducer?.kind || 'camera'
          );
          const producerPaused = typeof targetProducer?.paused === 'boolean' ? targetProducer.paused : undefined;
          client.ws.send(JSON.stringify({
            type: 'consumed',
            requestId: data.requestId,
            ...consumerParams,
            ...(typeof producerPaused === 'boolean' ? { producerPaused } : {}),
          }));
        } catch (e: any) {
          logger.warn(`Consume failed for producer ${data.producerId}:`, e);
          client.ws.send(JSON.stringify({
            type: 'consume_failed',
            requestId: data.requestId,
            errorCode: 'SFU_CONSUME_ERROR',
            producerId: data.producerId,
            reason: e.message || 'Internal consume error'
          }));
        }
        break;
      }

      case 'screen_share': {
        // Unknown legacy message type handling
        client.ws.send(JSON.stringify({
          type: 'error',
          errorCode: 'LEGACY_SCREEN_SHARE_UNSUPPORTED',
          message: 'Use produce with source=screen instead'
        }));
        break;
      }

      case 'reset_webrtc_state': {
        logger.info(`User ${userId} requested WebRTC state reset (IP change detected)`);
        const transportsToClose = [...client.transports];
        client.transports = [];
        for (const tid of transportsToClose) {
          try { await mediaController.closeTransport(tid, roomId); } catch (_) {}
        }
        
        // Clean up consumer owners to prevent invalid ownership spam on reconnect
        for (const [consumerId, owner] of consumerOwners.entries()) {
          if (owner === client) {
            consumerOwners.delete(consumerId);
            markConsumerRecentlyClosed(consumerId);
            unregisterConsumerKeyframeStream(consumerId);
          }
        }
        
        const oldProducers = await getRoomProducers(roomId);
        for (const p of oldProducers) {
          if (p.participantId === client.participantId || p.userId === userId) {
            try { await mediaController.closeProducer(p.producerId, roomId); } catch (_) {}
            broadcastToRoom(roomId, { type: 'producer_closed', producerId: p.producerId, appData: p.appData }, client.participantId);
          }
        }
        await removeRoomProducersByPredicate(roomId, (p: any) => p.participantId === client.participantId || p.userId === userId);
        if (data.type === 'reset_webrtc_state' && client.ws.readyState === WebSocket.OPEN) {
          client.ws.send(JSON.stringify({ type: 'webrtc_state_reset', requestId: data.requestId }));
        }
        break;
      }

      case 'refresh_turn_credentials':
      case 'refreshTurnCredentials': {
        const roomClients = rooms.get(roomId);
        const isMemberOfActiveRoom = roomClients ? (roomClients.has(client.participantId) || Array.from(roomClients.values()).includes(client)) : false;
        if (client.status !== 'active' || !isMemberOfActiveRoom) {
          logger.warn(`[TURN_AUTH] Rejected TURN credential refresh for non-active participant ${userId} (status=${client.status}, inRoom=${isMemberOfActiveRoom})`);
          client.ws.send(JSON.stringify({
            type: 'turn_credentials_error',
            errorCode: 'PARTICIPANT_NOT_ACTIVE',
            message: 'Unauthorized: participant is not active in the meeting.',
            requestId: data.requestId,
          }));
          break;
        }

        const identityKey = getParticipantIdentityKey(client.userId);
        if (client.meetingInstanceId) {
          const [adm, lease] = await Promise.all([
            getMeetingAdmission(client.meetingInstanceId, identityKey).catch(() => null),
            getSessionLease(client.meetingInstanceId, identityKey).catch(() => null),
          ]);
          if (adm && adm.status !== 'ACTIVE') {
            logger.warn(`[TURN_AUTH] Rejected TURN credential refresh for participant ${userId}: admission status=${adm.status}`);
            client.ws.send(JSON.stringify({
              type: 'turn_credentials_error',
              errorCode: 'SESSION_NOT_AUTHORIZED',
              message: 'Unauthorized: meeting admission is no longer active.',
              requestId: data.requestId,
            }));
            break;
          }
          if (lease && client.sessionGeneration && lease.sessionGeneration > client.sessionGeneration) {
            logger.warn(`[TURN_AUTH] Rejected TURN credential refresh for superseded session (user=${userId}, clientGen=${client.sessionGeneration}, activeGen=${lease.sessionGeneration})`);
            client.ws.send(JSON.stringify({
              type: 'turn_credentials_error',
              errorCode: 'STALE_SESSION_GENERATION',
              message: 'Unauthorized: session has been superseded by a newer connection.',
              requestId: data.requestId,
            }));
            break;
          }
        }

        const rateLimit = await checkTurnRefreshRateLimit(redis, roomId, identityKey);
        if (!rateLimit.allowed) {
          logger.warn(`[TURN_AUTH] Throttled TURN credential refresh for participant ${userId} in room ${roomId} (count=${rateLimit.count}, retryAfterMs=${rateLimit.retryAfterMs})`);
          client.ws.send(JSON.stringify({
            type: 'turn_credentials_error',
            errorCode: 'RATE_LIMITED',
            retryAfterMs: rateLimit.retryAfterMs,
            message: 'Too many TURN credential refresh requests. Please try again later.',
            requestId: data.requestId,
          }));
          break;
        }

        try {
          const turnBundle = generateTurnCredentials(client.userId);
          logger.info(JSON.stringify({
            event: 'turn_credentials_refreshed',
            roomId,
            participantId: client.participantId,
            ttlSeconds: turnBundle.ttlSeconds,
            issuedAt: turnBundle.issuedAt,
            expiresAt: turnBundle.expiresAt,
            refreshAt: turnBundle.refreshAt,
          }));
          client.ws.send(JSON.stringify({
            type: 'turn_credentials_refreshed',
            requestId: data.requestId,
            iceServers: turnBundle.iceServers,
            ttlSeconds: turnBundle.ttlSeconds,
            issuedAt: turnBundle.issuedAt,
            expiresAt: turnBundle.expiresAt,
            refreshAfterSeconds: turnBundle.refreshAfterSeconds,
            refreshAt: turnBundle.refreshAt,
          }));
        } catch (err: any) {
          logger.error(`[TURN_AUTH] Failed to generate TURN credentials for participant ${userId}: ${err?.message || 'Unknown error'}`);
          client.ws.send(JSON.stringify({
            type: 'turn_credentials_error',
            errorCode: 'TURN_CREDENTIAL_GENERATION_FAILED',
            message: 'Failed to issue TURN credentials.',
            requestId: data.requestId,
          }));
        }
        break;
      }

      case 'restart_ice': {
        const { transportId } = data;
        if (client.status !== 'active') {
          logger.warn(`[MEDIA_AUTH] User ${userId} attempted restart_ice while status=${client.status}`);
          client.ws.send(JSON.stringify({
            type: 'error',
            errorCode: 'PARTICIPANT_NOT_ACTIVE',
            message: 'Unauthorized: participant is not active.',
            requestId: data.requestId
          }));
          break;
        }
        if (client.transports.length > 0 && !client.transports.includes(transportId)) {
          logger.warn(`[MEDIA_AUTH] User ${userId} attempted restart_ice on unowned transport ${transportId}`);
          client.ws.send(JSON.stringify({
            type: 'error',
            errorCode: 'INVALID_TRANSPORT_OWNERSHIP',
            message: 'Unauthorized transport restart.',
            requestId: data.requestId
          }));
          break;
        }
        try {
          logger.info(`User ${userId} requesting ICE Restart for transport ${transportId}`);
          const iceParameters = await mediaController.restartIce(transportId, roomId);
          const turnBundle = generateTurnCredentials(client.userId);
          const turnCredentialsMeta = {
            ttlSeconds: turnBundle.ttlSeconds,
            issuedAt: turnBundle.issuedAt,
            expiresAt: turnBundle.expiresAt,
            refreshAfterSeconds: turnBundle.refreshAfterSeconds,
            refreshAt: turnBundle.refreshAt,
          };
          client.ws.send(JSON.stringify({
            type: 'ice_restarted',
            transportId,
            iceParameters,
            iceServers: turnBundle.iceServers,
            turnCredentials: turnCredentialsMeta,
            requestId: data.requestId
          }));
        } catch (error) {
          logger.error(`Failed to restart ICE for transport ${transportId}: ${error}`);
          client.ws.send(JSON.stringify({
            type: 'error',
            message: 'Failed to restart ICE',
            requestId: data.requestId
          }));
        }
        break;
      }

      case 'stop_producer': {
        // Client is explicitly closing a producer (e.g. stopped screen sharing)
        const rp0 = await getRoomProducers(roomId);
        const ownedProducer = rp0?.find(p => p.producerId === data.producerId && p.userId === userId);
        if (!ownedProducer) {
          logger.warn(`User ${userId} tried to stop a producer they don't own: ${data.producerId}`);
          return;
        }

        const { producerId: pidToStop, appData: stopAppData } = data;
        const source = (stopAppData || {}).source || 'unknown';

        // Remove from room tracking
        await redis.hdel(`room:${roomId}:producers`, pidToStop);
        if (true) {
          // Close the Mediasoup producer — this triggers producerclose on all consumers
          mediaController.closeProducer(pidToStop, roomId);

          if (clientEventId) emitActionAck(client, clientEventId, 'stop_producer', crypto.randomUUID(), 'accepted');

          // Broadcast a state update to all peers
          if (source === 'screen') {
            const ssEventId = crypto.randomUUID();
            broadcastToRoom(roomId, { 
              type: 'screen_share_stopped',
              actionType: 'screen_share_stopped',
              clientEventId,
              serverEventId: ssEventId,
              roomId,
              userId,
              senderParticipantId: userId,
              producerId: pidToStop,
              broadcastAt: new Date().toISOString()
            }, client.participantId);
          } else {
            // Send producer_closed event to everyone else
            broadcastToRoom(roomId, { type: 'producer_closed', producerId: pidToStop }, client.participantId);
          };
        }
        break;
      }

      case 'resume': {
        if (!data.consumerId) {
          client.ws.send(JSON.stringify({ type: 'error', requestId: data.requestId, errorCode: 'MISSING_PARAM', message: 'consumerId required' }));
          return;
        }
        if (consumerOwners.get(data.consumerId) !== client) {
          if (isRecentlyClosedConsumer(data.consumerId)) {
            logger.debug(`[OWNERSHIP] Ignoring resume for recently closed consumer ${data.consumerId} (user ${userId})`);
          } else {
            logger.warn(`User ${userId} tried to resume a consumer they don't own`);
          }
          client.ws.send(JSON.stringify({ type: 'error', requestId: data.requestId, errorCode: 'INVALID_OWNERSHIP', message: 'Not consumer owner' }));
          return;
        }
        try {
          const outcome = await mediaController.resumeConsumer(data.consumerId, roomId);
          if (!outcome || outcome.success === false) {
            client.ws.send(JSON.stringify({
              type: 'resume_failed',
              requestId: data.requestId,
              consumerId: data.consumerId,
              errorCode: 'RESUME_FAILED',
              reason: outcome?.reason || 'SFU_RESUME_FAILED'
            }));
            return;
          }
          client.ws.send(JSON.stringify({ type: 'resumed', requestId: data.requestId, consumerId: data.consumerId }));
        } catch (err: any) {
          client.ws.send(JSON.stringify({
            type: 'resume_failed',
            requestId: data.requestId,
            consumerId: data.consumerId,
            errorCode: 'RESUME_FAILED',
            reason: err.message || 'INTERNAL_ERROR'
          }));
        }
        break;
      }

      case 'pause_consumer': {
        if (!data.consumerId) {
          client.ws.send(JSON.stringify({ type: 'error', requestId: data.requestId, errorCode: 'MISSING_PARAM', message: 'consumerId required' }));
          return;
        }
        if (consumerOwners.get(data.consumerId) !== client) {
          if (isRecentlyClosedConsumer(data.consumerId)) {
            logger.debug(`[OWNERSHIP] Ignoring pause_consumer for recently closed consumer ${data.consumerId} (user ${userId})`);
          } else {
            logger.warn(`User ${userId} tried to pause a consumer they don't own (${data.consumerId})`);
          }
          client.ws.send(JSON.stringify({ type: 'error', requestId: data.requestId, errorCode: 'INVALID_OWNERSHIP', message: 'Not consumer owner' }));
          return;
        }
        await mediaController.pauseConsumer(data.consumerId, roomId);
        client.ws.send(JSON.stringify({ type: 'consumer_paused', requestId: data.requestId, consumerId: data.consumerId }));
        break;
      }

      case 'set_consumer_adaptation': {
        if (client.preempted) {
          logger.info(`[ADAPTATION] Ignoring delayed adaptation batch from preempted socket for participant ${client.participantId}`);
          break;
        }
        const { adaptationEpoch, changes } = data;
        // Scope adaptation epoch by active connectionId so reconnects start clean while still
        // rejecting out-of-order/stale batches within the active connection (HF003.1 Amendment 3).
        const epochKey = client.connectionId
          ? `${client.participantId}:${client.connectionId}`
          : client.participantId;
        const lastEpoch = clientAdaptationEpochs.get(epochKey) || 0;
        
        if (typeof adaptationEpoch === 'number' && adaptationEpoch < lastEpoch) {
          logger.info(`[ADAPTATION] Discarding stale adaptation batch (epoch ${adaptationEpoch} < last ${lastEpoch}) for participant ${client.participantId}`);
          break;
        }
        if (typeof adaptationEpoch === 'number') {
          clientAdaptationEpochs.set(epochKey, adaptationEpoch);
        }

        if (Array.isArray(changes)) {
          for (const change of changes) {
            const { consumerId, spatialLayer, temporalLayer, priority, pausedByNetwork } = change;
            if (!consumerId || consumerOwners.get(consumerId) !== client) {
              if (isRecentlyClosedConsumer(consumerId)) {
                logger.debug(`[ADAPTATION] Ignoring adaptation for recently closed consumer ${consumerId} (participant ${client.participantId})`);
              } else {
                logger.warn(`[ADAPTATION] Participant ${client.participantId} tried to adapt unowned consumer ${consumerId}`);
              }
              continue;
            }

            try {
              if (typeof pausedByNetwork === 'boolean') {
                if (pausedByNetwork) {
                  await mediaController.pauseConsumer(consumerId, roomId);
                } else {
                  await mediaController.resumeConsumer(consumerId, roomId);
                }
              }

              if (typeof spatialLayer === 'number' || typeof priority === 'number') {
                await mediaController.setConsumerPreferredLayersAndPriority(
                  consumerId,
                  spatialLayer,
                  temporalLayer,
                  priority,
                  roomId
                );
              }
            } catch (err) {
              logger.warn(`[ADAPTATION] Failed to apply adaptation to consumer ${consumerId}:`, err);
            }
          }
        }

        client.ws.send(JSON.stringify({
          type: 'consumer_adaptation_ack',
          adaptationEpoch
        }));
        break;
      }

      case 'request_video_keyframe':
      case 'request_screen_keyframe': {
        if (data.consumerId) {
          const cid = String(data.consumerId);
          if (consumerOwners.get(cid) !== client) {
            if (isRecentlyClosedConsumer(cid)) {
              logger.debug(`[PLI] Ignoring ${data.type} for recently closed consumer ${cid} (user ${userId})`);
            } else {
              logger.warn(`[PLI] User ${userId} ignored ${data.type} for unowned or stale consumer ${cid}`);
            }
            break;
          }
          const requesterKey = getParticipantIdentityKey(client.userId) || client.participantId;
          const fallbackSource = data.type === 'request_screen_keyframe' ? 'screen' : 'camera';
          const slot = acquireKeyframeSlot({
            roomId,
            requesterKey,
            consumerId: cid,
            fallbackSource,
          });
          if (slot.allowed && typeof slot.recordedTimestamp === 'number') {
            let transmitted = false;
            try {
              const res = await mediaController.requestConsumerKeyFrame(cid, roomId);
              transmitted = res !== false;
              if (transmitted) {
                logger.info(`Requesting keyframe (${data.type}) for consumer ${cid} (stream=${slot.streamKey}) by user ${userId}`);
              }
            } catch (err) {
              logger.warn(`[PLI] Failed keyframe request (${data.type}) for consumer ${cid}:`, err);
              transmitted = false;
            } finally {
              finalizeKeyframeSlot({
                roomId,
                rateLimitKey: slot.rateLimitKey,
                recordedTimestamp: slot.recordedTimestamp,
                transmitted,
              });
            }
          }
        }
        break;
      }

      case 'getProducers': {
        const producers = await getRoomProducers(roomId);
        // Exclude own producers
        const activeParts = await getActiveRoomParticipants(roomId);
        const activePidSet = new Set(activeParts.map(ap => ap.participantId));
        const activeUidSet = new Set(activeParts.map(ap => ap.userId));
        const othersProducers = producers.filter((p: any) => p.participantId !== client.participantId && (activePidSet.has(p.participantId) || activeUidSet.has(p.userId)));
        // Include appData so late joiners know which producers are screen share vs camera
        const myProducerIds = producers
          .filter((p: any) => p.participantId === client.participantId || (!!client.userId && p.userId === client.userId))
          .map((p: any) => p.producerId);
        const inRoom = client.status === 'active'
          ? (activePidSet.has(client.participantId) || (!!client.userId && activeUidSet.has(client.userId)))
          : false;
        client.ws.send(JSON.stringify({ type: 'producersList', producers: othersProducers, myProducerIds, inRoom }));
        break;
      }

      case 'ping': {
        const roomClients = rooms.get(roomId);
        const isInLocalRoom = Boolean(roomClients && roomClients.get(client.participantId) === client);
        let inRoom = client.status === 'active' && isInLocalRoom;
        if (inRoom) {
          try {
            inRoom = typeof (redis as any).hexists === 'function'
              ? Boolean(await (redis as any).hexists(`room:${roomId}:participants`, client.participantId))
              : Boolean(await redis.hget(`room:${roomId}:participants`, client.participantId));
          } catch {
            inRoom = isInLocalRoom;
          }
        }
        client.ws.send(JSON.stringify({
          type: 'pong',
          timestamp: data.timestamp ?? Date.now(),
          inRoom,
          status: client.status
        }));
        break;
      }

      case 'group_photo_start': {
        if (['host', 'co-host', 'admin'].includes(client.role)) {
          const sessionId = data.sessionId || crypto.randomUUID();
          const countdownSec = typeof data.countdownSec === 'number' ? Math.max(1, Math.min(10, data.countdownSec)) : 3;
          const templateId = data.templateId || 'auditorium';
          const posePrompt = typeof data.posePrompt === 'string' ? data.posePrompt : 'smile';
          broadcastToRoom(roomId, {
            type: 'group_photo_countdown',
            sessionId,
            initiatedBy: client.participantId,
            initiatedByUserId: client.userId,
            initiatedByName: client.name,
            countdownSec,
            templateId,
            posePrompt,
            timestamp: Date.now()
          });
        }
        break;
      }

      case 'group_photo_frame': {
        if (data.sessionId) {
          broadcastToRoom(roomId, {
            type: 'group_photo_frame',
            sessionId: data.sessionId,
            participantId: client.participantId,
            userId: client.userId,
            name: client.name || 'Participant',
            role: client.role,
            frameDataUrl: typeof data.frameDataUrl === 'string' ? data.frameDataUrl : null,
            hasCamera: !!data.hasCamera,
            timestamp: Date.now()
          });
        }
        break;
      }

      case 'group_photo_share': {
        if (['host', 'co-host', 'admin'].includes(client.role) && typeof data.photoDataUrl === 'string') {
          broadcastToRoom(roomId, {
            type: 'group_photo_result',
            sessionId: data.sessionId || crypto.randomUUID(),
            photoDataUrl: data.photoDataUrl,
            templateId: data.templateId || 'auditorium',
            title: data.title || client.roomSlug,
            sharedBy: client.name,
            timestamp: Date.now()
          });
        }
        break;
      }

      case 'webrtc_client_stats':
        logger.info(`[ClientStats] Room ${roomId} | User ${client.userId}: RTT=${data.roundTripTime || 0}ms, Jitter=${data.jitter || 0}, Loss=${data.packetsLost || 0}`);
        break;

      default:
        logger.warn(`Unknown message type: ${data.type}`);
    }
  }

}
