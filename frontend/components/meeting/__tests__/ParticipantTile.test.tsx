import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi } from 'vitest';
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
