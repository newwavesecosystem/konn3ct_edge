import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ParticipantTile } from '../ParticipantTile';
import * as meetingContext from '@/lib/meeting-context';

// Mock the context hook
vi.mock('@/lib/meeting-context', () => ({
  useMeeting: vi.fn(),
}));

const mockUseMeeting = meetingContext.useMeeting as any;

// Mock IntersectionObserver for jsdom
global.IntersectionObserver = class IntersectionObserver {
  constructor() {}
  observe() {}
  unobserve() {}
  disconnect() {}
} as any;

describe('ParticipantTile Network Detection', () => {
  const baseParticipant = {
    id: 'user-1',
    userId: 'user-1-db',
    name: 'Alice',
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

  const setupMockContext = (networkDetectionEnabled: boolean, currentUserId: string = 'local-user') => {
    mockUseMeeting.mockReturnValue({
      currentUser: { id: currentUserId },
      selectedDevices: {},
      isMirrorVideoEnabled: false,
      pauseRemoteVideo: vi.fn(),
      resumeRemoteVideo: vi.fn(),
      isRecorderMode: false,
      isOriginalRatioEnabled: false,
      roomSettings: {
        networkDetectionEnabled,
      }
    });
  };

  it('renders "Good Connection" signal bar when network detection is enabled and quality is good', () => {
    setupMockContext(true);
    render(<ParticipantTile participant={{ ...baseParticipant, networkQuality: 'good' }} />);
    expect(screen.getByTitle('Good Connection')).toBeInTheDocument();
  });

  it('hides the signal bar entirely when network detection is disabled, even if quality is good', () => {
    setupMockContext(false);
    render(<ParticipantTile participant={{ ...baseParticipant, networkQuality: 'good' }} />);
    expect(screen.queryByTitle('Good Connection')).not.toBeInTheDocument();
  });

  it('renders "Poor Network" signal bar when network detection is enabled and quality is poor', () => {
    setupMockContext(true);
    render(<ParticipantTile participant={{ ...baseParticipant, networkQuality: 'poor_network' }} />);
    expect(screen.getByTitle('Poor Network')).toBeInTheDocument();
  });

  it('hides the "Poor Network" signal bar when network detection is disabled', () => {
    setupMockContext(false);
    render(<ParticipantTile participant={{ ...baseParticipant, networkQuality: 'poor_network' }} />);
    expect(screen.queryByTitle('Poor Network')).not.toBeInTheDocument();
  });

  it('renders correctly for the current local user (isSelf = true) when enabled', () => {
    // Current user matches the participant ID (simulating the local user tile)
    setupMockContext(true, baseParticipant.id);
    render(<ParticipantTile participant={{ ...baseParticipant, networkQuality: 'unstable_network' }} />);
    
    expect(screen.getByText('(You)')).toBeInTheDocument();
    expect(screen.getByTitle('Unstable Network')).toBeInTheDocument();
  });

  it('hides the signal bar for the current local user when disabled', () => {
    setupMockContext(false, baseParticipant.id);
    render(<ParticipantTile participant={{ ...baseParticipant, networkQuality: 'unstable_network' }} />);
    
    expect(screen.getByText('(You)')).toBeInTheDocument();
    expect(screen.queryByTitle('Unstable Network')).not.toBeInTheDocument();
  });

  it('shows chronological raised-hand number (#2) beside the hand icon and keeps top-left badges in one horizontal row with Stop Share inside the menu', () => {
    const stopParticipantScreenShare = vi.fn();
    const firstRaised = {
      ...baseParticipant,
      id: 'user-0',
      userId: 'user-0-db',
      name: 'First',
      isHandRaised: true,
      handRaisedAt: 1000,
    };
    const secondRaised = {
      ...baseParticipant,
      id: 'user-1',
      userId: 'user-1-db',
      name: 'Samji',
      isHandRaised: true,
      handRaisedAt: 2000,
      isScreenSharing: true,
    };

    mockUseMeeting.mockReturnValue({
      currentUser: { id: 'host-1', role: 'host' },
      selectedDevices: {},
      isMirrorVideoEnabled: false,
      pauseRemoteVideo: vi.fn(),
      resumeRemoteVideo: vi.fn(),
      stopParticipantScreenShare,
      pingParticipant: vi.fn(),
      isRecorderMode: false,
      isOriginalRatioEnabled: false,
      roomSettings: { networkDetectionEnabled: false },
      participants: [firstRaised, secondRaised],
      pinnedParticipants: [{ participantId: 'user-1', userId: 'user-1-db', pinnedAt: 500, pinnedBy: 'host-1' }],
      maxPinnedParticipants: 6,
      pinParticipantForEveryone: vi.fn(),
      unpinParticipantForEveryone: vi.fn(),
    });

    render(<ParticipantTile participant={secondRaised} fixedAspect />);

    // Raised hand pill displays 2 (without hash) in white beside the hand icon
    const handBadge = screen.getByTestId('tile-hand-raised-user-1');
    expect(handBadge).toHaveTextContent('2');
    expect(handBadge).not.toHaveTextContent('#');
    expect(handBadge.className).toContain('text-white');

    // Top-left overlays are laid out horizontally (flex-row) so they never stack onto the name pill
    const topLeft = screen.getByTestId('tile-top-left-overlays-user-1');
    expect(topLeft.className).toContain('flex-row');
    expect(topLeft.className).not.toContain('flex-col');

    // Stop Share is NOT floating over the tile until the ... menu is opened
    expect(screen.queryByRole('button', { name: /Stop Share/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByTitle('More options'));
    const stopBtn = screen.getByRole('button', { name: /Stop Share/i });
    expect(stopBtn).toBeInTheDocument();
    fireEvent.click(stopBtn);
    expect(stopParticipantScreenShare).toHaveBeenCalledWith('user-1-db');
  });

  it('falls back to avatar instead of rendering a black <video> when participant or local connection is reconnecting or track is muted/ended', () => {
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

    const makeTrack = (overrides: Partial<MediaStreamTrack>) =>
      ({
        readyState: 'live',
        muted: false,
        enabled: true,
        kind: 'video',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        ...overrides,
      }) as unknown as MediaStreamTrack;

    try {
      const liveTrack = makeTrack({});
      const mutedTrack = makeTrack({ muted: true });
      const endedTrack = makeTrack({ readyState: 'ended' });

      // 1. Healthy remote video renders <video>
      setupMockContext(true);
      const { container, rerender } = render(
        <ParticipantTile participant={{ ...baseParticipant, isCameraOn: true, videoTrack: liveTrack, networkQuality: 'good' }} />
      );
      expect(container.querySelector('video')).toBeInTheDocument();

      // 2. Peer reconnecting -> unmounts <video> and shows avatar fallback
      rerender(
        <ParticipantTile participant={{ ...baseParticipant, isCameraOn: true, videoTrack: liveTrack, networkQuality: 'reconnecting' }} />
      );
      expect(container.querySelector('video')).not.toBeInTheDocument();

      // 3. Muted track (ICE drop) -> unmounts <video>
      rerender(
        <ParticipantTile participant={{ ...baseParticipant, isCameraOn: true, videoTrack: mutedTrack, networkQuality: 'good' }} />
      );
      expect(container.querySelector('video')).not.toBeInTheDocument();

      // 4. Ended track -> unmounts <video>
      rerender(
        <ParticipantTile participant={{ ...baseParticipant, isCameraOn: true, videoTrack: endedTrack, networkQuality: 'good' }} />
      );
      expect(container.querySelector('video')).not.toBeInTheDocument();

      // 5. Local connection reconnecting -> remote tile unmounts <video>
      mockUseMeeting.mockReturnValue({
        currentUser: { id: 'local-user' },
        selectedDevices: {},
        isMirrorVideoEnabled: false,
        pauseRemoteVideo: vi.fn(),
        resumeRemoteVideo: vi.fn(),
        isRecorderMode: false,
        isOriginalRatioEnabled: false,
        webrtcStatus: 'reconnecting',
        roomSettings: { networkDetectionEnabled: true },
      });
      rerender(
        <ParticipantTile participant={{ ...baseParticipant, isCameraOn: true, videoTrack: liveTrack, networkQuality: 'good' }} />
      );
      expect(container.querySelector('video')).not.toBeInTheDocument();
    } finally {
      (global as any).MediaStream = prevMediaStream;
      HTMLMediaElement.prototype.play = origPlay;
    }
  });
});

describe('ParticipantTile Zero-Black-Card & Green Avatar Fallback Regression Checker', () => {
  const baseParticipant = {
    id: 'remote-zero-black',
    userId: 'remote-zero-black-db',
    name: 'Olamide',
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
    joinedAt: new Date().toISOString(),
  };

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function installMediaMocks(initialRgba: [number, number, number, number]) {
    let rgba = [...initialRgba];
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
    const playMock = vi.fn().mockResolvedValue(undefined);
    HTMLMediaElement.prototype.play = playMock;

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
      setRgba: (next: [number, number, number, number]) => {
        rgba = [...next];
      },
      playMock,
      restore: () => {
        getContextSpy.mockRestore();
        (global as any).MediaStream = prevMediaStream;
        HTMLMediaElement.prototype.play = origPlay;
      },
    };
  }

  function makeTrack(id = 'track-zbc-1'): MediaStreamTrack {
    return {
      id,
      readyState: 'live',
      muted: false,
      enabled: true,
      kind: 'video',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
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
    Object.defineProperty(video, 'paused', { value: Boolean(metrics.paused), configurable: true });
  }

  it('keeps <video> hidden behind the green avatar card until a real non-black frame paints', () => {
    const mocks = installMediaMocks([0, 0, 0, 255]); // solid black initially
    mockUseMeeting.mockReturnValue({
      currentUser: { id: 'local-viewer' },
      selectedDevices: {},
      isMirrorVideoEnabled: false,
      pauseRemoteVideo: vi.fn(),
      resumeRemoteVideo: vi.fn(),
      syncRemoteVideoVisibility: vi.fn(),
      isRecorderMode: false,
      isOriginalRatioEnabled: false,
      roomSettings: { networkDetectionEnabled: true },
    });

    try {
      const track = makeTrack('track-initial-black');
      const { container } = render(
        <ParticipantTile participant={{ ...baseParticipant, videoTrack: track }} />
      );

      const tile = container.firstElementChild as HTMLElement;
      const avatar = screen.getByTestId('participant-avatar-fallback');
      const video = container.querySelector('video') as HTMLVideoElement;
      const videoWrapper = video.parentElement as HTMLElement;

      // 1. Before any frames decode: green avatar card visible, <video> hidden at opacity-0
      expect(avatar).toBeInTheDocument();
      expect(avatar).toHaveAttribute('aria-hidden', 'false');
      expect(tile).toHaveAttribute('data-tile-mode', 'avatar');
      expect(tile).toHaveAttribute('data-participant-name', 'Olamide');
      expect(tile).toHaveAttribute('data-is-local', 'false');
      expect(video).toHaveAttribute('data-video-painting', 'false');
      expect(videoWrapper.className).toContain('opacity-0');

      // 2. Dimensions arrive, but decoded pixels are pure black -> MUST STAY on green avatar card
      setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 1.0, paused: false });
      act(() => {
        fireEvent(video, new Event('playing'));
      });
      expect(tile).toHaveAttribute('data-tile-mode', 'avatar');
      expect(video).toHaveAttribute('data-video-painting', 'false');
      expect(videoWrapper.className).toContain('opacity-0');
      expect(screen.getByTestId('video-reconnecting-pill')).toBeInTheDocument();

      // 3. Real non-black frame paints -> reveals <video> smoothly over green card
      mocks.setRgba([20, 40, 210, 255]);
      setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 2.0, paused: false });
      act(() => {
        fireEvent(video, new Event('playing'));
      });
      expect(tile).toHaveAttribute('data-tile-mode', 'video');
      expect(video).toHaveAttribute('data-video-painting', 'true');
      expect(videoWrapper.className).toContain('opacity-100');
      expect(avatar).toHaveAttribute('aria-hidden', 'true');
    } finally {
      mocks.restore();
    }
  });

  it('falls back to the green avatar card within 1.5s if a painting video turns black or stalls/pauses', () => {
    vi.useFakeTimers();
    const mocks = installMediaMocks([20, 190, 50, 255]); // bright green video initially
    mockUseMeeting.mockReturnValue({
      currentUser: { id: 'local-viewer' },
      selectedDevices: {},
      isMirrorVideoEnabled: false,
      pauseRemoteVideo: vi.fn(),
      resumeRemoteVideo: vi.fn(),
      syncRemoteVideoVisibility: vi.fn(),
      isRecorderMode: false,
      isOriginalRatioEnabled: false,
      roomSettings: { networkDetectionEnabled: true },
    });

    try {
      const track = makeTrack('track-stall-fallback');
      const { container } = render(
        <ParticipantTile participant={{ ...baseParticipant, videoTrack: track }} />
      );
      const tile = container.firstElementChild as HTMLElement;
      const video = container.querySelector('video') as HTMLVideoElement;

      // Confirm initial healthy video painting
      setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 1.0, paused: false });
      act(() => {
        fireEvent(video, new Event('playing'));
      });
      expect(tile).toHaveAttribute('data-tile-mode', 'video');
      expect(video).toHaveAttribute('data-video-painting', 'true');

      // Case A: Mid-call frame turns solid black -> hidden behind green card within 1s
      mocks.setRgba([0, 0, 0, 255]);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(tile).toHaveAttribute('data-tile-mode', 'avatar');
      expect(video).toHaveAttribute('data-video-painting', 'false');
      expect(video.parentElement?.className).toContain('opacity-0');

      // Recovers when real pixels return
      mocks.setRgba([20, 190, 50, 255]);
      setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 2.5, paused: false });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(tile).toHaveAttribute('data-tile-mode', 'video');
      expect(video).toHaveAttribute('data-video-painting', 'true');

      // Case B: Frame stalls/pauses (tab switch / network jitter) -> green card within 1.5s
      setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 2.5, paused: true });
      act(() => {
        vi.advanceTimersByTime(1500);
      });
      expect(tile).toHaveAttribute('data-tile-mode', 'avatar');
      expect(video).toHaveAttribute('data-video-painting', 'false');
      expect(video.parentElement?.className).toContain('opacity-0');
    } finally {
      mocks.restore();
    }
  });

  it('does NOT wipe video.srcObject on tab visibilitychange return, syncing visibility and requesting PLI only when unready', () => {
    const mocks = installMediaMocks([20, 40, 210, 255]);
    const resumeRemoteVideo = vi.fn();
    const syncRemoteVideoVisibility = vi.fn();
    mockUseMeeting.mockReturnValue({
      currentUser: { id: 'local-viewer' },
      selectedDevices: {},
      isMirrorVideoEnabled: false,
      pauseRemoteVideo: vi.fn(),
      resumeRemoteVideo,
      syncRemoteVideoVisibility,
      isRecorderMode: false,
      isOriginalRatioEnabled: false,
      roomSettings: { networkDetectionEnabled: true },
    });

    const origVisDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    try {
      const track = makeTrack('track-tab-return');
      const { container } = render(
        <ParticipantTile participant={{ ...baseParticipant, videoTrack: track }} />
      );
      const video = container.querySelector('video') as HTMLVideoElement;
      setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 1.0, paused: false });
      act(() => {
        fireEvent(video, new Event('playing'));
      });

      const originalStream = video.srcObject;
      expect(originalStream).toBeTruthy();

      // Return to foreground while healthy -> MUST NOT replace srcObject or spam PLI
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(video.srcObject).toBe(originalStream);
      expect(syncRemoteVideoVisibility).toHaveBeenCalledWith('track-tab-return', true);
      expect(resumeRemoteVideo).not.toHaveBeenCalled();

      // Return to foreground when decoder became unready -> keeps srcObject AND triggers bounded resumeRemoteVideo
      setVideoMetrics(video, { videoWidth: 0, videoHeight: 0, readyState: 0, currentTime: 1.0, paused: true });
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(video.srcObject).toBe(originalStream);
      expect(resumeRemoteVideo).toHaveBeenCalledWith('track-tab-return');
    } finally {
      if (origVisDesc) {
        Object.defineProperty(document, 'visibilityState', origVisDesc);
      }
      mocks.restore();
    }
  });

  it('switches remote tiles to green Audio-Only avatar when automatic degradationStage is audio_only and reports truthful video paint state (HOTFIX-002 Item #4)', () => {
    const mocks = installMediaMocks([0, 0, 0, 255]);
    const reportRemoteVideoPaintState = vi.fn();
    mockUseMeeting.mockReturnValue({
      currentUser: { id: 'local-viewer', audioOnlyMode: false },
      selectedDevices: {},
      isMirrorVideoEnabled: false,
      pauseRemoteVideo: vi.fn(),
      resumeRemoteVideo: vi.fn(),
      syncRemoteVideoVisibility: vi.fn(),
      isRecorderMode: false,
      isOriginalRatioEnabled: false,
      degradationStage: 'normal',
      reportRemoteVideoPaintState,
      roomSettings: { networkDetectionEnabled: true },
    });

    try {
      const track = makeTrack('track-audio-only-sync');
      const { container, rerender } = render(
        <ParticipantTile participant={{ ...baseParticipant, videoTrack: track }} />
      );
      const video = container.querySelector('video') as HTMLVideoElement;

      // Solid black decoded frame -> reports stalled so MeetingShell shows Recovering video... instead of Connected
      setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 1.0, paused: false });
      act(() => {
        fireEvent(video, new Event('playing'));
      });
      expect(reportRemoteVideoPaintState).toHaveBeenCalledWith(baseParticipant.id, 'stalled');

      // Real non-black frame paints -> reports painting so MeetingShell can show Connected
      mocks.setRgba([20, 40, 210, 255]);
      setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 2.0, paused: false });
      act(() => {
        fireEvent(video, new Event('playing'));
      });
      expect(reportRemoteVideoPaintState).toHaveBeenCalledWith(baseParticipant.id, 'painting');

      // Entering automatic degradationStage='audio_only' hides remote <video> behind green Audio-Only avatar card
      mockUseMeeting.mockReturnValue({
        currentUser: { id: 'local-viewer', audioOnlyMode: false },
        selectedDevices: {},
        isMirrorVideoEnabled: false,
        pauseRemoteVideo: vi.fn(),
        resumeRemoteVideo: vi.fn(),
        syncRemoteVideoVisibility: vi.fn(),
        isRecorderMode: false,
        isOriginalRatioEnabled: false,
        degradationStage: 'audio_only',
        reportRemoteVideoPaintState,
        roomSettings: { networkDetectionEnabled: true },
      });
      rerender(<ParticipantTile participant={{ ...baseParticipant, videoTrack: track }} />);
      expect(container.querySelector('video')).not.toBeInTheDocument();
      expect(screen.getByText('Audio Only')).toBeInTheDocument();
      expect(reportRemoteVideoPaintState).toHaveBeenCalledWith(baseParticipant.id, 'inactive');
    } finally {
      mocks.restore();
    }
  });

  it('falls back to green avatar card within 1.5s when rVFC stops during a remote outage even if MediaStream video.currentTime keeps advancing', () => {
    vi.useFakeTimers();
    const mocks = installMediaMocks([30, 80, 210, 255]);
    const resumeRemoteVideo = vi.fn();
    mockUseMeeting.mockReturnValue({
      currentUser: { id: 'local-viewer', audioOnlyMode: false },
      selectedDevices: {},
      isMirrorVideoEnabled: false,
      pauseRemoteVideo: vi.fn(),
      resumeRemoteVideo,
      syncRemoteVideoVisibility: vi.fn(),
      isRecorderMode: false,
      isOriginalRatioEnabled: false,
      degradationStage: 'normal',
      roomSettings: { networkDetectionEnabled: true },
    });

    let pendingRvfcCb: ((now: number, meta?: { presentedFrames?: number }) => void) | null = null;
    const origRvfc = (HTMLVideoElement.prototype as any).requestVideoFrameCallback;
    const origCancelRvfc = (HTMLVideoElement.prototype as any).cancelVideoFrameCallback;
    (HTMLVideoElement.prototype as any).requestVideoFrameCallback = vi.fn((cb: any) => {
      pendingRvfcCb = cb;
      return 1;
    });
    (HTMLVideoElement.prototype as any).cancelVideoFrameCallback = vi.fn();

    try {
      const track = makeTrack('track-rvfc-stall');
      const { container } = render(
        <ParticipantTile participant={{ ...baseParticipant, videoTrack: track }} />
      );
      const video = container.querySelector('video') as HTMLVideoElement;
      const tileRoot = container.firstElementChild as HTMLElement;

      // 1. Live non-black frame arrives via rVFC -> tile reveals video
      setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 1.0, paused: false });
      act(() => {
        pendingRvfcCb?.(1000, { presentedFrames: 1 });
      });
      expect(tileRoot).toHaveAttribute('data-tile-mode', 'video');
      expect(video).toHaveAttribute('data-video-painting', 'true');

      // 2. Remote peer loses internet: rVFC stops firing, even though Chrome keeps advancing MediaStream video.currentTime
      for (let i = 1; i <= 4; i++) {
        setVideoMetrics(video, { videoWidth: 640, videoHeight: 480, readyState: 4, currentTime: 1.0 + i * 0.5, paused: false });
        act(() => {
          vi.advanceTimersByTime(500);
        });
      }
      // After 2.0s with no rVFC frames, <video> stays mounted (opacity-0) and green avatar card is shown
      expect(container.querySelector('video')).toBeInTheDocument();
      expect(tileRoot).toHaveAttribute('data-tile-mode', 'avatar');
      expect(video).toHaveAttribute('data-video-painting', 'false');
      expect(video.parentElement?.className).toContain('opacity-0');

      // 3. Remote peer reconnects and a real non-black rVFC frame arrives -> immediately reveals video again
      act(() => {
        pendingRvfcCb?.(3500, { presentedFrames: 2 });
      });
      expect(tileRoot).toHaveAttribute('data-tile-mode', 'video');
      expect(video).toHaveAttribute('data-video-painting', 'true');
    } finally {
      if (origRvfc === undefined) delete (HTMLVideoElement.prototype as any).requestVideoFrameCallback;
      else (HTMLVideoElement.prototype as any).requestVideoFrameCallback = origRvfc;
      if (origCancelRvfc === undefined) delete (HTMLVideoElement.prototype as any).cancelVideoFrameCallback;
      else (HTMLVideoElement.prototype as any).cancelVideoFrameCallback = origCancelRvfc;
      vi.useRealTimers();
      mocks.restore();
    }
  });
});
