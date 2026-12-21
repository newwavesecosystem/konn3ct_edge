import React from 'react';
import { render } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isRearCameraTrack, ParticipantTile } from '@/components/meeting/ParticipantTile';

vi.mock('@/lib/meeting-context', () => ({
  useMeeting: () => ({
    currentUser: { id: 'self-1', name: 'Yekini Sodiq', role: 'host' },
    isMirrorVideoEnabled: true,
    isOriginalRatioEnabled: false,
    webrtcClientRef: { current: null },
    pinnedParticipants: [],
    pinParticipant: vi.fn(),
    unpinParticipant: vi.fn(),
    spotlightedUserId: null,
    setSpotlightedUserId: vi.fn(),
    muteParticipant: vi.fn(),
    requestCameraOff: vi.fn(),
    removeParticipant: vi.fn(),
    promoteToCoHost: vi.fn(),
    demoteCoHost: vi.fn(),
    lowBandwidthMode: false,
    degradationStage: 'normal',
    clientParticipantId: 'self-1',
  }),
}));

vi.mock('@/hooks/useVideoHealth', () => ({
  useVideoHealth: () => ({ health: 'healthy', remountKey: 0 }),
}));

describe('KV1-PLS-115 — Mobile Web Back Camera Un-Mirroring', () => {
  beforeEach(() => {
    (global as any).MediaStream = class {
      tracks: MediaStreamTrack[];
      constructor(tracks: MediaStreamTrack[] = []) {
        this.tracks = tracks;
      }
      getVideoTracks = () => this.tracks;
      getTracks = () => this.tracks;
    };
    (global as any).IntersectionObserver = class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    };
    window.HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  });

  it('identifies rear/back cameras by facingMode and label fallback', () => {
    const envTrack = {
      label: 'Camera',
      getSettings: () => ({ facingMode: 'environment' }),
    } as unknown as MediaStreamTrack;
    const userTrack = {
      label: 'Camera Rear Alias',
      getSettings: () => ({ facingMode: 'user' }),
    } as unknown as MediaStreamTrack;
    const androidBackLabelTrack = {
      label: 'camera2 0, facing back',
      getSettings: () => ({}),
    } as unknown as MediaStreamTrack;
    const desktopWebcamTrack = {
      label: 'FaceTime HD Camera',
      getSettings: () => ({}),
    } as unknown as MediaStreamTrack;

    expect(isRearCameraTrack(envTrack)).toBe(true);
    expect(isRearCameraTrack(userTrack)).toBe(false);
    expect(isRearCameraTrack(androidBackLabelTrack)).toBe(true);
    expect(isRearCameraTrack(desktopWebcamTrack)).toBe(false);
    expect(isRearCameraTrack(null)).toBe(false);
    expect(isRearCameraTrack(undefined)).toBe(false);
  });

  it('mirrors local front camera preview but disables scaleX(-1) when using back/environment camera', () => {
    const frontTrack = {
      id: 'vid-front',
      kind: 'video',
      readyState: 'live',
      label: 'Front Camera',
      getSettings: () => ({ facingMode: 'user' }),
    } as unknown as MediaStreamTrack;

    const rearTrack = {
      id: 'vid-rear',
      kind: 'video',
      readyState: 'live',
      label: 'camera2 0, facing back',
      getSettings: () => ({ facingMode: 'environment' }),
    } as unknown as MediaStreamTrack;

    const baseParticipant: any = {
      id: 'self-1',
      userId: 'self-1',
      name: 'Yekini Sodiq',
      role: 'host',
      isMuted: false,
      isCameraOn: true,
      isSpeaking: false,
      isHandRaised: false,
      isScreenSharing: false,
    };

    const { container, rerender } = render(
      <ParticipantTile participant={{ ...baseParticipant, videoTrack: frontTrack }} />
    );
    const frontVideo = container.querySelector('video') as HTMLVideoElement;
    expect(frontVideo).not.toBeNull();
    expect(frontVideo.style.transform).toBe('scaleX(-1)');

    rerender(
      <ParticipantTile participant={{ ...baseParticipant, videoTrack: rearTrack }} />
    );
    const rearVideo = container.querySelector('video') as HTMLVideoElement;
    expect(rearVideo).not.toBeNull();
    expect(rearVideo.style.transform).toBe('none');
  });
});
