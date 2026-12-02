import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebRTCClient } from '../webrtc';

describe('WebRTCClient - Mobile Background Camera Graceful Pause & Auto-Recovery (Tier 3)', () => {
  const originalUserAgent = navigator.userAgent;

  beforeEach(() => {
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
      configurable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'userAgent', {
      value: originalUserAgent,
      configurable: true,
    });
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    Object.defineProperty(document, 'hidden', {
      value: false,
      configurable: true,
    });
    vi.restoreAllMocks();
  });

  it('softly pauses camera when mobile browser goes to background and re-acquires + replaceTrack on foreground return', async () => {
    const client = new WebRTCClient('room-1', 'user-1', 'Mobile User');
    client.isVirtualBackgroundEnabled = false;

    const sentMessages: any[] = [];
    (client as any).ws = {
      readyState: WebSocket.OPEN,
      send: vi.fn((payload: string) => sentMessages.push(JSON.parse(payload))),
    };

    const pausedTrack = { kind: 'video', id: 'old-cam-track', readyState: 'ended', muted: true, stop: vi.fn() } as any;
    (client as any).rawCameraStream = {
      getTracks: () => [pausedTrack],
      getVideoTracks: () => [pausedTrack],
    };

    const producer = {
      id: 'prod-cam-1',
      closed: false,
      paused: false,
      track: pausedTrack,
      pause: vi.fn(function (this: any) { this.paused = true; }),
      resume: vi.fn(function (this: any) { this.paused = false; }),
      replaceTrack: vi.fn().mockResolvedValue(undefined),
    };
    client.localVideoProducer = producer as any;

    const freshTrack = { kind: 'video', id: 'fresh-cam-track', readyState: 'live', muted: false, stop: vi.fn() } as any;
    vi.spyOn(client as any, 'acquireCameraStream').mockResolvedValue({
      getTracks: () => [freshTrack],
      getVideoTracks: () => [freshTrack],
    });

    const stateEvents: Array<{ state: string; trackId?: string }> = [];
    client.onCameraBackgroundStateChange = (state, track) => {
      stateEvents.push({ state, trackId: track?.id });
    };

    // 1. Mobile browser backgrounded -> pauses producer & broadcasts camera_state=false
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    (client as any).handleVisibilityChange();

    expect(producer.pause).toHaveBeenCalledTimes(1);
    expect(sentMessages.some((m) => m.type === 'camera_state' && m.isCameraOn === false)).toBe(true);
    expect(stateEvents).toEqual([{ state: 'paused', trackId: undefined }]);

    // 2. Mobile browser returns to foreground with OS-revoked track -> re-acquires & replaces track
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    (client as any).handleVisibilityChange();

    await new Promise((r) => setTimeout(r, 20));

    expect(producer.replaceTrack).toHaveBeenCalledWith({ track: freshTrack });
    expect(producer.resume).toHaveBeenCalledTimes(1);
    expect(sentMessages.some((m) => m.type === 'camera_state' && m.isCameraOn === true)).toBe(true);
    expect(stateEvents).toEqual([
      { state: 'paused', trackId: undefined },
      { state: 'recovered', trackId: 'fresh-cam-track' },
    ]);
  });
});
