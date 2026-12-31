import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/media/transcriber', () => ({
  startTranscription: vi.fn(),
  pauseTranscription: vi.fn(),
  stopTranscription: vi.fn(),
  updateUserSpokenLanguage: vi.fn(),
}));

import {
  KEYFRAME_COOLDOWN_MS,
  KEYFRAME_WINDOW_MS,
  KEYFRAME_MAX_PER_WINDOW,
  registerConsumerKeyframeStream,
  unregisterConsumerKeyframeStream,
  clearRoomKeyframeRateLimits,
  resetAllKeyframeRateLimitsForTests,
  acquireKeyframeSlot,
  finalizeKeyframeSlot,
} from '../../src/helpers/keyframeRateLimiter';
import { requestConsumerKeyFrame, consumers, producers } from '../../src/media/sfu';

describe('HOTFIX-002 Server Bounded PLI Rate Limiter & SFU PLI Correlation (KE-V06-MEDIA-REQ-002 / HF002.4)', () => {
  beforeEach(() => {
    resetAllKeyframeRateLimitsForTests();
  });

  afterEach(() => {
    resetAllKeyframeRateLimitsForTests();
    consumers.delete('sfu-cons-vid-active');
    consumers.delete('sfu-cons-vid-paused');
    consumers.delete('sfu-cons-vid-closed');
    consumers.delete('sfu-cons-aud-1');
    producers.delete('sfu-prod-vid-1');
    vi.restoreAllMocks();
  });

  it('enforces a strict 5,000ms cooldown (rejecting 3,000ms) and 3-PLI cap per 60,000ms window', () => {
    expect(KEYFRAME_COOLDOWN_MS).toBe(5000);
    expect(KEYFRAME_WINDOW_MS).toBe(60000);
    expect(KEYFRAME_MAX_PER_WINDOW).toBe(3);

    registerConsumerKeyframeStream('cons-1', 'sender-A', 'camera');

    // 1st request at t=1000 -> ALLOWED
    const s1 = acquireKeyframeSlot({ roomId: 'room-1', requesterKey: 'viewer-B', consumerId: 'cons-1', nowMs: 1000 });
    expect(s1.allowed).toBe(true);
    finalizeKeyframeSlot({ roomId: 'room-1', rateLimitKey: s1.rateLimitKey, recordedTimestamp: s1.recordedTimestamp!, transmitted: true });

    // At t=4200 (+3.2s, which previously bypassed the old 3000ms server constant) -> BLOCKED by 5s cooldown
    const sEarly = acquireKeyframeSlot({ roomId: 'room-1', requesterKey: 'viewer-B', consumerId: 'cons-1', nowMs: 4200 });
    expect(sEarly.allowed).toBe(false);
    expect(sEarly.reason).toBe('COOLDOWN');

    // 2nd request at t=6000 (+5.0s) -> ALLOWED
    const s2 = acquireKeyframeSlot({ roomId: 'room-1', requesterKey: 'viewer-B', consumerId: 'cons-1', nowMs: 6000 });
    expect(s2.allowed).toBe(true);
    finalizeKeyframeSlot({ roomId: 'room-1', rateLimitKey: s2.rateLimitKey, recordedTimestamp: s2.recordedTimestamp!, transmitted: true });

    // 3rd request at t=11500 (+5.5s) -> ALLOWED
    const s3 = acquireKeyframeSlot({ roomId: 'room-1', requesterKey: 'viewer-B', consumerId: 'cons-1', nowMs: 11500 });
    expect(s3.allowed).toBe(true);
    finalizeKeyframeSlot({ roomId: 'room-1', rateLimitKey: s3.rateLimitKey, recordedTimestamp: s3.recordedTimestamp!, transmitted: true });

    // 4th request at t=20000 (+8.5s, still inside 60s sliding window) -> BLOCKED by 3-PLI window cap
    const s4 = acquireKeyframeSlot({ roomId: 'room-1', requesterKey: 'viewer-B', consumerId: 'cons-1', nowMs: 20000 });
    expect(s4.allowed).toBe(false);
    expect(s4.reason).toBe('WINDOW_CAP');

    // Once t=61001 rolls past the 1st request (1000 + 60000), 1 new slot opens
    const s5 = acquireKeyframeSlot({ roomId: 'room-1', requesterKey: 'viewer-B', consumerId: 'cons-1', nowMs: 61001 });
    expect(s5.allowed).toBe(true);
    finalizeKeyframeSlot({ roomId: 'room-1', rateLimitKey: s5.rateLimitKey, recordedTimestamp: s5.recordedTimestamp!, transmitted: true });
  });

  it('persists the 5s cooldown and 3-PLI cap across WebSocket reconnects and consumer replacements', () => {
    // Initial consumer cons-old for sender-A camera
    registerConsumerKeyframeStream('cons-old', 'sender-A', 'camera');

    const s1 = acquireKeyframeSlot({ roomId: 'room-1', requesterKey: 'user:viewer-B', consumerId: 'cons-old', nowMs: 10_000 });
    expect(s1.allowed).toBe(true);
    finalizeKeyframeSlot({ roomId: 'room-1', rateLimitKey: s1.rateLimitKey, recordedTimestamp: s1.recordedTimestamp!, transmitted: true });

    const s2 = acquireKeyframeSlot({ roomId: 'room-1', requesterKey: 'user:viewer-B', consumerId: 'cons-old', nowMs: 16_000 });
    expect(s2.allowed).toBe(true);
    finalizeKeyframeSlot({ roomId: 'room-1', rateLimitKey: s2.rateLimitKey, recordedTimestamp: s2.recordedTimestamp!, transmitted: true });

    // Simulate WebSocket reconnect + republishMedia(): cons-old is closed and replaced by cons-new for same sender-A camera
    unregisterConsumerKeyframeStream('cons-old');
    registerConsumerKeyframeStream('cons-new', 'sender-A', 'camera');

    // Request 2s after s2 on brand-new consumerId cons-new must STILL hit 5s cooldown
    const sCooldownAfterReplace = acquireKeyframeSlot({
      roomId: 'room-1',
      requesterKey: 'user:viewer-B',
      consumerId: 'cons-new',
      nowMs: 18_000,
    });
    expect(sCooldownAfterReplace.allowed).toBe(false);
    expect(sCooldownAfterReplace.reason).toBe('COOLDOWN');

    // Request at t=22_000 uses the 3rd (final) slot of the 60s window
    const s3 = acquireKeyframeSlot({
      roomId: 'room-1',
      requesterKey: 'user:viewer-B',
      consumerId: 'cons-new',
      nowMs: 22_000,
    });
    expect(s3.allowed).toBe(true);
    finalizeKeyframeSlot({ roomId: 'room-1', rateLimitKey: s3.rateLimitKey, recordedTimestamp: s3.recordedTimestamp!, transmitted: true });

    // Request at t=30_000 on cons-new is blocked because 2 (cons-old) + 1 (cons-new) = 3 PLIs in 60s window
    const s4 = acquireKeyframeSlot({
      roomId: 'room-1',
      requesterKey: 'user:viewer-B',
      consumerId: 'cons-new',
      nowMs: 30_000,
    });
    expect(s4.allowed).toBe(false);
    expect(s4.reason).toBe('WINDOW_CAP');

    // Room cleanup clears state for subsequent meeting instances
    clearRoomKeyframeRateLimits('room-1');
    const afterRoomClose = acquireKeyframeSlot({
      roomId: 'room-1',
      requesterKey: 'user:viewer-B',
      consumerId: 'cons-new',
      nowMs: 31_000,
    });
    expect(afterRoomClose.allowed).toBe(true);
    finalizeKeyframeSlot({
      roomId: 'room-1',
      rateLimitKey: afterRoomClose.rateLimitKey,
      recordedTimestamp: afterRoomClose.recordedTimestamp!,
      transmitted: true,
    });
  });

  it('blocks concurrent in-flight bursts and rolls back un-transmitted slots for 1:1 SFU PLI correlation', async () => {
    registerConsumerKeyframeStream('cons-race', 'sender-A', 'camera');

    const inFlight1 = acquireKeyframeSlot({ roomId: 'room-2', requesterKey: 'viewer-1', consumerId: 'cons-race', nowMs: 5000 });
    expect(inFlight1.allowed).toBe(true);

    // Parallel WS frame arriving before SFU RPC resolves is blocked immediately
    const inFlight2 = acquireKeyframeSlot({ roomId: 'room-2', requesterKey: 'viewer-1', consumerId: 'cons-race', nowMs: 5001 });
    expect(inFlight2.allowed).toBe(false);
    expect(inFlight2.reason).toBe('IN_FLIGHT');

    // If SFU reports transmitted=false (e.g. consumer paused), slot is rolled back
    finalizeKeyframeSlot({
      roomId: 'room-2',
      rateLimitKey: inFlight1.rateLimitKey,
      recordedTimestamp: inFlight1.recordedTimestamp!,
      transmitted: false,
    });

    const retryAfterUnpause = acquireKeyframeSlot({ roomId: 'room-2', requesterKey: 'viewer-1', consumerId: 'cons-race', nowMs: 5500 });
    expect(retryAfterUnpause.allowed).toBe(true);
    finalizeKeyframeSlot({
      roomId: 'room-2',
      rateLimitKey: retryAfterUnpause.rateLimitKey,
      recordedTimestamp: retryAfterUnpause.recordedTimestamp!,
      transmitted: true,
    });
  });

  it('transmits SFU PLI only on active unpaused video consumers with an open unpaused producer', async () => {
    const reqKfActive = vi.fn().mockResolvedValue(undefined);
    const reqKfPaused = vi.fn().mockResolvedValue(undefined);

    producers.set('sfu-prod-vid-1', {
      id: 'sfu-prod-vid-1',
      kind: 'video',
      closed: false,
      paused: false,
    } as any);

    consumers.set('sfu-cons-vid-active', {
      id: 'sfu-cons-vid-active',
      producerId: 'sfu-prod-vid-1',
      kind: 'video',
      closed: false,
      paused: false,
      requestKeyFrame: reqKfActive,
    } as any);

    consumers.set('sfu-cons-vid-paused', {
      id: 'sfu-cons-vid-paused',
      producerId: 'sfu-prod-vid-1',
      kind: 'video',
      closed: false,
      paused: true,
      requestKeyFrame: reqKfPaused,
    } as any);

    consumers.set('sfu-cons-vid-closed', {
      id: 'sfu-cons-vid-closed',
      producerId: 'sfu-prod-vid-1',
      kind: 'video',
      closed: true,
      paused: false,
      requestKeyFrame: vi.fn(),
    } as any);

    consumers.set('sfu-cons-aud-1', {
      id: 'sfu-cons-aud-1',
      producerId: 'sfu-prod-vid-1',
      kind: 'audio',
      closed: false,
      paused: false,
      requestKeyFrame: vi.fn(),
    } as any);

    expect(await requestConsumerKeyFrame('missing-cons')).toBe(false);
    expect(await requestConsumerKeyFrame('sfu-cons-vid-closed')).toBe(false);
    expect(await requestConsumerKeyFrame('sfu-cons-vid-paused')).toBe(false);
    expect(await requestConsumerKeyFrame('sfu-cons-aud-1')).toBe(false);
    expect(reqKfPaused).not.toHaveBeenCalled();

    expect(await requestConsumerKeyFrame('sfu-cons-vid-active')).toBe(true);
    expect(reqKfActive).toHaveBeenCalledTimes(1);

    // When producer is paused, SFU skips PLI and returns false
    (producers.get('sfu-prod-vid-1') as any).paused = true;
    expect(await requestConsumerKeyFrame('sfu-cons-vid-active')).toBe(false);
    expect(reqKfActive).toHaveBeenCalledTimes(1);
  });
});
