import React from 'react';
import { render, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebRTCClient } from '@/lib/webrtc';
import { useVideoHealth } from '@/hooks/useVideoHealth';
import { AudioRenderer } from '@/lib/meeting-context';

function VideoHealthHarness({
  videoEl,
  track,
  onRecover,
}: {
  videoEl: HTMLVideoElement;
  track: MediaStreamTrack;
  onRecover: () => void;
}) {
  const ref = React.useRef<HTMLVideoElement | null>(videoEl);
  ref.current = videoEl;
  const { health, remountKey } = useVideoHealth({
    videoRef: ref,
    track,
    isVisible: true,
    onRecover,
  });
  return <div data-testid="vh" data-health={health} data-remount={remountKey} />;
}

describe('HOTFIX-002 Bounded PLI Keyframe Recovery & Combined HOTFIX-001 Interop', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('bounds request_video_keyframe signaling to at most 1 PLI per 5,000ms per consumer', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    client.consumers = new Map([
      [
        'cons-video-1',
        {
          id: 'cons-video-1',
          kind: 'video',
          paused: false,
          track: { id: 'track-video-1' },
          resume: vi.fn(),
        },
      ],
    ]);
    client.updateConsumerVisibility = vi.fn();
    client.isAudioOnlyMode = false;
    client.lastVideoKeyframeRequestAt = new Map<string, number>();
    client.videoKeyframeRequestHistory = new Map<string, number[]>();
    const sent: any[] = [];
    client.ws = {
      readyState: WebSocket.OPEN,
      send: vi.fn((msg: string) => sent.push(JSON.parse(msg))),
    };

    // Rapid repeated calls within 5s must emit only 1 PLI keyframe request
    await client.resumeRemoteVideoByTrack('track-video-1');
    await client.resumeRemoteVideoByTrack('track-video-1');
    await client.resumeRemoteVideoByTrack('track-video-1');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ type: 'request_video_keyframe', consumerId: 'cons-video-1' });

    // After 3s (< 5s cooldown), still suppressed
    vi.advanceTimersByTime(3000);
    await client.resumeRemoteVideoByTrack('track-video-1');
    expect(sent).toHaveLength(1);

    // After 5s (>= 5s cooldown), next PLI request is permitted
    vi.advanceTimersByTime(2500);
    await client.resumeRemoteVideoByTrack('track-video-1');
    expect(sent).toHaveLength(2);
  });

  it('triggers mid-call stall recovery bounded by MAX_RECOVERIES=3 without disturbing concurrent AudioRenderer playback', () => {
    const playMock = vi.fn().mockResolvedValue(undefined);
    window.HTMLMediaElement.prototype.play = playMock;
    global.MediaStream = class {
      getAudioTracks = () => [audioTrack];
      addTrack = vi.fn();
      removeTrack = vi.fn();
    } as any;

    const audioTrack = { id: 'aud-1', kind: 'audio', readyState: 'live', enabled: true, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as MediaStreamTrack;
    const videoTrack = { id: 'vid-1', kind: 'video', readyState: 'live', muted: false, enabled: true, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as MediaStreamTrack;
    const fakeVideo = {
      videoWidth: 1280,
      videoHeight: 720,
      readyState: 4,
      currentTime: 12.5,
      paused: false,
    } as unknown as HTMLVideoElement;

    const onRecover = vi.fn();
    const stableSetAudioErr = vi.fn();
    const { rerender } = render(
      <>
        <AudioRenderer
          track={audioTrack}
          isLocal={false}
          audioOutput=""
          outputVolume={80}
          setAudioPlaybackError={stableSetAudioErr}
        />
        <VideoHealthHarness videoEl={fakeVideo} track={videoTrack} onRecover={onRecover} />
      </>
    );

    expect(playMock).toHaveBeenCalledTimes(1);

    // Advance past 6s warm-up and freeze currentTime at 12.5 across ticks
    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    // Must have triggered recovery at least once, and NEVER more than MAX_RECOVERIES (3)
    expect(onRecover.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(onRecover.mock.calls.length).toBeLessThanOrEqual(3);

    // Re-rendering during video recovery does not interrupt or re-play AudioRenderer above baseline
    rerender(
      <>
        <AudioRenderer
          track={audioTrack}
          isLocal={false}
          audioOutput=""
          outputVolume={80}
          setAudioPlaybackError={stableSetAudioErr}
        />
        <VideoHealthHarness videoEl={fakeVideo} track={videoTrack} onRecover={onRecover} />
      </>
    );
    expect(playMock).toHaveBeenCalledTimes(1);
  });

  it('caps repeated request_video_keyframe events to at most 3 per 60,000ms sliding window per consumer (HF002.4 remediation)', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    client.consumers = new Map([
      [
        'cons-video-burst',
        {
          id: 'cons-video-burst',
          kind: 'video',
          paused: false,
          track: { id: 'track-video-burst' },
          resume: vi.fn(),
        },
      ],
    ]);
    client.updateConsumerVisibility = vi.fn();
    client.isAudioOnlyMode = false;
    client.lastVideoKeyframeRequestAt = new Map<string, number>();
    client.videoKeyframeRequestHistory = new Map<string, number[]>();
    const sent: any[] = [];
    client.ws = {
      readyState: WebSocket.OPEN,
      send: vi.fn((msg: string) => sent.push(JSON.parse(msg))),
    };

    // Simulate 9 recovery attempts spaced 6s apart over 48s (previously caused wsRecoveryEvents=9)
    for (let i = 0; i < 9; i++) {
      await client.resumeRemoteVideoByTrack('track-video-burst');
      vi.advanceTimersByTime(6000);
    }
    expect(sent).toHaveLength(3);

    // Once the 60s sliding window rolls past the 1st request, 1 new PLI is permitted
    vi.advanceTimersByTime(10_000); // total elapsed = 64s
    await client.resumeRemoteVideoByTrack('track-video-burst');
    expect(sent).toHaveLength(4);
  });

  it('does not transition to failed or exhaust iceReconnectAttempts during a 30s blackout when WS is closed or half-open (HF002.4 remediation)', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const states: string[] = [];
    const wsCloseMock = vi.fn();

    client.device = { loaded: true };
    client.isRepublishing = false;
    client.isIntentionalDisconnect = false;
    client.isRecorderMode = false;
    client.iceReconnectAttempts = 0;
    client.maxIceReconnectAttempts = 5;
    client.reconnectAttempts = 1;
    client.maxReconnectAttempts = 10;
    client.emitTelemetry = vi.fn();
    client.onConnectionStateChange = (s: string) => states.push(s);
    client.request = vi.fn().mockRejectedValue(new Error('Timeout waiting for transportCreated'));

    // Case A: Half-open TCP socket during silent 30s netem drop (lastPongAt > 15s stale)
    client.pendingMediaRepublishOnReconnect = false;
    client.lastPongAt = Date.now() - 20_000;
    client.ws = { readyState: WebSocket.OPEN, close: wsCloseMock };
    await client.republishMedia();

    expect(wsCloseMock).toHaveBeenCalledTimes(1);
    expect(client.iceReconnectAttempts).toBe(0);
    expect(client.pendingMediaRepublishOnReconnect).toBe(true);
    expect(states).not.toContain('failed');

    // Case B: Mid-flight WS close inside client.request() rejection (directly exercises catch deferral branch)
    client.pendingMediaRepublishOnReconnect = false;
    client.lastPongAt = Date.now();
    client.ws = { readyState: WebSocket.OPEN, close: vi.fn() };
    client.request = vi.fn().mockImplementation(() => {
      client.ws.readyState = WebSocket.CLOSED;
      return Promise.reject(new Error('Signaling socket closed before receiving transportCreated'));
    });
    await client.republishMedia();

    expect(client.iceReconnectAttempts).toBe(0);
    expect(client.pendingMediaRepublishOnReconnect).toBe(true);
    expect(states).toContain('reconnecting');
    expect(states).not.toContain('failed');
  });
});
