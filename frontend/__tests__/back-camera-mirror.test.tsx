import React from 'react';
import { render } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isRearCameraTrack, ParticipantTile } from '@/components/meeting/ParticipantTile';
import { WebRTCClient } from '@/lib/webrtc';

let mockMeetingState: any;

vi.mock('@/lib/meeting-context', () => ({
  useMeeting: () => mockMeetingState,
}));

vi.mock('@/hooks/useVideoHealth', () => ({
  useVideoHealth: () => ({ health: 'healthy', remountKey: 0 }),
}));

describe('KV1-PLS-115 — Mobile Web Back Camera Un-Mirroring', () => {
  beforeEach(() => {
    mockMeetingState = {
      currentUser: { id: 'self-1', name: 'Yekini Sodiq', role: 'host' },
      isMirrorVideoEnabled: true,
      isOriginalRatioEnabled: false,
      selectedDevices: { videoInput: '' },
      devices: { videoInputs: [] },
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
    };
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

  it('identifies rear/back cameras by facingMode, track label, and fallback device label', () => {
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
    const syntheticVbTrack = {
      label: '',
      getSettings: () => ({}),
    } as unknown as MediaStreamTrack;

    expect(isRearCameraTrack(envTrack)).toBe(true);
    expect(isRearCameraTrack(userTrack)).toBe(false);
    expect(isRearCameraTrack(androidBackLabelTrack)).toBe(true);
    expect(isRearCameraTrack(syntheticVbTrack, 'camera2 0, facing back')).toBe(true);
    expect(isRearCameraTrack(syntheticVbTrack, 'FaceTime HD Camera')).toBe(false);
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

  it('keeps rear camera un-mirrored when VideoProcessor outputs a synthetic canvas/generator track (PR #140 review)', () => {
    const syntheticVbTrack = {
      id: 'vb-canvas-track',
      kind: 'video',
      readyState: 'live',
      label: '',
      getSettings: () => ({}),
    } as unknown as MediaStreamTrack;

    mockMeetingState.selectedDevices = { videoInput: 'rear-cam-id' };
    mockMeetingState.devices = {
      videoInputs: [
        { deviceId: 'front-cam-id', label: 'camera2 1, facing front' },
        { deviceId: 'rear-cam-id', label: 'camera2 0, facing back' },
      ],
    };

    const { container } = render(
      <ParticipantTile
        participant={{
          id: 'self-1',
          userId: 'self-1',
          name: 'Yekini Sodiq',
          role: 'host',
          isMuted: false,
          isCameraOn: true,
          isSpeaking: false,
          isHandRaised: false,
          isScreenSharing: false,
          videoTrack: syntheticVbTrack,
        } as any}
      />
    );
    const video = container.querySelector('video') as HTMLVideoElement;
    expect(video).not.toBeNull();
    expect(video.style.transform).toBe('none');
  });

  it('commits selectedVideoInputId only after switchDevice(video) succeeds and preserves previous ID on failure (PR #140 review)', async () => {
    const client = Object.create(WebRTCClient.prototype) as any;
    const oldTrack = { id: 'old-track', stop: vi.fn() };
    const newTrack = { id: 'new-rear-track', stop: vi.fn() };

    client.device = { loaded: true };
    client.sendTransport = {};
    client.cameraSwitchInProgress = false;
    client.selectedVideoInputId = 'front-cam-id';
    client.localVideoProducer = {
      closed: false,
      track: oldTrack,
      replaceTrack: vi.fn().mockResolvedValue(undefined),
    };
    client.acquireCameraStream = vi.fn().mockResolvedValue({
      getVideoTracks: () => [newTrack],
    });

    // Success path commits new deviceId
    await client.switchDevice('video', 'rear-cam-id');
    expect(client.selectedVideoInputId).toBe('rear-cam-id');
    expect(client.cameraSwitchInProgress).toBe(false);

    // Failure path during replaceTrack must NOT overwrite selectedVideoInputId
    client.localVideoProducer.replaceTrack = vi.fn().mockRejectedValue(new Error('replaceTrack failed'));
    await expect(client.switchDevice('video', 'broken-cam-id')).rejects.toThrow('replaceTrack failed');
    expect(client.selectedVideoInputId).toBe('rear-cam-id');
    expect(client.cameraSwitchInProgress).toBe(false);
  });
});
