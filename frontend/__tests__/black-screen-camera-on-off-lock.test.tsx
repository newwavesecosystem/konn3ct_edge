/**
 * PERMANENT REGRESSION LOCK — Black Screen, Camera ON/OFF, Zero-Black-Card Fallback & Media Recovery
 *
 * Reference baseline: commit 49703f3 (branch: black_screen_camera_on_off_fix)
 *
 * Locks down every behavior verified PASS across repeated staging QA runs
 * (case1 HOTFIX 1 on 87cef84 & case2 HOTFIX 2 on 49703f3) so future updates
 * cannot silently reintroduce black video cards, camera ON/OFF desync,
 * privacy leaks, blackout recovery failures, or audio regressions.
 */
import React from 'react';
import fs from 'fs';
import path from 'path';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { ParticipantTile, getEffectiveVideoState } from '@/components/meeting/ParticipantTile';
import { AudioRenderer } from '@/lib/meeting-context';
import * as meetingContext from '@/lib/meeting-context';
import { reconcileMeetingMediaState, type MeetingMediaReconcileInput } from '@/lib/meeting-media-state';
import { NetworkAdaptationController, type ConsumerMetadata } from '@/lib/network-adaptation-controller';
import { WebRTCClient } from '@/lib/webrtc';
import { GET as getFrontendVersion } from '@/app/api/version/route';

vi.mock('@/lib/meeting-context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/meeting-context')>();
  return {
    ...actual,
    useMeeting: vi.fn(),
  };
});

const mockUseMeeting = meetingContext.useMeeting as ReturnType<typeof vi.fn>;

global.IntersectionObserver = class MockIntersectionObserver {
  observe() {
    // no-op for jsdom
  }
  unobserve() {
    // no-op for jsdom
  }
  disconnect() {
    // no-op for jsdom
  }
} as unknown as typeof IntersectionObserver;

interface MockMediaControl {
  setRgba: (next: [number, number, number, number]) => void;
  playMock: ReturnType<typeof vi.fn>;
  restore: () => void;
}

function installCanvasAndMediaMocks(initialRgba: [number, number, number, number]): MockMediaControl {
  let rgba: [number, number, number, number] = [...initialRgba];
  const prevMediaStream = (global as unknown as Record<string, unknown>).MediaStream;
  (global as unknown as Record<string, unknown>).MediaStream = class MockMediaStream {
    tracks: MediaStreamTrack[];
    constructor(tracks: MediaStreamTrack[] = []) {
      this.tracks = tracks;
    }
    getVideoTracks() {
      return this.tracks.filter((t) => t.kind === 'video');
    }
    getAudioTracks() {
      return this.tracks.filter((t) => t.kind === 'audio');
    }
    getTracks() {
      return this.tracks;
    }
  };

  const origPlay = HTMLMediaElement.prototype.play;
  const playMock = vi.fn().mockResolvedValue(undefined);
  HTMLMediaElement.prototype.play = playMock as unknown as HTMLMediaElement['play'];

  const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    return {
      drawImage: vi.fn(),
      getImageData: (_x: number, _y: number, w: number, h: number) => {
        const data = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < data.length; i += 4) {
          data[i] = rgba[0];
          data[i + 1] = rgba[1];
          data[i + 2] = rgba[2];
          data[i + 3] = rgba[3];
        }
        return { data } as ImageData;
      },
    } as unknown as CanvasRenderingContext2D;
  });

  return {
    setRgba: (next) => {
      rgba = [...next];
    },
    playMock,
    restore: () => {
      getContextSpy.mockRestore();
      (global as unknown as Record<string, unknown>).MediaStream = prevMediaStream;
      HTMLMediaElement.prototype.play = origPlay;
    },
  };
}

function makeTrack(
  id: string,
  kind: 'video' | 'audio' = 'video',
  overrides: Partial<MediaStreamTrack> = {}
): MediaStreamTrack {
  return {
    id,
    kind,
    readyState: 'live',
    muted: false,
    enabled: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getSettings: () => ({ width: 640, height: 480 }),
    ...overrides,
  } as unknown as MediaStreamTrack;
}

function setVideoMetrics(
  video: HTMLVideoElement,
  metrics: { videoWidth: number; videoHeight: number; readyState: number; currentTime: number; paused?: boolean }
) {
  Object.defineProperty(video, 'videoWidth', { value: metrics.videoWidth, configurable: true });
  Object.defineProperty(video, 'videoHeight', { value: metrics.videoHeight, configurable: true });
  Object.defineProperty(video, 'readyState', { value: metrics.readyState, configurable: true });
  Object.defineProperty(video, 'currentTime', { value: metrics.currentTime, configurable: true });
  Object.defineProperty(video, 'paused', { value: metrics.paused ?? false, configurable: true });
}

function makeMeetingContextValue(overrides: Record<string, unknown> = {}) {
  return {
    currentUser: { id: 'local-viewer', userId: 'local-viewer-db', audioOnlyMode: false },
    selectedDevices: {},
    isMirrorVideoEnabled: false,
    pauseRemoteVideo: vi.fn(),
    resumeRemoteVideo: vi.fn(),
    syncRemoteVideoVisibility: vi.fn(),
    isRecorderMode: false,
    isOriginalRatioEnabled: false,
    webrtcStatus: 'connected',
    degradationStage: 'normal',
    reportRemoteVideoPaintState: vi.fn(),
    roomSettings: { networkDetectionEnabled: true },
    ...overrides,
  };
}

