import React from 'react';
import { render, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebRTCClient } from '@/lib/webrtc';
import { useVideoHealth } from '@/hooks/useVideoHealth';
import { AudioRenderer } from '@/lib/meeting-context';
import * as meetingContext from '@/lib/meeting-context';
import { ParticipantTile } from '@/components/meeting/ParticipantTile';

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

  it('preserves the 5s cooldown and 3-PLI/60s cap across consumer/transport replacement for the same remote participant (GOV-006 Point 2 & 3)', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    client.consumers = new Map([
      [
        'cons-ep1',
        {
          id: 'cons-ep1',
          kind: 'video',
          paused: false,
          closed: false,
          appData: { source: 'camera' },
          track: { id: 'track-ep1', readyState: 'live' },
          resume: vi.fn(),
        },
      ],
    ]);
    client.consumerMetadata = new Map([
      [
        'cons-ep1',
        {
          consumerId: 'cons-ep1',
          producerId: 'prod-1',
          participantId: 'remote-peer-A',
          userId: 'user-A',
          kind: 'video',
          source: 'camera',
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

    // 1st and 2nd PLI on cons-ep1 at t=0s and t=6s
    await client.resumeRemoteVideoByTrack('track-ep1');
    vi.advanceTimersByTime(6000);
    await client.resumeRemoteVideoByTrack('track-ep1');
    expect(sent).toHaveLength(2);

    // Simulate republishMedia() / consumer replacement at t=8s (+2s after 2nd PLI):
    // cons-ep1 is replaced by brand-new cons-ep2 for the SAME remote-peer-A camera
    client.consumers.clear();
    client.consumerMetadata.clear();
    client.consumers.set('cons-ep2', {
      id: 'cons-ep2',
      kind: 'video',
      paused: false,
      closed: false,
      appData: { source: 'camera' },
      track: { id: 'track-ep2', readyState: 'live' },
      resume: vi.fn(),
    });
    client.consumerMetadata.set('cons-ep2', {
      consumerId: 'cons-ep2',
      producerId: 'prod-2',
      participantId: 'remote-peer-A',
      userId: 'user-A',
      kind: 'video',
      source: 'camera',
    });

    // At t=8s (+2s since 2nd PLI), 5s cooldown MUST still block even on brand-new consumerId cons-ep2
    vi.advanceTimersByTime(2000);
    await client.resumeRemoteVideoByTrack('track-ep2');
    expect(sent).toHaveLength(2);

    // At t=12s (+6s since 2nd PLI), 3rd PLI is allowed on cons-ep2
    vi.advanceTimersByTime(4000);
    await client.resumeRemoteVideoByTrack('track-ep2');
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual({ type: 'request_video_keyframe', consumerId: 'cons-ep2' });

    // Simulate a second consumer replacement cons-ep3 at t=20s; 3-PLI window cap MUST hold across replacements
    vi.advanceTimersByTime(8000);
    client.consumers.clear();
    client.consumerMetadata.clear();
    client.consumers.set('cons-ep3', {
      id: 'cons-ep3',
      kind: 'video',
      paused: false,
      closed: false,
      appData: { source: 'camera' },
      track: { id: 'track-ep3', readyState: 'live' },
      resume: vi.fn(),
    });
    client.consumerMetadata.set('cons-ep3', {
      consumerId: 'cons-ep3',
      producerId: 'prod-3',
      participantId: 'remote-peer-A',
      userId: 'user-A',
      kind: 'video',
      source: 'camera',
    });
    await client.resumeRemoteVideoByTrack('track-ep3');
    vi.advanceTimersByTime(6000);
    await client.resumeRemoteVideoByTrack('track-ep3');
    expect(sent).toHaveLength(3);
  });

  it('suppresses spurious PLIs on visibility-only sync, closed/ended consumers, failed resumes, and bounds requestScreenKeyframe (GOV-006 Point 1 & 4)', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const videoResume = vi.fn();
    client.consumers = new Map([
      [
        'cons-vis',
        {
          id: 'cons-vis',
          kind: 'video',
          paused: true,
          closed: false,
          appData: { source: 'camera' },
          track: { id: 'track-vis', readyState: 'live' },
          resume: videoResume,
        },
      ],
      [
        'cons-ended',
        {
          id: 'cons-ended',
          kind: 'video',
          paused: false,
          closed: false,
          appData: { source: 'camera' },
          track: { id: 'track-ended', readyState: 'ended' },
          resume: vi.fn(),
        },
      ],
      [
        'cons-screen',
        {
          id: 'cons-screen',
          kind: 'video',
          paused: false,
          closed: false,
          appData: { source: 'screen' },
          track: { id: 'track-screen', readyState: 'live' },
          resume: vi.fn(),
        },
      ],
    ]);
    client.consumerPauseReasons = new Map([['cons-vis', new Set(['VISIBILITY'])]]);
    client.inFlightConsumerResumes = new Map();
    client.updateConsumerVisibility = vi.fn();
    client.isAudioOnlyMode = false;
    client.lastVideoKeyframeRequestAt = new Map<string, number>();
    client.videoKeyframeRequestHistory = new Map<string, number[]>();
    const sent: any[] = [];
    client.ws = {
      readyState: WebSocket.OPEN,
      send: vi.fn((msg: string) => sent.push(JSON.parse(msg))),
    };

    let resolveResume!: (val: any) => void;
    client.request = vi.fn().mockImplementation(
      () =>
        new Promise((res) => {
          resolveResume = res;
        })
    );

    // Concurrent visibility-only resumes coalesce onto 1 WS resume and emit 0 request_video_keyframe events
    const p1 = client.resumeRemoteVideoByTrack('track-vis', { requestKeyframe: false });
    const p2 = client.resumeRemoteVideoByTrack('track-vis', { requestKeyframe: false });
    expect(client.request).toHaveBeenCalledTimes(1);
    resolveResume({ consumerId: 'cons-vis' });
    await Promise.all([p1, p2]);
    expect(sent).toHaveLength(0);

    // Ended track never emits request_video_keyframe
    await client.resumeRemoteVideoByTrack('track-ended');
    expect(sent).toHaveLength(0);

    // Screen share keyframe requests are also bounded by 5s cooldown and max 3 per 60s window
    for (let i = 0; i < 6; i++) {
      client.requestScreenKeyframe('cons-screen');
      vi.advanceTimersByTime(6000);
    }
    expect(sent.filter((m) => m.type === 'request_screen_keyframe')).toHaveLength(3);
  });

  it('does not trigger spurious resumeRemoteVideo / PLI calls on ParticipantTile healthy mount or context re-renders (GOV-006 Point 1)', async () => {
    const prevMediaStream = (global as any).MediaStream;
    (global as any).MediaStream = class MockMediaStream {
      tracks: any[];
      constructor(tracks: any[] = []) {
        this.tracks = tracks;
      }
      getVideoTracks() {
        return this.tracks;
      }
    };
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);

    let intersectionCb: ((entries: Array<{ isIntersecting: boolean }>) => void) | null = null;
    const prevIO = global.IntersectionObserver;
    global.IntersectionObserver = class MockIO {
      constructor(cb: any) {
        intersectionCb = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as any;

    const resumeCalls: string[] = [];
    const syncVisibilityCalls: Array<{ trackId: string; isVisible: boolean }> = [];
    const baseParticipant = {
      id: 'remote-1',
      userId: 'remote-1-db',
      name: 'Remote Peer',
      role: 'attendee' as const,
      isMuted: true,
      isCameraOn: true,
      isScreenSharing: false,
      isHandRaised: false,
      isSpeaking: false,
      audioLevel: 0,
      cameraStream: null,
      screenStream: null,
      audioOnlyMode: false,
      joinedAt: new Date().toISOString(),
    };
    const liveTrack = {
      id: 'remote-track-1',
      readyState: 'live',
      muted: false,
      enabled: true,
      kind: 'video',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaStreamTrack;

    const useMeetingSpy = vi.spyOn(meetingContext, 'useMeeting');
    const buildCtx = (speaking: boolean): any => ({
      currentUser: { id: 'local-user' },
      selectedDevices: {},
      isMirrorVideoEnabled: false,
      pauseRemoteVideo: (id: string) => syncVisibilityCalls.push({ trackId: id, isVisible: false }),
      resumeRemoteVideo: (id: string) => resumeCalls.push(id),
      syncRemoteVideoVisibility: (id: string, vis: boolean) =>
        syncVisibilityCalls.push({ trackId: id, isVisible: vis }),
      isRecorderMode: false,
      isOriginalRatioEnabled: false,
      roomSettings: { networkDetectionEnabled: true },
      participants: [{ ...baseParticipant, isSpeaking: speaking }],
    });

    try {
      useMeetingSpy.mockReturnValue(buildCtx(false));
      let view!: ReturnType<typeof render>;
      await act(async () => {
        view = render(<ParticipantTile participant={{ ...baseParticipant, videoTrack: liveTrack }} />);
      });

      for (let i = 0; i < 5; i++) {
        useMeetingSpy.mockReturnValue(buildCtx(i % 2 === 0));
        await act(async () => {
          view.rerender(
            <ParticipantTile
              participant={{ ...baseParticipant, videoTrack: liveTrack, isSpeaking: i % 2 === 0 }}
            />
          );
        });
      }

      expect(resumeCalls).toHaveLength(0);
      expect(syncVisibilityCalls).toHaveLength(0);

      if (intersectionCb) {
        await act(async () => {
          intersectionCb!([{ isIntersecting: false }]);
        });
        await act(async () => {
          intersectionCb!([{ isIntersecting: true }]);
        });
        expect(syncVisibilityCalls).toEqual([
          { trackId: 'remote-track-1', isVisible: false },
          { trackId: 'remote-track-1', isVisible: true },
        ]);
        expect(resumeCalls).toHaveLength(0);
      }
    } finally {
      useMeetingSpy.mockRestore();
      global.IntersectionObserver = prevIO;
      (global as any).MediaStream = prevMediaStream;
      HTMLMediaElement.prototype.play = origPlay;
    }
  });
});
