/**
 * Server-side bounded PLI keyframe rate limiter & stream correlation registry (KE-V06-MEDIA-REQ-002 / HF002.4).
 *
 * Enforces:
 * - Minimum 5,000ms inter-PLI cooldown per requester + logical remote video stream.
 * - Maximum 3 PLI requests per 60,000ms sliding window per requester + logical remote video stream.
 * - Persistence across WebSocket reconnections (keyed by room + requester identity, not ephemeral socket object).
 * - Persistence across transport/consumer replacements (`republishMedia()`, producer recreation) by binding each
 *   consumerId to its logical remote stream (`producerOwnerKey:source`).
 * - 1:1 correlation with actual SFU PLI transmissions by rolling back tentative slots if the SFU reports that
 *   no PLI was transmitted (e.g. consumer or producer paused/closed).
 */

export const KEYFRAME_COOLDOWN_MS = 5000;
export const KEYFRAME_WINDOW_MS = 60000;
export const KEYFRAME_MAX_PER_WINDOW = 3;

const consumerStreamKeys = new Map<string, string>();
const roomKeyframeHistory = new Map<string, Map<string, number[]>>();
const inFlightKeyframeKeys = new Set<string>();

export function registerConsumerKeyframeStream(
  consumerId: string,
  producerOwnerKey: string,
  source: string = 'camera'
): void {
  if (!consumerId) return;
  const normalizedOwner = String(producerOwnerKey || consumerId).trim() || consumerId;
  const normalizedSource = String(source || 'camera').trim() || 'camera';
  consumerStreamKeys.set(consumerId, `${normalizedOwner}:${normalizedSource}`);
}

export function unregisterConsumerKeyframeStream(consumerId: string): void {
  if (!consumerId) return;
  consumerStreamKeys.delete(consumerId);
}

export function getConsumerKeyframeStreamKey(consumerId: string, fallbackSource: string = 'camera'): string {
  return consumerStreamKeys.get(consumerId) || `${consumerId}:${fallbackSource}`;
}

export function clearRoomKeyframeRateLimits(roomId: string): void {
  if (!roomId) return;
  roomKeyframeHistory.delete(roomId);
  const prefix = `${roomId}:`;
  for (const key of Array.from(inFlightKeyframeKeys)) {
    if (key.startsWith(prefix)) {
      inFlightKeyframeKeys.delete(key);
    }
  }
}

export function resetAllKeyframeRateLimitsForTests(): void {
  consumerStreamKeys.clear();
  roomKeyframeHistory.clear();
  inFlightKeyframeKeys.clear();
}

export interface AcquireKeyframeSlotParams {
  roomId: string;
  requesterKey: string;
  consumerId: string;
  fallbackSource?: string;
  nowMs?: number;
}

export interface AcquireKeyframeSlotResult {
  allowed: boolean;
  rateLimitKey: string;
  streamKey: string;
  recordedTimestamp?: number;
  reason?: 'COOLDOWN' | 'WINDOW_CAP' | 'IN_FLIGHT';
}

export function acquireKeyframeSlot(params: AcquireKeyframeSlotParams): AcquireKeyframeSlotResult {
  const now = typeof params.nowMs === 'number' ? params.nowMs : Date.now();
  const fallbackSource = params.fallbackSource || 'camera';
  const streamKey = getConsumerKeyframeStreamKey(params.consumerId, fallbackSource);
  const requester = String(params.requesterKey || 'unknown');
  const rateLimitKey = `${params.roomId}:${requester}:${streamKey}`;

  if (inFlightKeyframeKeys.has(rateLimitKey)) {
    return { allowed: false, rateLimitKey, streamKey, reason: 'IN_FLIGHT' };
  }

  let roomMap = roomKeyframeHistory.get(params.roomId);
  if (!roomMap) {
    roomMap = new Map<string, number[]>();
    roomKeyframeHistory.set(params.roomId, roomMap);
  }

  const recent = (roomMap.get(rateLimitKey) ?? []).filter((ts) => now - ts < KEYFRAME_WINDOW_MS);
  const lastAt = recent.length > 0 ? recent[recent.length - 1] : -Infinity;

  if (now - lastAt < KEYFRAME_COOLDOWN_MS) {
    if (recent.length > 0) {
      roomMap.set(rateLimitKey, recent);
    } else {
      roomMap.delete(rateLimitKey);
    }
    return { allowed: false, rateLimitKey, streamKey, reason: 'COOLDOWN' };
  }

  if (recent.length >= KEYFRAME_MAX_PER_WINDOW) {
    roomMap.set(rateLimitKey, recent);
    return { allowed: false, rateLimitKey, streamKey, reason: 'WINDOW_CAP' };
  }

  recent.push(now);
  roomMap.set(rateLimitKey, recent);
  inFlightKeyframeKeys.add(rateLimitKey);
  return {
    allowed: true,
    rateLimitKey,
    streamKey,
    recordedTimestamp: now,
  };
}

export function finalizeKeyframeSlot(params: {
  roomId: string;
  rateLimitKey: string;
  recordedTimestamp: number;
  transmitted: boolean;
}): void {
  inFlightKeyframeKeys.delete(params.rateLimitKey);
  if (params.transmitted) return;

  const roomMap = roomKeyframeHistory.get(params.roomId);
  if (!roomMap) return;
  const existing = roomMap.get(params.rateLimitKey);
  if (!existing) return;

  const idx = existing.lastIndexOf(params.recordedTimestamp);
  if (idx !== -1) {
    existing.splice(idx, 1);
  }
  if (existing.length > 0) {
    roomMap.set(params.rateLimitKey, existing);
  } else {
    roomMap.delete(params.rateLimitKey);
  }
}