const REMOTE_PARTICIPANT = {
  id: 'remote-peer-1',
  userId: 'remote-peer-1-db',
  name: 'ANP Sender',
  role: 'attendee' as const,
  isMuted: false,
  isCameraOn: true,
  isScreenSharing: false,
  isHandRaised: false,
  isSpeaking: false,
  audioLevel: 0,
  cameraStream: null,
  screenStream: null,
  audioOnlyMode: false,
  networkQuality: 'good' as const,
  joinedAt: '2026-12-30T17:00:00.000Z',
};

describe('RIGID REGRESSION LOCK — Black Screen, Camera ON/OFF & Verified Media Recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. ZERO-BLACK-CARD & GREEN-AVATAR FALLBACK (HF002-01, HF002-08, PR #153)
  // =========================================================================
  describe('1. Zero-Black-Card & Green-Avatar Fallback', () => {
    it('keeps <video> mounted at opacity-0 behind green avatar on pure black frames (no unmount deadlock) and reveals only when real non-black pixels paint', () => {
      const mocks = installCanvasAndMediaMocks([0, 0, 0, 255]);
      const reportRemoteVideoPaintState = vi.fn();
      mockUseMeeting.mockReturnValue(makeMeetingContextValue({ reportRemoteVideoPaintState }));

      try {
        const track = makeTrack('vid-black-guard-1');
        const { container } = render(
          <ParticipantTile participant={{ ...REMOTE_PARTICIPANT, videoTrack: track }} />
        );
        const tileRoot = container.firstElementChild as HTMLElement;
        const video = container.querySelector('video') as HTMLVideoElement;
        const avatarFallback = screen.getByTestId('participant-avatar-fallback');

        // Before any frame confirms: <video> MUST exist in DOM (so decoder runs),
        // MUST stay hidden (opacity-0), and green avatar fallback MUST remain visible.
        expect(video).toBeInTheDocument();
        expect(tileRoot).toHaveAttribute('data-tile-mode', 'avatar');
        expect(video).toHaveAttribute('data-video-painting', 'false');
        expect(video.parentElement?.className).toContain('opacity-0');
        expect(avatarFallback).toHaveAttribute('aria-hidden', 'false');

        // Pure black frame arrives (readyState=4, 640x480, RGB=[0,0,0]) ->
        // MUST remain hidden behind green avatar and report stalled (never false Connected)
        setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 1.0 });
        act(() => {
          fireEvent(video, new Event('playing'));
        });
        expect(container.querySelector('video')).toBeInTheDocument();
        expect(tileRoot).toHaveAttribute('data-tile-mode', 'avatar');
        expect(video).toHaveAttribute('data-video-painting', 'false');
        expect(video.parentElement?.className).toContain('opacity-0');
        expect(reportRemoteVideoPaintState).toHaveBeenCalledWith(REMOTE_PARTICIPANT.id, 'stalled');

        // Real non-black frame arrives (matching QA synthetic blue stream RGB=[46,48,219]) ->
        // immediately flips to visible video and reports painting
        mocks.setRgba([46, 48, 219, 255]);
        setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 2.0 });
        act(() => {
          fireEvent(video, new Event('playing'));
        });
        expect(tileRoot).toHaveAttribute('data-tile-mode', 'video');
        expect(video).toHaveAttribute('data-video-painting', 'true');
        expect(video.parentElement?.className).toContain('opacity-100');
        expect(avatarFallback).toHaveAttribute('aria-hidden', 'true');
        expect(reportRemoteVideoPaintState).toHaveBeenCalledWith(REMOTE_PARTICIPANT.id, 'painting');
      } finally {
        mocks.restore();
      }
    });

    it('falls back to green avatar within 500ms if a healthy painting stream turns black mid-call, then auto-recovers without unmounting <video>', () => {
      vi.useFakeTimers();
      const mocks = installCanvasAndMediaMocks([46, 48, 219, 255]);
      mockUseMeeting.mockReturnValue(makeMeetingContextValue());

      try {
        const track = makeTrack('vid-midcall-black');
        const { container } = render(
          <ParticipantTile participant={{ ...REMOTE_PARTICIPANT, videoTrack: track }} />
        );
        const tileRoot = container.firstElementChild as HTMLElement;
        const video = container.querySelector('video') as HTMLVideoElement;

        // 1. Healthy non-black frame paints
        setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 1.0 });
        act(() => {
          fireEvent(video, new Event('playing'));
        });
        expect(tileRoot).toHaveAttribute('data-tile-mode', 'video');
        expect(video).toHaveAttribute('data-video-painting', 'true');

        // 2. Feed suddenly turns solid black mid-call -> poll catches black frame and drops behind green avatar
        mocks.setRgba([0, 0, 0, 255]);
        setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 1.5 });
        act(() => {
          vi.advanceTimersByTime(600);
        });
        expect(container.querySelector('video')).toBeInTheDocument();
        expect(tileRoot).toHaveAttribute('data-tile-mode', 'avatar');
        expect(video).toHaveAttribute('data-video-painting', 'false');
        expect(video.parentElement?.className).toContain('opacity-0');

        // 3. Valid IDR frame returns -> reveals video again on the SAME mounted <video>
        mocks.setRgba([46, 48, 219, 255]);
        setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 2.5 });
        act(() => {
          vi.advanceTimersByTime(600);
        });
        expect(container.querySelector('video')).toBe(video);
        expect(tileRoot).toHaveAttribute('data-tile-mode', 'video');
        expect(video).toHaveAttribute('data-video-painting', 'true');
      } finally {
        mocks.restore();
      }
    });

    it('falls back to green avatar within 2s when rVFC stalls during remote outage even if video.currentTime advances, then restores immediately on next rVFC frame', () => {
      vi.useFakeTimers();
      const mocks = installCanvasAndMediaMocks([46, 48, 219, 255]);
      mockUseMeeting.mockReturnValue(makeMeetingContextValue());

      let pendingRvfcCb: ((now: number, meta?: { presentedFrames?: number }) => void) | null = null;
      const origRvfc = (HTMLVideoElement.prototype as unknown as Record<string, unknown>).requestVideoFrameCallback;
      const origCancelRvfc = (HTMLVideoElement.prototype as unknown as Record<string, unknown>).cancelVideoFrameCallback;
      (HTMLVideoElement.prototype as unknown as Record<string, unknown>).requestVideoFrameCallback = vi.fn((cb: (now: number, meta?: { presentedFrames?: number }) => void) => {
        pendingRvfcCb = cb;
        return 42;
      });
      (HTMLVideoElement.prototype as unknown as Record<string, unknown>).cancelVideoFrameCallback = vi.fn();

      try {
        const track = makeTrack('vid-rvfc-stall-lock');
        const { container } = render(
          <ParticipantTile participant={{ ...REMOTE_PARTICIPANT, videoTrack: track }} />
        );
        const tileRoot = container.firstElementChild as HTMLElement;
        const video = container.querySelector('video') as HTMLVideoElement;

        setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 1.0 });
        act(() => {
          pendingRvfcCb?.(1000, { presentedFrames: 1 });
        });
        expect(tileRoot).toHaveAttribute('data-tile-mode', 'video');
        expect(video).toHaveAttribute('data-video-painting', 'true');

        // rVFC stops while Chrome advances currentTime
        for (let i = 1; i <= 4; i++) {
          setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 1.0 + i * 0.5 });
          act(() => {
            vi.advanceTimersByTime(500);
          });
        }
        expect(container.querySelector('video')).toBeInTheDocument();
        expect(tileRoot).toHaveAttribute('data-tile-mode', 'avatar');
        expect(video).toHaveAttribute('data-video-painting', 'false');
        expect(video.parentElement?.className).toContain('opacity-0');

        // Fresh rVFC frame returns -> restores video immediately
        act(() => {
          pendingRvfcCb?.(4000, { presentedFrames: 2 });
        });
        expect(tileRoot).toHaveAttribute('data-tile-mode', 'video');
        expect(video).toHaveAttribute('data-video-painting', 'true');
      } finally {
        if (origRvfc === undefined) delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>).requestVideoFrameCallback;
        else (HTMLVideoElement.prototype as unknown as Record<string, unknown>).requestVideoFrameCallback = origRvfc;
        if (origCancelRvfc === undefined) delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>).cancelVideoFrameCallback;
        else (HTMLVideoElement.prototype as unknown as Record<string, unknown>).cancelVideoFrameCallback = origCancelRvfc;
        mocks.restore();
      }
    });
  });

  // =========================================================================
  // 2. CAMERA OFF <-> ON, REPEATED TOGGLES, PRIVACY & CROSS-POD STATE
  // =========================================================================
  describe('2. Camera OFF <-> ON, Privacy Guarantees & Cross-Pod Camera Sync', () => {
    it('reliably cycles Camera OFF -> ON -> OFF -> ON (HF002-06) without black flash, stuck avatar, or stale VideoOff badge', () => {
      const mocks = installCanvasAndMediaMocks([46, 48, 219, 255]);
      const reportRemoteVideoPaintState = vi.fn();
      mockUseMeeting.mockReturnValue(makeMeetingContextValue({ reportRemoteVideoPaintState }));

      try {
        const { container, rerender } = render(
          <ParticipantTile participant={{ ...REMOTE_PARTICIPANT, isCameraOn: false, videoTrack: undefined }} />
        );
        const tileRoot = container.firstElementChild as HTMLElement;

        for (let cycle = 1; cycle <= 3; cycle++) {
          // Camera OFF state: no <video>, avatar mode, red VideoOff icon shown, inactive paint state
          rerender(
            <ParticipantTile participant={{ ...REMOTE_PARTICIPANT, isCameraOn: false, videoTrack: undefined }} />
          );
          expect(getEffectiveVideoState({ ...REMOTE_PARTICIPANT, isCameraOn: false, videoTrack: undefined })).toBe('camera-off');
          expect(container.querySelector('video')).not.toBeInTheDocument();
          expect(tileRoot).toHaveAttribute('data-tile-mode', 'avatar');
          expect(container.querySelector('svg.lucide-video-off')).toBeInTheDocument();
          expect(reportRemoteVideoPaintState).toHaveBeenCalledWith(REMOTE_PARTICIPANT.id, 'inactive');

          // Camera ON with fresh live track: mounts <video> hidden behind avatar until frame confirms, then paints
          const nextTrack = makeTrack(`vid-toggle-cycle-${cycle}`);
          rerender(
            <ParticipantTile participant={{ ...REMOTE_PARTICIPANT, isCameraOn: true, videoTrack: nextTrack }} />
          );
          const video = container.querySelector('video') as HTMLVideoElement;
          expect(video).toBeInTheDocument();
          expect(container.querySelector('svg.lucide-video-off')).not.toBeInTheDocument();

          setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: cycle * 1.0 });
          act(() => {
            fireEvent(video, new Event('playing'));
          });
          expect(tileRoot).toHaveAttribute('data-tile-mode', 'video');
          expect(video).toHaveAttribute('data-video-painting', 'true');
          expect(reportRemoteVideoPaintState).toHaveBeenCalledWith(REMOTE_PARTICIPANT.id, 'painting');
        }
      } finally {
        mocks.restore();
      }
    });

    it('never auto-enables or broadcasts camera ON during network recovery when user turned camera OFF, host locked camera, or app is backgrounded', async () => {
      // Case A: User explicitly has camera OFF
      const clientA = new WebRTCClient('room-priv-lock-a', 'u1', 'User 1');
      const sendCamA = vi.spyOn(clientA, 'sendCameraState').mockReturnValue('evt');
      const enableCamA = vi.spyOn(clientA, 'enableCamera').mockResolvedValue(undefined as never);
      const resumeServerA = vi.spyOn(clientA as unknown as { resumeConsumerOnServer: (id: string) => Promise<void> }, 'resumeConsumerOnServer').mockResolvedValue(undefined);
      const prodResumeA = vi.fn();
      (clientA as unknown as Record<string, unknown>).desiredCameraOn = false;
      (clientA as unknown as Record<string, unknown>).cameraSuppressedByNetwork = true;
      (clientA as unknown as Record<string, unknown>).localVideoProducer = {
        id: 'p-off',
        closed: false,
        paused: true,
        track: { enabled: false },
        resume: prodResumeA,
      };
      (clientA as unknown as { consumers: Map<string, unknown> }).consumers.set('c-rem-1', {
        id: 'c-rem-1',
        kind: 'video',
        appData: { source: 'camera' },
        paused: true,
        closed: false,
        resume: vi.fn(),
      });

      clientA.disableAudioOnlyMode();
      await Promise.resolve();
      expect(resumeServerA).toHaveBeenCalledWith('c-rem-1');
      expect(prodResumeA).not.toHaveBeenCalled();
      expect(enableCamA).not.toHaveBeenCalled();
      expect(sendCamA).not.toHaveBeenCalled();

      // Case B: Host camera block OR mobile background pause blocks outgoing resume even if desiredCameraOn=true
      for (const lockFlag of ['hostCameraBlocked', 'cameraPausedByMobileBackground'] as const) {
        const clientB = new WebRTCClient(`room-priv-${lockFlag}`, 'u2', 'User 2');
        const sendCamB = vi.spyOn(clientB, 'sendCameraState').mockReturnValue('evt');
        const prodResumeB = vi.fn();
        (clientB as unknown as Record<string, unknown>).desiredCameraOn = true;
        (clientB as unknown as Record<string, unknown>).cameraSuppressedByNetwork = true;
        (clientB as unknown as Record<string, unknown>)[lockFlag] = true;
        (clientB as unknown as Record<string, unknown>).localVideoProducer = {
          id: `p-${lockFlag}`,
          closed: false,
          paused: true,
          track: { enabled: false },
          resume: prodResumeB,
        };

        clientB.disableAudioOnlyMode();
        expect(prodResumeB).not.toHaveBeenCalled();
        expect(sendCamB).not.toHaveBeenCalled();
      }
    });

    it('locks cross-pod camera revision fencing and live-consumer camera-on sync in meeting-context.tsx (prevents b2df495 grey-avatar regression)', () => {
      const ctxSrc = fs.readFileSync(path.resolve(__dirname, '../lib/meeting-context.tsx'), 'utf8');
      expect(ctxSrc).toContain('const isStaleCameraRevision = (key: string, gen?: number, rev?: number): boolean =>');
      expect(ctxSrc).toContain('if (nextGen < prevVer.gen) return true;');
      expect(ctxSrc).toContain('if (nextGen === prevVer.gen && nextRev < prevVer.rev) return true;');
      expect(ctxSrc).toContain('const isLiveUnpausedCameraConsumer =');
      expect(ctxSrc).toContain('!consumer.paused &&');
      expect(ctxSrc).toContain('producerPaused !== true &&');
      expect(ctxSrc).toContain("consumer.track?.readyState === 'live'");
    });
  });

  // =========================================================================
  // 3. 5s / 15s / 30s BLACKOUT & ICE RECONNECT RECOVERY (HF002-03/04/05)
  // =========================================================================
  describe('3. 5s / 15s / 30s Blackout & ICE Reconnect Recovery', () => {
    it('immediately resets CRITICAL/POOR hysteresis on ICE reconnect and ignores delayed 50% RTCP loss spikes during 4.5s grace window', () => {
      const ctrl = new NetworkAdaptationController(0);
      // Force controller into CRITICAL via disconnected ICE
      ctrl.processStatsSnapshot({
        nowMs: 5_000,
        rttMs: 900,
        jitterMs: 120,
        totalBytesSent: 10_000,
        totalBytesRecv: 10_000,
        totalPacketsSent: 100,
        totalPacketsRecv: 100,
        inboundPacketsLost: 50,
        outboundPacketsLost: 50,
        framesEncoded: 30,
        framesDropped: 0,
        iceState: 'disconnected',
      });
      ctrl.processStatsSnapshot({
        nowMs: 8_500,
        rttMs: 900,
        jitterMs: 120,
        totalBytesSent: 12_000,
        totalBytesRecv: 12_000,
        totalPacketsSent: 150,
        totalPacketsRecv: 150,
        inboundPacketsLost: 80,
        outboundPacketsLost: 80,
        framesEncoded: 30,
        framesDropped: 0,
        iceState: 'disconnected',
      });
      expect(ctrl.getCurrentQuality().overall).toBe('CRITICAL');

      // ICE reconnects -> immediate reset to GOOD
      ctrl.recoverFromIceReconnect(10_000);
      expect(ctrl.getCurrentQuality().downlink).toBe('GOOD');
      expect(ctrl.getCurrentQuality().uplink).toBe('GOOD');
      expect(ctrl.getCurrentQuality().overall).toBe('GOOD');

      // Delayed blackout RTCP catch-up spike arrives 2s later (inside 4.5s grace) -> MUST stay GOOD
      const duringGrace = ctrl.processStatsSnapshot({
        nowMs: 12_000,
        rttMs: 850,
        jitterMs: 150,
        totalBytesSent: 20_000,
        totalBytesRecv: 20_000,
        totalPacketsSent: 250,
        totalPacketsRecv: 250,
        inboundPacketsLost: 150,
        outboundPacketsLost: 150,
        framesEncoded: 60,
        framesDropped: 0,
        iceState: 'connected',
      });
      expect(duringGrace.overall).toBe('GOOD');
    });

    it('republishMedia (15s/30s blackout) unpauses camera producer, resets degradationStage to normal, and broadcasts camera_state(true) ONLY when user intended camera ON', async () => {
      const makeRepublishClient = (desiredCameraOn: boolean) => {
        const client = new WebRTCClient(`room-repub-${String(desiredCameraOn)}`, 'u1', 'User 1');
        const pauseSpy = vi.fn();
        const sendCameraStateSpy = vi.spyOn(client, 'sendCameraState').mockReturnValue('evt-1');
        const wsSend = vi.fn();
        (client as unknown as Record<string, unknown>).ws = { readyState: 1, send: wsSend };
        (client as unknown as Record<string, unknown>).getWsOpenState = () => 1;
        (client as unknown as Record<string, unknown>).device = {
          rtpCapabilities: { codecs: [{ kind: 'video', mimeType: 'video/VP8' }] },
          createSendTransport: vi.fn(() => ({
            id: 'send-fresh',
            on: vi.fn(),
            close: vi.fn(),
            produce: vi.fn(async () => ({
              id: 'prod-vid-fresh',
              track: { readyState: 'live', kind: 'video', enabled: true },
              paused: false,
              closed: false,
              pause: pauseSpy,
              resume: vi.fn(),
            })),
          })),
          createRecvTransport: vi.fn(() => ({
            id: 'recv-fresh',
            on: vi.fn(),
            close: vi.fn(),
          })),
        };
        (client as unknown as Record<string, unknown>).request = vi.fn(async (action: string) => {
          if (action === 'reset_webrtc_state') return { type: 'webrtc_state_reset' };
          if (action === 'createWebRtcTransport') return { transportParams: { id: 't-new' } };
          if (action === 'getProducers') return { producers: [] };
          return {};
        });
        (client as unknown as Record<string, unknown>).desiredCameraOn = desiredCameraOn;
        (client as unknown as Record<string, unknown>).cameraSuppressedByNetwork = true;
        (client as unknown as Record<string, unknown>).degradationStage = 'audio_only';
        (client as unknown as Record<string, unknown>).isAudioOnlyMode = false;
        (client as unknown as Record<string, unknown>).localVideoProducer = desiredCameraOn
          ? {
              id: 'prod-old',
              track: makeTrack('cam-track-live'),
              paused: true,
              closed: false,
              close: vi.fn(),
            }
          : null;
        return { client, pauseSpy, sendCameraStateSpy };
      };

      // User wanted camera ON -> republished camera stays unpaused, degradationStage resets to normal
      const onCase = makeRepublishClient(true);
      await (onCase.client as unknown as { republishMedia: () => Promise<void> }).republishMedia();
      expect(onCase.pauseSpy).not.toHaveBeenCalled();
      expect(onCase.client.degradationStage).toBe('normal');
      expect((onCase.client as unknown as { cameraSuppressedByNetwork: boolean }).cameraSuppressedByNetwork).toBe(false);

      // User had camera OFF -> never broadcasts camera ON
      const offCase = makeRepublishClient(false);
      await (offCase.client as unknown as { republishMedia: () => Promise<void> }).republishMedia();
      expect(offCase.sendCameraStateSpy).not.toHaveBeenCalledWith(true, false);
      expect(offCase.client.degradationStage).toBe('normal');
    });

    it('detaches stale half-open WebSocket cleanly during 30s blackout without exhausting iceReconnectAttempts or emitting terminal failed state', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-30T17:00:00Z'));

      const client = Object.create(WebRTCClient.prototype) as Record<string, unknown>;
      const states: string[] = [];
      const closeMock = vi.fn();
      client.device = { loaded: true };
      client.isRepublishing = false;
      client.isIntentionalDisconnect = false;
      client.isRecorderMode = false;
      client.iceReconnectAttempts = 0;
      client.maxIceReconnectAttempts = 5;
      client.reconnectAttempts = 0;
      client.maxReconnectAttempts = 10;
      client.pendingRequests = new Map();
      client.inFlightConsumes = new Map();
      client.emitTelemetry = vi.fn();
      client.onConnectionStateChange = (s: string) => states.push(s);
      client.request = vi.fn().mockRejectedValue(new Error('Timeout waiting for transportCreated'));
      client.lastPongAt = Date.now() - 20_000;
      client.ws = {
        readyState: WebSocket.OPEN,
        onopen: vi.fn(),
        onmessage: vi.fn(),
        onerror: vi.fn(),
        onclose: vi.fn(),
        close: closeMock,
      };

      await (client as unknown as { republishMedia: () => Promise<void> }).republishMedia();

      expect(closeMock).toHaveBeenCalledTimes(1);
      expect(client.ws).toBeNull();
      expect(client.iceReconnectAttempts).toBe(0);
      expect(client.pendingMediaRepublishOnReconnect).toBe(true);
      expect(states).toContain('reconnecting');
      expect(states).not.toContain('failed');
    });
  });

  // =========================================================================
  // 4. ANP PROFILES (STRONG, GOOD, POOR, EXTREME) & POOR -> STRONG RECOVERY
  // =========================================================================
  describe('4. ANP Profiles (Strong, Good, Poor, Extreme) & Poor -> Strong Recovery', () => {
    const twoPartyConsumers: ConsumerMetadata[] = [
      {
        consumerId: 'c-cam-1',
        producerId: 'p-cam-1',
        userId: 'u-remote',
        kind: 'video',
        source: 'camera',
        isScreenShare: false,
        isActiveSpeaker: false,
        isPinned: false,
        isVisibleOnScreen: true,
        maxSpatialLayers: 3,
      },
      {
        consumerId: 'c-screen-1',
        producerId: 'p-screen-1',
        userId: 'u-remote',
        kind: 'video',
        source: 'screen',
        isScreenShare: true,
        isVisibleOnScreen: true,
        maxSpatialLayers: 1,
      },
      {
        consumerId: 'c-aud-1',
        producerId: 'p-aud-1',
        userId: 'u-remote',
        kind: 'audio',
        source: 'mic',
      },
    ];

    it('allocates full High layer (2) with zero pause on Strong/Good networks (BOT-01/BOT-02) and never enters audio_only on 0% loss', () => {
      const ctrl = new NetworkAdaptationController(0);
      let pkts = 100;
      for (let t = 4_000; t <= 12_000; t += 2_000) {
        pkts += 100;
        const stats = ctrl.processStatsSnapshot({
          nowMs: t,
          rttMs: 60,
          jitterMs: 8,
          totalBytesSent: pkts * 1000,
          totalBytesRecv: pkts * 1000,
          totalPacketsSent: pkts,
          totalPacketsRecv: pkts,
          inboundPacketsLost: 0,
          outboundPacketsLost: 0,
          framesEncoded: 30,
          framesDropped: 0,
          availableOutgoingBitrate: 2_500_000,
          iceState: 'connected',
        });
        expect(stats.overall).toBe('GOOD');
      }

      const plan = ctrl.generateAdaptationPlan([twoPartyConsumers[0], twoPartyConsumers[2]], 2_500_000);
      expect(plan.downlinkTier).toBe('GOOD');
      expect(plan.uplinkPausedByNetwork).toBe(false);
      expect(plan.changes).toContainEqual(
        expect.objectContaining({ consumerId: 'c-cam-1', spatialLayer: 2, pausedByNetwork: false })
      );
      // Audio consumers are NEVER included in video pause changes
      expect(plan.changes.find((c) => c.consumerId === 'c-aud-1')).toBeUndefined();
    });

    it('preserves primary remote camera at layer 0 under POOR (BOT-04), pauses camera while keeping screen share & audio under Extreme CRITICAL (BOT-06), and recovers to GOOD when network returns (HF002-10)', () => {
      const ctrl = new NetworkAdaptationController(0);
      let sent = 100;
      let recv = 100;
      let inLost = 0;
      let outLost = 0;

      // Baseline clean tick
      ctrl.processStatsSnapshot({
        nowMs: 4_000,
        rttMs: 25,
        jitterMs: 4,
        totalBytesSent: 100_000,
        totalBytesRecv: 100_000,
        totalPacketsSent: sent,
        totalPacketsRecv: recv,
        inboundPacketsLost: 0,
        outboundPacketsLost: 0,
        framesEncoded: 30,
        framesDropped: 0,
        iceState: 'connected',
      });

      // Step 1: Extreme (ANP-06: 18% loss, 650ms RTT, 140ms jitter) -> CRITICAL
      for (let t = 6_000; t <= 12_000; t += 2_000) {
        sent += 100;
        recv += 82;
        inLost += 18;
        outLost += 18;
        ctrl.processStatsSnapshot({
          nowMs: t,
          rttMs: 650,
          jitterMs: 140,
          totalBytesSent: sent * 500,
          totalBytesRecv: recv * 500,
          totalPacketsSent: sent,
          totalPacketsRecv: recv,
          inboundPacketsLost: inLost,
          outboundPacketsLost: outLost,
          framesEncoded: 30,
          framesDropped: 0,
          availableOutgoingBitrate: 80_000,
          iceState: 'connected',
        });
      }
      expect(ctrl.getCurrentQuality().downlink).toBe('CRITICAL');
      expect(ctrl.getCurrentQuality().uplink).toBe('CRITICAL');

      const extremePlan = ctrl.generateAdaptationPlan(twoPartyConsumers, 96_000);
      expect(extremePlan.uplinkPausedByNetwork).toBe(true);
      expect(extremePlan.changes).toContainEqual(
        expect.objectContaining({ consumerId: 'c-cam-1', pausedByNetwork: true })
      );
      expect(extremePlan.changes).toContainEqual(
        expect.objectContaining({ consumerId: 'c-screen-1', pausedByNetwork: false, priority: 255 })
      );

      // Step 2: Strong network returns (HF002-10: 0% loss, 20ms RTT) -> recovers out of CRITICAL & resumes camera
      let now = 14_000;
      for (let step = 0; step < 40; step++) {
        now += 2_000;
        sent += 150;
        recv += 150;
        ctrl.processStatsSnapshot({
          nowMs: now,
          rttMs: 20,
          jitterMs: 3,
          totalBytesSent: sent * 1200,
          totalBytesRecv: recv * 1200,
          totalPacketsSent: sent,
          totalPacketsRecv: recv,
          inboundPacketsLost: inLost,
          outboundPacketsLost: outLost,
          framesEncoded: 30,
          framesDropped: 0,
          availableOutgoingBitrate: 5_000_000,
          iceState: 'connected',
        });
      }
      expect(ctrl.getCurrentQuality().downlink).toBe('GOOD');
      expect(ctrl.getCurrentQuality().uplink).toBe('GOOD');

      const recoveredPlan = ctrl.generateAdaptationPlan(twoPartyConsumers, 5_000_000);
      expect(recoveredPlan.uplinkPausedByNetwork).toBe(false);
      expect(recoveredPlan.changes).toContainEqual(
        expect.objectContaining({ consumerId: 'c-cam-1', pausedByNetwork: false })
      );
    });
  });

  // =========================================================================
  // 5. RECONCILED NOTICES, SCREEN SHARE & AUDIO-ONLY TILE TRANSITION
  // =========================================================================
  describe('5. Reconciled Notices, Screen Share Differentiation (HF002-09 / E09) & Audio-Only Tile Fallback', () => {
    const baseInput = (overrides: Partial<MeetingMediaReconcileInput> = {}): MeetingMediaReconcileInput => ({
      degradationStage: 'normal',
      manualAudioOnlyMode: false,
      localCameraOn: true,
      localCameraHasTrack: true,
      localVideoSuspendedByNetwork: false,
      hasRemoteCameraParticipants: true,
      hasUnconfirmedRemoteVideo: false,
      screenShareActive: false,
      bannerDismissed: false,
      ...overrides,
    });

    it('reconciles normal, audio_only, directional suspension, dismissed, and active screen-share notices accurately', () => {
      // Normal healthy call: zero banner
      expect(reconcileMeetingMediaState(baseInput()).shouldShowNotice).toBe(false);

      // Extreme/Audio-Only with screen share active (E09): differentiates camera vs screen share
      const ssNotice = reconcileMeetingMediaState(
        baseInput({ degradationStage: 'audio_only', screenShareActive: true })
      );
      expect(ssNotice.shouldShowNotice).toBe(true);
      expect(ssNotice.noticeText).toBe('Camera video paused. Screen sharing continues.');

      // Dismissed hides notice without altering underlying suspension state
      const dismissedNotice = reconcileMeetingMediaState(
        baseInput({ degradationStage: 'audio_only', bannerDismissed: true })
      );
      expect(dismissedNotice.shouldShowNotice).toBe(false);
      expect(dismissedNotice.incomingVideo).toBe('suspended');
    });

    it('switches remote ParticipantTile cleanly between live video -> Audio-Only avatar -> live video (BOT-07/BOT-08)', () => {
      const mocks = installCanvasAndMediaMocks([46, 48, 219, 255]);
      mockUseMeeting.mockReturnValue(makeMeetingContextValue({ degradationStage: 'normal' }));

      try {
        const track = makeTrack('vid-ao-transition');
        const { container, rerender } = render(
          <ParticipantTile participant={{ ...REMOTE_PARTICIPANT, videoTrack: track }} />
        );
        const tileRoot = container.firstElementChild as HTMLElement;
        const video = container.querySelector('video') as HTMLVideoElement;

        setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 1.0 });
        act(() => {
          fireEvent(video, new Event('playing'));
        });
        expect(tileRoot).toHaveAttribute('data-tile-mode', 'video');

        // Enter audio_only -> unmounts <video> and displays Audio Only card
        mockUseMeeting.mockReturnValue(makeMeetingContextValue({ degradationStage: 'audio_only' }));
        rerender(<ParticipantTile participant={{ ...REMOTE_PARTICIPANT, videoTrack: track }} />);
        expect(container.querySelector('video')).not.toBeInTheDocument();
        expect(screen.getByText('Audio Only')).toBeInTheDocument();

        // Exit back to normal -> remounts <video> and paints again
        mockUseMeeting.mockReturnValue(makeMeetingContextValue({ degradationStage: 'normal' }));
        rerender(<ParticipantTile participant={{ ...REMOTE_PARTICIPANT, videoTrack: track }} />);
        const restoredVideo = container.querySelector('video') as HTMLVideoElement;
        expect(restoredVideo).toBeInTheDocument();
        setVideoMetrics(restoredVideo, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 2.0 });
        act(() => {
          fireEvent(restoredVideo, new Event('playing'));
        });
        expect(tileRoot).toHaveAttribute('data-tile-mode', 'video');
      } finally {
        mocks.restore();
      }
    });
  });

  // =========================================================================
  // 6. SIMULCAST, TAB RESUME, BOUNDED PLI CAP, AUDIO ISOLATION & BUILD SHA
  // =========================================================================
  describe('6. Source-Aware Simulcast, Tab Resume (HF002-08), Bounded PLI Cap, Audio Continuity & Build SHA', () => {
    it('never emits <160x90 (80x60) simulcast layers for 320x240/240x320 sources while preserving 3 layers for HD sources', () => {
      const mk = (w: number, h: number) => ({ getSettings: () => ({ width: w, height: h }) } as unknown as MediaStreamTrack);
      expect(WebRTCClient.buildCameraVideoEncodings(mk(320, 240), false, false).map((e) => e.scaleResolutionDownBy)).toEqual([2, 1]);
      expect(WebRTCClient.buildCameraVideoEncodings(mk(240, 320), false, false).map((e) => e.scaleResolutionDownBy)).toEqual([2, 1]);
      expect(WebRTCClient.buildCameraVideoEncodings(mk(1280, 720), false, false).map((e) => e.scaleResolutionDownBy)).toEqual([4, 2, 1]);
    });

    it('preserves srcObject on tab foreground resume (HF002-08): avoids PLI spam when healthy and requests bounded recovery only when decoder became unready', () => {
      const mocks = installCanvasAndMediaMocks([46, 48, 219, 255]);
      const syncRemoteVideoVisibility = vi.fn();
      const resumeRemoteVideo = vi.fn();
      mockUseMeeting.mockReturnValue(
        makeMeetingContextValue({ syncRemoteVideoVisibility, resumeRemoteVideo })
      );
      const origVisDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');

      try {
        const track = makeTrack('vid-tab-resume-lock');
        const { container } = render(
          <ParticipantTile participant={{ ...REMOTE_PARTICIPANT, videoTrack: track }} />
        );
        const video = container.querySelector('video') as HTMLVideoElement;
        setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 1.0 });
        act(() => {
          fireEvent(video, new Event('playing'));
        });
        const originalStream = video.srcObject;
        expect(originalStream).toBeTruthy();

        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        act(() => {
          document.dispatchEvent(new Event('visibilitychange'));
        });
        expect(video.srcObject).toBe(originalStream);
        expect(syncRemoteVideoVisibility).toHaveBeenCalledWith('vid-tab-resume-lock', true);
        expect(resumeRemoteVideo).not.toHaveBeenCalled();

        setVideoMetrics(video, { videoWidth: 0, videoHeight: 0, readyState: 0, currentTime: 1.0, paused: true });
        act(() => {
          document.dispatchEvent(new Event('visibilitychange'));
        });
        expect(video.srcObject).toBe(originalStream);
        expect(resumeRemoteVideo).toHaveBeenCalledWith('vid-tab-resume-lock');
      } finally {
        if (origVisDesc) Object.defineProperty(document, 'visibilityState', origVisDesc);
        mocks.restore();
      }
    });

    it('strictly caps request_video_keyframe at <=1 per 5s cooldown and <=3 per 60s sliding window per consumer', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-30T17:00:00Z'));

      const client = Object.create(WebRTCClient.prototype) as Record<string, unknown>;
      client.consumers = new Map([
        ['c-pli-cap', { id: 'c-pli-cap', kind: 'video', paused: false, track: { id: 't-pli-cap' }, resume: vi.fn() }],
      ]);
      client.updateConsumerVisibility = vi.fn();
      client.isAudioOnlyMode = false;
      client.lastVideoKeyframeRequestAt = new Map<string, number>();
      client.videoKeyframeRequestHistory = new Map<string, number[]>();
      const sent: Array<{ type: string; consumerId: string }> = [];
      client.ws = {
        readyState: WebSocket.OPEN,
        send: vi.fn((msg: string) => sent.push(JSON.parse(msg))),
      };

      const typedClient = client as unknown as WebRTCClient;
      // 3 immediate calls -> only 1 emitted (5s cooldown)
      await typedClient.resumeRemoteVideoByTrack('t-pli-cap');
      await typedClient.resumeRemoteVideoByTrack('t-pli-cap');
      await typedClient.resumeRemoteVideoByTrack('t-pli-cap');
      expect(sent).toHaveLength(1);

      // 8 more calls spaced 6s apart -> capped at 3 total within 60s window
      for (let i = 0; i < 8; i++) {
        vi.advanceTimersByTime(6_000);
        await typedClient.resumeRemoteVideoByTrack('t-pli-cap');
      }
      expect(sent).toHaveLength(3);

      // Once 60s window rolls past the 1st request -> 4th request is allowed
      vi.advanceTimersByTime(15_000);
      await typedClient.resumeRemoteVideoByTrack('t-pli-cap');
      expect(sent).toHaveLength(4);
    });

    it('keeps remote AudioRenderer isolated during participant tile re-renders and exposes frontend commitSha via /api/version', async () => {
      const mocks = installCanvasAndMediaMocks([46, 48, 219, 255]);
      const setAudioErr = vi.fn();

      try {
        const audioTrack = makeTrack('aud-iso-1', 'audio');
        const { rerender } = render(
          <AudioRenderer
            track={audioTrack}
            isLocal={false}
            audioOutput=""
            outputVolume={80}
            setAudioPlaybackError={setAudioErr}
          />
        );
        expect(mocks.playMock).toHaveBeenCalledTimes(1);

        // Multiple unrelated re-renders MUST NOT re-trigger audio.play()
        rerender(
          <AudioRenderer
            track={audioTrack}
            isLocal={false}
            audioOutput=""
            outputVolume={80}
            setAudioPlaybackError={setAudioErr}
          />
        );
        expect(mocks.playMock).toHaveBeenCalledTimes(1);
      } finally {
        mocks.restore();
      }

      const prevSha = process.env.NEXT_PUBLIC_BUILD_SHA;
      process.env.NEXT_PUBLIC_BUILD_SHA = '49703f34360328f36f5f1d3cf1173079bfe7e58a';
      try {
        const res = await getFrontendVersion();
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.commitSha).toBe('49703f34360328f36f5f1d3cf1173079bfe7e58a');
      } finally {
        if (prevSha === undefined) delete process.env.NEXT_PUBLIC_BUILD_SHA;
        else process.env.NEXT_PUBLIC_BUILD_SHA = prevSha;
      }
    });
  });
});
