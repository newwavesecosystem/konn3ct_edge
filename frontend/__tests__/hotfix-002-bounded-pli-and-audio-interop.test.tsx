import React from 'react';
import { render, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebRTCClient } from '@/lib/webrtc';
import { NetworkAdaptationController } from '@/lib/network-adaptation-controller';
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

        // Unmounting while hidden (e.g. layout switch when screen share ends) releases VISIBILITY pause
        await act(async () => {
          intersectionCb!([{ isIntersecting: false }]);
        });
        await act(async () => {
          view.unmount();
        });
        expect(syncVisibilityCalls).toEqual([
          { trackId: 'remote-track-1', isVisible: false },
          { trackId: 'remote-track-1', isVisible: true },
          { trackId: 'remote-track-1', isVisible: false },
          { trackId: 'remote-track-1', isVisible: true },
        ]);
      }
    } finally {
      useMeetingSpy.mockRestore();
      global.IntersectionObserver = prevIO;
      (global as any).MediaStream = prevMediaStream;
      HTMLMediaElement.prototype.play = origPlay;
    }
  });

  it('keeps ANP-04 Poor (9% loss, 340ms RTT) in POOR with primary visible camera active at 180p, while ANP-06 Extreme (18% loss, 650ms RTT) pauses video in CRITICAL (HF002.4 & BOT-04/06/08)', () => {
    let nowMs = 10_000;
    const controller = new NetworkAdaptationController(nowMs);
    const consumers = [
      { consumerId: 'cam-primary', producerId: 'p1', userId: 'u1', kind: 'video' as const, source: 'camera' as const, isVisibleOnScreen: true },
      { consumerId: 'cam-secondary', producerId: 'p2', userId: 'u2', kind: 'video' as const, source: 'camera' as const, isVisibleOnScreen: true },
    ];
    let recv = 0;
    let lost = 0;
    let sent = 0;

    // Warm-up on ANP-01 Strong (20ms RTT, 0% loss)
    for (let i = 0; i < 3; i++) {
      nowMs += 2000;
      recv += 100;
      sent += 100;
      controller.processStatsSnapshot({
        nowMs, rttMs: 20, jitterMs: 3, totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sent, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: 0,
        framesEncoded: 60, framesDropped: 0, iceState: 'connected',
      });
    }

    // Apply ANP-04 Poor (350kbps, 340ms RTT, 70ms jitter, 9% loss) for 4s (matching HF002 Check #10)
    for (let i = 0; i < 2; i++) {
      nowMs += 2000;
      recv += 91;
      lost += 9;
      sent += 100;
      controller.processStatsSnapshot({
        nowMs, rttMs: 340, jitterMs: 70, totalBytesSent: sent * 600, totalBytesRecv: recv * 800,
        totalPacketsSent: sent, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: 0,
        framesEncoded: 60, framesDropped: 0, iceState: 'connected',
      });
    }
    const poorPlan = controller.generateAdaptationPlan(consumers, 350_000);
    expect(poorPlan.downlinkTier).toBe('POOR');
    expect(poorPlan.changes.find((c) => c.consumerId === 'cam-primary')?.pausedByNetwork).toBe(false);
    expect(poorPlan.changes.find((c) => c.consumerId === 'cam-primary')?.spatialLayer).toBe(0);
    expect(poorPlan.changes.find((c) => c.consumerId === 'cam-secondary')?.pausedByNetwork).toBe(true);

    // Even if noisy ANP-04 loss continues (2 ticks at 10% -> CRITICAL pauses cam-primary),
    // returning to ANP-01 Strong for 4s (2 clean ticks) fast-recovers video immediately.
    for (let i = 0; i < 2; i++) {
      nowMs += 2000;
      recv += 90;
      lost += 10;
      sent += 100;
      controller.processStatsSnapshot({
        nowMs, rttMs: 340, jitterMs: 70, totalBytesSent: sent * 600, totalBytesRecv: recv * 800,
        totalPacketsSent: sent, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: 0,
        framesEncoded: 60, framesDropped: 0, iceState: 'connected',
      });
    }
    const noisyCriticalPlan = controller.generateAdaptationPlan(consumers, 350_000);
    expect(noisyCriticalPlan.downlinkTier).toBe('CRITICAL');
    expect(noisyCriticalPlan.changes.find((c) => c.consumerId === 'cam-primary')?.pausedByNetwork).toBe(true);

    for (let i = 0; i < 2; i++) {
      nowMs += 2000;
      recv += 100;
      sent += 100;
      controller.processStatsSnapshot({
        nowMs, rttMs: 20, jitterMs: 3, totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sent, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: 0,
        framesEncoded: 60, framesDropped: 0, iceState: 'connected',
      });
    }
    const bwRecoveredPlan = controller.generateAdaptationPlan(consumers, 2_000_000);
    expect(bwRecoveredPlan.downlinkTier).toBe('POOR');
    expect(bwRecoveredPlan.changes.find((c) => c.consumerId === 'cam-primary')?.pausedByNetwork).toBe(false);

    // Apply ANP-06 Extreme (96kbps, 650ms RTT, 140ms jitter, 18% loss) -> CRITICAL pauses all cameras
    nowMs += 2000;
    recv += 82;
    lost += 18;
    sent += 100;
    controller.processStatsSnapshot({
      nowMs, rttMs: 650, jitterMs: 140, totalBytesSent: sent * 200, totalBytesRecv: recv * 200,
      totalPacketsSent: sent, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: 0,
      framesEncoded: 60, framesDropped: 0, iceState: 'connected',
    });
    const extremePlan = controller.generateAdaptationPlan(consumers, 96_000);
    expect(extremePlan.downlinkTier).toBe('CRITICAL');
    expect(extremePlan.changes.find((c) => c.consumerId === 'cam-primary')?.pausedByNetwork).toBe(true);
  });

  it('fast-recovers video within ~4s after a brief 3s-5s blackout single-tick loss spike, ignores zero-loss RTT spikes, and resets stale CRITICAL state on republishMedia (HF002.4 regression)', () => {
    let nowMs = 10_000;
    const controller = new NetworkAdaptationController(nowMs);
    const consumers = [
      { consumerId: 'cam-1', producerId: 'p1', userId: 'u1', kind: 'video' as const, source: 'camera' as const, isVisibleOnScreen: true },
    ];
    let recv = 0;
    let lost = 0;
    let sent = 0;
    let outLost = 0;

    // Warm-up on clean network
    for (let i = 0; i < 3; i++) {
      nowMs += 2000;
      recv += 100;
      sent += 100;
      controller.processStatsSnapshot({
        nowMs, rttMs: 20, jitterMs: 4, totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sent, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: outLost,
        framesEncoded: 60, framesDropped: 0, iceState: 'connected',
      });
    }

    // Zero-loss GC/event-loop RTT spike (607ms, 0% loss) must NOT jump to CRITICAL
    nowMs += 2000;
    recv += 100;
    sent += 100;
    const gcSpike = controller.processStatsSnapshot({
      nowMs, rttMs: 607, jitterMs: 89, totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
      totalPacketsSent: sent, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: outLost,
      framesEncoded: 60, framesDropped: 0, iceState: 'connected',
    });
    expect(gcSpike.downlink).not.toBe('CRITICAL');
    expect(gcSpike.uplink).not.toBe('CRITICAL');

    // Brief 3s-5s blackout: 1 catch-up RTCP loss burst (70% loss on both directions) -> CRITICAL
    nowMs += 2000;
    recv += 40;
    lost += 90;
    sent += 40;
    outLost += 90;
    controller.processStatsSnapshot({
      nowMs, rttMs: 120, jitterMs: 30, totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
      totalPacketsSent: sent, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: outLost,
      framesEncoded: 60, framesDropped: 0, iceState: 'connected',
    });
    const duringDropPlan = controller.generateAdaptationPlan(consumers, 200_000);
    expect(duringDropPlan.downlinkTier).toBe('CRITICAL');
    expect(duringDropPlan.uplinkPausedByNetwork).toBe(true);
    expect(duringDropPlan.changes.find((c) => c.consumerId === 'cam-1')?.pausedByNetwork).toBe(true);

    // 2 clean 0%-loss ticks (~4s after blackout cleared) -> fast-recovers out of CRITICAL and resumes both remote & local camera
    for (let i = 0; i < 2; i++) {
      nowMs += 2000;
      recv += 120;
      sent += 120;
      controller.processStatsSnapshot({
        nowMs, rttMs: 25, jitterMs: 4, totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
        totalPacketsSent: sent, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: outLost,
        framesEncoded: 60, framesDropped: 0, iceState: 'connected',
      });
    }
    const recoveredPlan = controller.generateAdaptationPlan(consumers, 2_000_000);
    expect(recoveredPlan.downlinkTier).not.toBe('CRITICAL');
    expect(recoveredPlan.uplinkPausedByNetwork).toBe(false);
    expect(recoveredPlan.changes.find((c) => c.consumerId === 'cam-1')?.pausedByNetwork).toBe(false);

    // After republishMedia() transport replacement, resetForFreshTransports resets stale CRITICAL state & counters
    nowMs += 2000;
    controller.processStatsSnapshot({
      nowMs, rttMs: 20, jitterMs: 4, totalBytesSent: sent * 1000, totalBytesRecv: recv * 1000,
      totalPacketsSent: sent, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: outLost,
      framesEncoded: 60, framesDropped: 0, iceState: 'failed', isRepublishing: true,
    });
    controller.resetForFreshTransports(nowMs + 1000);
    const freshPlan = controller.generateAdaptationPlan(consumers, 2_000_000);
    expect(freshPlan.downlinkTier).toBe('GOOD');
    expect(freshPlan.uplinkTier).toBe('GOOD');
    expect(freshPlan.uplinkPausedByNetwork).toBe(false);
    expect(freshPlan.changes.find((c) => c.consumerId === 'cam-1')?.pausedByNetwork).toBe(false);
  });

  it('unregisters closed consumer metadata on producer_closed / user_left so a recreated camera consumer is never paused as a secondary tile in POOR (HF002.4 Camera OFF->ON & BOT-10)', async () => {
    let messageHandler: ((ev: any) => Promise<void>) | undefined;
    const GlobalWS = (globalThis as any).WebSocket;
    (globalThis as any).WebSocket = Object.assign(
      function () {
        const ws: any = { readyState: 1, send: vi.fn(), close: vi.fn() };
        Object.defineProperty(ws, 'onmessage', {
          set(fn) { messageHandler = fn; },
          get() { return messageHandler; },
        });
        return ws;
      },
      { OPEN: 1, CLOSED: 3, CONNECTING: 0, CLOSING: 2 }
    );

    try {
      const client = new WebRTCClient('room-meta-clean', 'tok', 'part-local');
      await client.connect();
      const c1Close = vi.fn();
      const c2Close = vi.fn();

      (client as any).consumers.set('cons-cam-old', { id: 'cons-cam-old', producerId: 'prod-cam-old', kind: 'video', closed: false, close: c1Close });
      (client as any).producerToConsumer.set('prod-cam-old', 'cons-cam-old');
      client.registerConsumerMetadata({
        consumerId: 'cons-cam-old',
        producerId: 'prod-cam-old',
        participantId: 'peer-1',
        userId: 'user-1',
        kind: 'video',
        source: 'camera',
        isVisibleOnScreen: true,
      });

      (client as any).consumers.set('cons-peer2', { id: 'cons-peer2', producerId: 'prod-peer2', kind: 'video', closed: false, close: c2Close });
      (client as any).producerToConsumer.set('prod-peer2', 'cons-peer2');
      client.registerConsumerMetadata({
        consumerId: 'cons-peer2',
        producerId: 'prod-peer2',
        participantId: 'peer-2',
        userId: 'user-2',
        kind: 'video',
        source: 'camera',
        isVisibleOnScreen: true,
      });

      // Remote peer turns camera OFF -> server sends producer_closed
      await messageHandler!({ data: JSON.stringify({ type: 'producer_closed', producerId: 'prod-cam-old', consumerId: 'cons-cam-old' }) });
      expect(c1Close).toHaveBeenCalledTimes(1);
      expect((client as any).consumers.has('cons-cam-old')).toBe(false);
      expect((client as any).consumerMetadata.has('cons-cam-old')).toBe(false);
      expect((client as any).producerToConsumer.has('prod-cam-old')).toBe(false);

      // 3rd peer leaves room -> server sends user_left
      await messageHandler!({ data: JSON.stringify({ type: 'user_left', participantId: 'peer-2', userId: 'user-2' }) });
      expect(c2Close).toHaveBeenCalledTimes(1);
      expect((client as any).consumers.has('cons-peer2')).toBe(false);
      expect((client as any).consumerMetadata.has('cons-peer2')).toBe(false);

      // Brand-new camera consumer after Camera ON is the sole live metadata entry -> stays unpaused even in POOR
      (client as any).consumers.set('cons-cam-new', { id: 'cons-cam-new', producerId: 'prod-cam-new', kind: 'video', closed: false, close: vi.fn() });
      client.registerConsumerMetadata({
        consumerId: 'cons-cam-new',
        producerId: 'prod-cam-new',
        participantId: 'peer-1',
        userId: 'user-1',
        kind: 'video',
        source: 'camera',
        isVisibleOnScreen: true,
      });
      const liveMeta = Array.from((client as any).consumerMetadata.values());
      expect(liveMeta).toHaveLength(1);
      expect((liveMeta[0] as any).consumerId).toBe('cons-cam-new');
      client.disconnect();
    } finally {
      (globalThis as any).WebSocket = GlobalWS;
    }
  });

  it('recovers blackout-induced CRITICAL adaptation state and resumes paused video immediately when ICE recovers disconnected -> connected (HF002.4 30s blackout)', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const controller = new NetworkAdaptationController(0);
    const videoResume = vi.fn();
    const sent: any[] = [];

    // Push controller into sustained CRITICAL during a simulated 30s ICE blackout
    let nowMs = 4000;
    let recv = 100;
    let lost = 0;
    controller.processStatsSnapshot({
      nowMs, rttMs: 20, jitterMs: 3, totalBytesSent: 100_000, totalBytesRecv: 100_000,
      totalPacketsSent: 100, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: 0,
      framesEncoded: 60, framesDropped: 0, iceState: 'connected',
    });
    for (let i = 0; i < 2; i++) {
      nowMs += 2000;
      recv += 50;
      lost += 60;
      controller.processStatsSnapshot({
        nowMs, rttMs: 10_000, jitterMs: 120, totalBytesSent: 120_000, totalBytesRecv: 120_000,
        totalPacketsSent: 150, totalPacketsRecv: recv, inboundPacketsLost: lost, outboundPacketsLost: 0,
        framesEncoded: 60, framesDropped: 0, iceState: 'connected',
      });
    }
    expect(controller.getCurrentQuality().downlink).toBe('CRITICAL');

    client.adaptationController = controller;
    client.degradationStage = 'audio_only';
    client.isAudioOnlyMode = false;
    client.cameraSuppressedByNetwork = false;
    client.transportDisconnectedSince = new Map([['recv-t-30s', Date.now() - 25_000]]);
    client.deferredIceRestartTransports = new Set();
    client.lastVideoKeyframeRequestAt = new Map();
    client.videoKeyframeRequestHistory = new Map();
    client.consumerPauseReasons = new Map([['cons-vid-30s', new Set(['NETWORK'])]]);
    client.consumers = new Map([
      ['cons-vid-30s', { id: 'cons-vid-30s', kind: 'video', paused: true, closed: false, appData: { source: 'camera' }, track: { id: 't-30s', readyState: 'live' }, resume: videoResume }],
    ]);
    client.ws = { readyState: WebSocket.OPEN, send: vi.fn((m: string) => sent.push(JSON.parse(m))) };
    client.request = vi.fn().mockResolvedValue({ consumerId: 'cons-vid-30s' });
    client.setDegradationStage = vi.fn((stage: string) => { client.degradationStage = stage; });

    // ICE recovers from disconnected -> connected
    client.markTransportConnectedOrClosed('recv-t-30s', true);
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.getCurrentQuality().downlink).toBe('GOOD');
    expect(client.degradationStage).toBe('normal');
    expect(client.consumerPauseReasons.get('cons-vid-30s')?.has('NETWORK')).toBe(false);
    expect(videoResume).toHaveBeenCalledTimes(1);
    expect(sent.some((m) => m.type === 'request_video_keyframe' && m.consumerId === 'cons-vid-30s')).toBe(true);
  });

  it('produces camera with zeroRtpOnPause:true, clears stale cameraSuppressedByNetwork during republishMedia, and broadcasts camera_state on resume (Zero-Black-Card regression)', async () => {
    const sent: any[] = [];
    const videoTrack = { id: 'cam-track-1', kind: 'video', readyState: 'live', enabled: true, stop: vi.fn() } as unknown as MediaStreamTrack;
    const audioTrack = { id: 'mic-track-1', kind: 'audio', readyState: 'live', enabled: false, stop: vi.fn() } as unknown as MediaStreamTrack;
    const producePause = vi.fn();
    const produceResume = vi.fn();
    const produceMock = vi.fn().mockImplementation(async (opts: any) => ({
      id: opts?.track?.kind === 'audio' ? 'prod-aud-new' : 'prod-cam-new',
      closed: false,
      paused: false,
      track: opts?.track,
      pause: producePause,
      resume: produceResume,
      on: vi.fn(),
    }));

    const client = Object.create(WebRTCClient.prototype) as any;
    client.device = {
      loaded: true,
      rtpCapabilities: { codecs: [{ mimeType: 'video/VP8' }, { mimeType: 'audio/opus' }] },
      createSendTransport: vi.fn().mockReturnValue({
        id: 'send-new-cam',
        connectionState: 'connected',
        on: vi.fn(),
        produce: produceMock,
        close: vi.fn(),
      }),
      createRecvTransport: vi.fn().mockReturnValue({
        id: 'recv-new-cam',
        connectionState: 'connected',
        on: vi.fn(),
        close: vi.fn(),
      }),
    };
    client.isRepublishing = false;
    client.isIntentionalDisconnect = false;
    client.isRecorderMode = false;
    client.desiredCameraOn = true;
    client.cameraSuppressedByNetwork = true; // Must NOT trap new producer paused after republish
    client.isAudioOnlyMode = false;
    client.desiredMicMuted = true;
    client.iceReconnectAttempts = 0;
    client.maxIceReconnectAttempts = 5;
    client.ws = { readyState: WebSocket.OPEN, send: vi.fn((m: string) => sent.push(JSON.parse(m))) };
    client.sendTransport = { id: 'send-old', close: vi.fn() };
    client.recvTransport = { id: 'recv-old', close: vi.fn() };
    client.localAudioProducer = { id: 'prod-aud-old', track: audioTrack, closed: false };
    client.rawAudioTrack = audioTrack;
    client.localVideoProducer = { id: 'prod-cam-old', track: videoTrack, closed: false };
    client.rawCameraTrack = videoTrack;
    client.consumers = new Map();
    client.producerToConsumer = new Map();
    client.inFlightConsumes = new Map();
    client.consumerMetadata = new Map();
    client.consumerPauseReasons = new Map();
    client.lastVideoKeyframeRequestAt = new Map();
    client.videoKeyframeRequestHistory = new Map();
    client.consumeQueue = [];
    client.pendingConsumes = [];
    client.iceRestartVerifyTimers = new Map();
    client.iceRestartInFlight = new Set();
    client.emitTelemetry = vi.fn();
    client.extractAndScheduleTurnRefresh = vi.fn();
    client.setAudioConnectionStatus = vi.fn();
    client.sendMuteState = vi.fn();
    client.request = vi.fn(async (type: string) => {
      if (type === 'reset_webrtc_state') return { type: 'webrtc_state_reset' };
      if (type === 'createWebRtcTransport') return { transportParams: { id: 't-cam' } };
      if (type === 'getProducers') return { producers: [] };
      return {};
    });

    await client.republishMedia();

    expect(produceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        track: videoTrack,
        zeroRtpOnPause: true,
        appData: expect.objectContaining({ source: 'camera' }),
      })
    );
    expect(client.localVideoProducer?.paused).toBe(false);
    expect(client.cameraSuppressedByNetwork).toBe(false);
    expect(
      sent.some((m) => m.type === 'camera_state' && m.isCameraOn === true && m.audioOnlyMode === false)
    ).toBe(true);

    // Also verify restoreNetworkPausedVideo broadcasts camera_state(true) when resuming network-paused camera
    sent.length = 0;
    client.cameraSuppressedByNetwork = true;
    client.localVideoProducer = { id: 'prod-cam-new', closed: false, paused: true, resume: produceResume };
    client.restoreNetworkPausedVideo();

    expect(produceResume).toHaveBeenCalledTimes(1);
    expect(client.cameraSuppressedByNetwork).toBe(false);
    expect(
      sent.some((m) => m.type === 'camera_state' && m.isCameraOn === true && m.audioOnlyMode === false)
    ).toBe(true);
  });

  it('breaks out of stuck connecting/repeated restart_ice loop via republishMedia and queues external newProducer consumes during republish', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const recvTransport: any = {
      id: 'recv-stuck-1',
      connectionState: 'connecting',
      restartIce: vi.fn().mockResolvedValue(undefined),
    };
    client.isIntentionalDisconnect = false;
    client.isRepublishing = false;
    client.sendTransport = null;
    client.recvTransport = recvTransport;
    client.recvIceReconnectAttempts = 0;
    client.sendIceReconnectAttempts = 0;
    client.ICE_RESTART_VERIFY_MS = 2500;
    client.iceRestartVerifyTimers = new Map();
    client.iceRestartInFlight = new Set();
    client.transportDisconnectedSince = new Map();
    client.deferredIceRestartTransports = new Set();
    client.staleWsIceFallbackTimers = new Map();
    client.ws = { readyState: WebSocket.OPEN, send: vi.fn() };
    client.isTurnCredentialExpired = () => false;
    client.isTurnCredentialExpiringSoon = () => false;
    client.emitTelemetry = vi.fn();
    client.republishMedia = vi.fn().mockResolvedValue(undefined);
    client.request = vi.fn().mockResolvedValue({ iceParameters: { usernameFragment: 'u', password: 'p' } });

    await client.restartTransportIce(recvTransport);
    // At 2.5s still connecting -> grace check scheduled, not yet republished
    vi.advanceTimersByTime(2500);
    expect(client.republishMedia).not.toHaveBeenCalled();

    // After +4s connecting grace (6.5s total) still stuck in connecting -> falls back to republishMedia()
    vi.advanceTimersByTime(4000);
    expect(client.republishMedia).toHaveBeenCalledTimes(1);

    // Also verify consumeRemoteStream queues external newProducer events while isRepublishing === true
    client.device = { loaded: true };
    client.isRepublishing = true;
    client.pendingConsumes = [];
    await client.consumeRemoteStream('prod-during-repub', 'part-remote', 'user-remote', 'Remote', 'video', { source: 'camera' });
    expect(client.pendingConsumes).toHaveLength(1);
    expect(client.pendingConsumes[0].producerId).toBe('prod-during-repub');
  });

  it('does not claim Connection restored (degradationStage=normal) while republishing or while recvTransport is disconnected/failed (HOTFIX-002 Item #4)', () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    client.degradationStage = 'audio_only';
    client.isAudioOnlyMode = false;
    client.manualTranscriptSurvivalMode = false;
    client.manualDegradationCooldownUntil = 0;
    client.criticalStrikeCount = 0;
    client.recoveryStrikeCount = 0;
    client.isRepublishing = true;
    client.recvTransport = { connectionState: 'connected' };
    client.resumePausedAudioConsumers = vi.fn();
    client.restoreNetworkPausedVideo = vi.fn();

    // Even with GOOD stats ticks, isRepublishing blocks premature "Connection restored"
    for (let i = 0; i < 4; i++) {
      client.evaluateDegradationLadder({ overall: 'GOOD', downlinkLossPercent: 0 }, 'connected');
    }
    expect(client.degradationStage).toBe('audio_only');

    // Similarly, if recvTransport is still failed/disconnected, do not claim restored
    client.isRepublishing = false;
    client.recvTransport = { connectionState: 'failed' };
    for (let i = 0; i < 4; i++) {
      client.evaluateDegradationLadder({ overall: 'GOOD', downlinkLossPercent: 0 }, 'connected');
    }
    expect(client.degradationStage).toBe('audio_only');

    // Once recvTransport is connected and not republishing, 2 GOOD ticks restore cleanly
    client.recvTransport = { connectionState: 'connected' };
    client.evaluateDegradationLadder({ overall: 'GOOD', downlinkLossPercent: 0 }, 'connected');
    client.evaluateDegradationLadder({ overall: 'GOOD', downlinkLossPercent: 0 }, 'connected');
    expect(client.degradationStage).toBe('normal');
  });
});
